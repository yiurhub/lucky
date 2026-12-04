// Anti-FOUC. Non-pet windows paint a full-size, already-themed surface BEFORE
// the entry module loads, so the first frame is correctly sized + colored
// instead of a white -> unstyled-text flash. A classic parse-blocking script:
// `type="module"` defers past first paint, and inline in the HTML it is refused
// by `script-src 'self'`. The pet window (?window= absent, incl. ?agent= pet
// windows) is skipped — it is a transparent Live2D surface and any body
// background would break its transparency. main.tsx re-applies the theme
// idempotently on boot (same #lucky-css-theme tag).
(function () {
  var win;
  try { win = new URLSearchParams(location.search).get('window') || ''; }
  catch (e) { return; }
  // Windows the shell draws itself (or that are transparent overlays) never
  // show the web app's boot screen: the pet and the bubble/flyout overlays
  // must stay transparent, and the agents shell has its own placeholder.
  var SHELL_WINDOWS = { agents: true, flyout: true, ask: true, approval: true, bubbles: true };
  if (!win || SHELL_WINDOWS[win]) {
    var hide = document.createElement('style');
    hide.textContent = '#lucky-boot{display:none}';
    document.head.appendChild(hide);
    // These documents are transparent overlays or own their chrome; an opaque
    // boot background would flash over the pet.
    if (!win || win === 'flyout' || win === 'bubbles' || win === 'ask' || win === 'approval') return;
  }
  // Read the persisted theme before any stylesheet exists; otherwise a dark
  // session flashes the light fallback until the bundle's tokens arrive.
  var dark = false;
  try {
    var mode = localStorage.getItem('dsh:theme-mode');
    dark = mode === 'dark'
      || ((mode === null || mode === 'system')
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-color-scheme: dark)').matches);
  } catch (e) { /* private mode — keep the light fallback */ }
  var bg = dark ? '#101418' : '#f8fafd';
  var fg = dark ? '#9aa4b2' : '#64748b';
  // Critical layout in its own tag so theme rewrites never wipe it.
  var crit = document.createElement('style');
  crit.id = 'lucky-critical-css';
  crit.textContent =
    'html,body,#app{width:100%;height:100%;margin:0;padding:0;overflow:hidden;}' +
    'body{background:var(--bg-1,' + bg + ');}' +
    '#lucky-boot{position:fixed;inset:0;display:flex;flex-direction:column;}' +
    '.lucky-boot-body{flex:1;min-height:0;}';
  document.head.appendChild(crit);
})();
