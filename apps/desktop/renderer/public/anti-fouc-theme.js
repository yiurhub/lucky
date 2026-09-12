// Anti-FOUC. Restore the active theme's palette + custom CSS before the entry
// module loads so the first paint is already themed. A classic parse-blocking
// script: `type="module"` defers past first paint, and inline in the HTML it is
// refused by `script-src 'self'`. Mirrors the renderer's applyActiveThemeCss()
// (same storage key + tag id); the entry's own later apply is idempotent.
(function () {
  try {
    var mirror = localStorage.getItem('lucky:theme-active-css');
    if (mirror) {
      var t = document.createElement('style');
      t.id = 'lucky-css-theme';
      t.textContent = mirror;
      document.head.appendChild(t);
    }
  } catch (e) {}
})();
