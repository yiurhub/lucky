// Anti-FOUC. Non-pet windows paint a full-size, already-themed surface BEFORE
// the entry module or any stylesheet loads, so the first frame is correctly
// sized, colored and styled instead of a white -> unstyled-text flash. A
// classic parse-blocking script: `type="module"` defers past first paint, and
// inline in the HTML it is refused by `script-src 'self'`.
(function () {
  var query;
  try { query = new URLSearchParams(location.search); } catch (e) { return; }
  var win = query.get('window') || '';
  var title = query.get('title') || '';
  if (title) document.title = title;
  // Pet (`''`) and the shell's transparent overlays must never paint an opaque
  // boot surface.
  var TRANSPARENT = { '': true, flyout: true, ask: true, approval: true, bubbles: true };
  // Windows the shell draws itself (or that are transparent overlays) never
  // show the web app's boot screen.
  var SHELL_WINDOWS = { agents: true, flyout: true, ask: true, approval: true, bubbles: true };
  var head = document.head;
  function addStyle(id, text) {
    var el = document.createElement('style');
    if (id) el.id = id;
    el.textContent = text;
    head.appendChild(el);
  }
  if (TRANSPARENT[win]) {
    addStyle('', '#lucky-boot{display:none}');
    return;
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
  var fg = dark ? '#f9fafb' : '#0f1115';
  var fgSubtle = dark ? '#cfd3d6' : '#61666b';
  var border = dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,17,21,0.06)';
  var accent = dark ? '#7aaaff' : '#4176e6';
  var accentRing = dark ? 'rgba(122,170,255,0.18)' : 'rgba(65,118,230,0.16)';
  var base = 'html,body,#app{width:100%;height:100%;margin:0;padding:0;overflow:hidden;}'
    + 'body{background:var(--bg-1,' + bg + ');}';
  if (SHELL_WINDOWS[win]) {
    addStyle('lucky-critical-css', base + '#lucky-boot{display:none}');
    return;
  }
  var locale = 'en';
  try {
    var stored = localStorage.getItem('dsh:locale');
    if (stored) locale = /^zh\b/i.test(stored) ? 'zh' : 'en';
    else {
      var langs = (navigator && (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language])) || [];
      locale = Array.prototype.some.call(langs, function (l) { return /^zh\b/i.test(l || ''); }) ? 'zh' : 'en';
    }
  } catch (e) { /* storage unavailable — English default */ }
  var hideZh = locale === 'en' ? '#lucky-boot .lucky-boot-label--zh{display:none}' : '';
  var hideEn = locale === 'zh' ? '#lucky-boot .lucky-boot-label--en{display:none}' : '';
  var hoverBg = dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,17,21,0.06)';
  var dangerBg = dark ? 'rgba(255,110,110,0.16)' : 'rgba(220,38,38,0.10)';
  var dangerFg = dark ? '#f87171' : '#dc2626';
  var font = '-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",system-ui,sans-serif';
  addStyle('lucky-critical-css', base
    + '#lucky-boot{position:fixed;inset:0;display:flex;flex-direction:column;background:' + bg
    + ';color:' + fg + ';font-family:' + font + ';}'
    + '#lucky-boot .ui-titlebar{flex-shrink:0;display:flex;align-items:center;gap:8px;height:36px;min-height:36px;padding:0 8px;'
    + 'background:' + bg + ';border-bottom:1px solid ' + border + ';-webkit-app-region:drag;user-select:none;}'
    + '#lucky-boot .ui-titlebar-icon{display:inline-flex;align-items:center;flex-shrink:0;}'
    + '#lucky-boot .ui-titlebar-icon img{width:18px;height:18px;border-radius:4px;pointer-events:none;}'
    + '#lucky-boot .ui-titlebar-dot{width:6px;height:6px;border-radius:50%;background:' + accent
    + ';box-shadow:0 0 0 3px ' + accentRing + ';flex-shrink:0;}'
    + '#lucky-boot .ui-titlebar-title{font-size:13px;font-weight:600;letter-spacing:0.2px;line-height:1.2;color:' + fg + ';white-space:nowrap;}'
    + '#lucky-boot .app-window-controls{margin-left:auto;display:flex;align-items:stretch;align-self:stretch;-webkit-app-region:no-drag;}'
    + '#lucky-boot .app-window-controls__button{width:40px;height:100%;padding:0;line-height:0;border:0;background:transparent;color:' + fgSubtle + ';display:inline-flex;align-items:center;justify-content:center;cursor:pointer;}'
    + '#lucky-boot .app-window-controls__button:hover{background:' + hoverBg + ';color:' + fg + ';}'
    + '#lucky-boot .app-window-controls__button:active{background:' + (dark ? 'rgba(255,255,255,0.12)' : 'rgba(15,17,21,0.10)') + ';}'
    + '#lucky-boot .app-window-controls__button--close:hover,#lucky-boot .app-window-controls__button--close:active{background:' + dangerBg + ';color:' + dangerFg + ';}'
    + '#lucky-boot .lucky-boot-body{flex:1;min-height:0;}'
    + '#lucky-boot .agents-shell-placeholder{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;text-align:center;}'
    + '#lucky-boot .agents-shell-placeholder h1{font-size:18px;font-weight:600;margin:0 0 8px;color:' + fg + ';}'
    + '#lucky-boot .agents-shell-placeholder p{display:inline-flex;align-items:center;gap:6px;font-size:14px;margin:0;color:' + fgSubtle + ';}'
    + hideZh + hideEn
    + '#lucky-boot .lucky-boot-spinner{box-sizing:border-box;display:inline-block;flex:none;width:14px;height:14px;'
    + 'vertical-align:middle;border:max(1.5px,calc(14px / 10)) solid color-mix(in srgb,currentColor 22%,transparent);'
    + 'border-top-color:currentColor;border-radius:50%;corner-shape:round;'
    + 'animation:lucky-boot-spin .8s linear infinite;will-change:transform;}'
    + '@keyframes lucky-boot-spin{to{transform:rotate(360deg)}}'
    + '@media (prefers-reduced-motion:reduce){#lucky-boot .lucky-boot-spinner{animation:none;will-change:auto;border-top-color:color-mix(in srgb,currentColor 45%,transparent);}}');
  // The shell passes the window's declared title in the URL; stamp it onto the
  // boot screen once the body is parsed (before the module bundle runs). With
  // no title (plain browser console) the placeholder shows only the brand icon
  // and the generic starting line — no invented window name.
  function fillBootTitle() {
    if (document.readyState === 'loading') return;
    var boot = document.getElementById('lucky-boot');
    if (!boot) return;
    if (!title) return;
    var nodes = boot.querySelectorAll('.ui-titlebar-title, .agents-shell-placeholder h1');
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = title;
    var heading = boot.querySelector('.agents-shell-placeholder h1');
    if (heading) heading.removeAttribute('hidden');
    var zhLabel = boot.querySelector('.lucky-boot-label--zh');
    var enLabel = boot.querySelector('.lucky-boot-label--en');
    if (zhLabel) zhLabel.textContent = '正在启动 ' + title;
    if (enLabel) enLabel.textContent = 'Starting ' + title;
  }
  document.addEventListener('readystatechange', fillBootTitle);

  // Wire the preload's native window controls so the loading frame already
  // carries working minimize / maximize-restore / close buttons.
  function bindBootControls() {
    var boot = document.getElementById('lucky-boot');
    if (!boot) return;
    var box = boot.querySelector('.app-window-controls');
    if (!box) return;
    var api = window.lucky && window.lucky.window && window.lucky.window.windowControls;
    if (!api) { box.style.display = 'none'; return; }
    var zh = locale === 'zh';
    var minBtn = box.querySelector('[data-win="minimize"]');
    var maxBtn = box.querySelector('[data-win="maximize"]');
    var closeBtn = box.querySelector('[data-win="close"]');
    if (minBtn) { minBtn.setAttribute('aria-label', zh ? '最小化' : 'Minimize'); minBtn.title = zh ? '最小化' : 'Minimize'; minBtn.addEventListener('click', function () { void api.minimize(); }); }
    if (closeBtn) { closeBtn.setAttribute('aria-label', zh ? '关闭' : 'Close'); closeBtn.title = zh ? '关闭' : 'Close'; closeBtn.addEventListener('click', function () { void api.close(); }); }
    var maximized = false;
    var paintMax = function () {
      if (!maxBtn) return;
      var label = maximized ? (zh ? '还原' : 'Restore') : (zh ? '最大化' : 'Maximize');
      maxBtn.setAttribute('aria-label', label);
      maxBtn.title = label;
      var maxIcon = maxBtn.querySelector('[data-win-icon="maximize"]');
      var restoreIcon = maxBtn.querySelector('[data-win-icon="restore"]');
      if (maxIcon) maxIcon.toggleAttribute('hidden', maximized);
      if (restoreIcon) restoreIcon.toggleAttribute('hidden', !maximized);
    };
    if (maxBtn) {
      paintMax();
      maxBtn.addEventListener('click', function () { void (maximized ? api.unmaximize() : api.maximize()); });
    }
    if (api.isMaximized) { void api.isMaximized().then(function (v) { maximized = !!v; paintMax(); }).catch(function () {}); }
    if (api.maximizedChanged && api.maximizedChanged.on) {
      api.maximizedChanged.on(function (p) { maximized = !!(p && p.is_maximized); paintMax(); });
    }
  }
  document.addEventListener('readystatechange', bindBootControls);
})();
