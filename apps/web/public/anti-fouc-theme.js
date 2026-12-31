// Anti-FOUC. Restore the active theme's palette + custom CSS before the entry
// module loads so the first paint is already themed. A classic parse-blocking
// script: `type="module"` defers past first paint, and inline in the HTML it is
// refused by `script-src 'self'`. Mirrors the renderer's applyActiveThemeCss()
// (same storage key + tag id); the entry's own later apply is idempotent.
(function () {
  try {
    var query = new URLSearchParams(location.search);
    var title = query.get('title');
    if (title) document.title = title;
    var mode = localStorage.getItem('dsh:theme-mode');
    var dark = mode === 'dark'
      || ((mode === null || mode === 'system')
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    var mirror = localStorage.getItem('lucky:theme-active-css');
    if (mirror) {
      var t = document.createElement('style');
      t.id = 'lucky-css-theme';
      t.textContent = mirror;
      document.head.appendChild(t);
    }
  } catch (e) {}
})();
