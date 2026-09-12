/* global window */
/**
 * Browser half of @lucky/dsh-bridge — loaded into the dsh web client because
 * the package declares `dsh.client`, and registered the way dsh's own client
 * bundles are: the page facade takes `{ id, factory }` and the id must equal
 * the plugin's package name.
 *
 * It polls the host face's take-and-clear route and opens whatever session
 * comes back, so the dsh UI follows a click made in lucky without lucky
 * reaching into the page. The factory's module-table `require` goes unused:
 * this bundle pulls nothing from dsh's client modules.
 */
window.__ModuleLoader__.load({
  id: '@lucky/dsh-bridge',
  factory: (_require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    /** Route the host face registers; both halves carry this path. */
    const ROUTE = '/lucky/session-open';
    /**
     * Poll cadence. Electron throttles a hidden window's timers, so a closed
     * (hidden) agents window falls far below this rate rather than polling at
     * full speed in the background.
     */
    const POLL_MS = 1000;

    function apply(ctx) {
      let timer = null;

      const poll = async () => {
        let sessionId = null;
        try {
          const res = await fetch(ROUTE, { cache: 'no-store' });
          if (!res.ok) return;
          const body = await res.json();
          if (body && typeof body.sessionId === 'string' && body.sessionId !== '') sessionId = body.sessionId;
        } catch {
          return; // host down or still booting — the next tick retries
        }
        if (sessionId === null) return;
        // An id dsh no longer knows fails loud inside openSession; the poll
        // must outlive that, so it is contained here.
        try {
          ctx.uiWorkspace.openSession(sessionId);
        } catch (error) {
          ctx.logger?.warn?.('lucky-bridge: opening the requested session failed', sessionId, error);
        }
      };

      timer = setInterval(() => {
        void poll();
      }, POLL_MS);
      ctx.effect(() => () => {
        if (timer !== null) clearInterval(timer);
      });
    }

    exports.apply = apply;
    exports.inject = ['uiWorkspace'];
    return module.exports;
  }
});
