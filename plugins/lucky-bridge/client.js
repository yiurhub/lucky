/* global window */
/**
 * Browser half of @lucky/dsh-bridge — loaded into the dsh web client because
 * the package declares `dsh.client`, and registered the way dsh's own client
 * bundles are: the page facade takes `{ id, factory }` and the id must equal
 * the plugin's package name.
 *
 * It exposes dsh's own session navigation as a page global. The desktop shell
 * owns the agents window and calls the global from its main process when a
 * click in lucky's console asks for a session — the call runs inside the page,
 * on the uiWorkspace service dsh itself provides; nothing polls, nothing is
 * routed. Navigation is the page's own: selecting a conversation in dsh never
 * moves the conversation lucky's windows are bound to. The factory's
 * module-table `require` goes unused: this bundle pulls nothing from dsh's
 * client modules.
 */
window.__ModuleLoader__.load({
  id: '@lucky/dsh-bridge',
  factory: (_require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    function apply(ctx) {
      // The shell reaches the page through Electron's own executeJavaScript —
      // the id arrives as an embedded JSON literal, never as code.
      window.__OPEN_SESSION__ = (sessionId) => {
        ctx.uiWorkspace.openSession(sessionId);
      };
      // The desktop shell watches console-message for this marker: once the
      // global exists, any session-open the user clicked can run at once
      // instead of the shell polling for readiness.
      console.debug('__lucky_bridge_ready__');
      ctx.effect(() => () => {
        delete window.__OPEN_SESSION__;
      });
    }

    exports.apply = apply;
    exports.inject = ['uiWorkspace'];
    return module.exports;
  }
});
