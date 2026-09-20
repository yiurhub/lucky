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
  if (!win) return; // pet window — stay transparent
  // Critical layout in its own tag so theme rewrites never wipe it.
  var crit = document.createElement('style');
  crit.id = 'lucky-critical-css';
  crit.textContent =
    'html,body,#app{width:100%;height:100%;margin:0;padding:0;overflow:hidden;}' +
    'body{background:var(--bg-1,#f8fafd);}';
  document.head.appendChild(crit);
})();
