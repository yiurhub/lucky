/* global window */
/**
 * Browser half of @lucky/dsh-commands — loaded into the dsh web client because
 * the package declares `dsh.client`, and registered the way dsh's own client
 * bundles are: the page facade takes `{ id, factory }` and the id must equal
 * the plugin's package name.
 *
 * The host half registers /voice on dsh's command registry, which the menu
 * lists with its catalog description but without a face: dsh's client owns
 * label and glyph only for its own built-in commands. This half wraps the
 * command-UI service's candidate synthesis and gives the `voice` row the label
 * and microphone glyph dsh would give a built-in, leaving the row itself —
 * its host descriptor, argument claim and execution — untouched.
 */
window.__ModuleLoader__.load({
  id: '@lucky/dsh-commands',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const { IconMicrophoneOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives');

    /** The command name the host half registers. */
    const VOICE = 'voice';
    const LABEL = '语音';

    function apply(ctx) {
      const service = ctx.commandUi;
      const candidates = service.candidates.bind(service);
      // candidates() is the menu's one synthesis entry; rows are flat objects
      // carrying name/label/description/icon/hint/section. Only the face is
      // replaced — description, hint and ordering stay the host's.
      service.candidates = async (session, req) => {
        const rows = await candidates(session, req);
        return rows.map((row) => (
          row.name === VOICE ? { ...row, label: LABEL, icon: IconMicrophoneOutlineRegular } : row
        ));
      };
      ctx.effect(() => () => {
        delete service.candidates;
      });
    }

    exports.apply = apply;
    exports.inject = ['commandUi'];
    return module.exports;
  }
});
