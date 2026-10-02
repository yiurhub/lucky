/* global window */
/**
 * Browser half of @lucky/dsh-commands — loaded into the dsh web client
 * because the package declares `dsh.client`, and registered the way dsh's
 * own client bundles are: the page facade takes `{ id, factory }` and the id
 * must equal the plugin's package name.
 *
 * The `/voice` command, registered on dsh's own command UI in ONE call: the
 * contribution carries the row's whole face — localized label, description,
 * glyph — and its behavior. Applying an option posts to the gateway's HTTP
 * door, which runs the same executor the platform adapters run when the line
 * arrives in a chat; a session no chat is driving answers with the guidance
 * text. The API origin is the one the host half injects (index-injection
 * global), defaulting to the backend's port.
 */
window.__ModuleLoader__.load({
  id: '@lucky/dsh-commands',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const { IconMicrophoneOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives');

    function apiOrigin() {
      const injected = globalThis.__LUCKY_API__;
      return typeof injected === 'string' && injected.length > 0 ? injected : 'http://127.0.0.1:14521';
    }

    // The options the popup offers, in the command's own argument spelling.
    const OPTIONS = [
      { id: 'on', label: '/voice on', detail: '收到语音消息时用语音回复' },
      { id: 'tts', label: '/voice tts', detail: '所有回复都附带语音' },
      { id: 'off', label: '/voice off', detail: '回到纯文本回复' },
    ];

    function apply(ctx) {
      ctx.inject(['commandUi'], (scope) => {
        scope.effect(() => scope.commandUi.register({
          name: 'voice',
          label: () => '语音',
          description: () => '切换语音回复模式',
          icon: IconMicrophoneOutlineRegular,
          available: () => true,
          ui: {
            kind: 'popupSelect',
            searchLabels: () => ({ placeholder: '筛选', empty: '暂无选项', noResults: '没有匹配项' }),
            options: async () => OPTIONS.map((option) => ({
              id: option.id, label: option.label, detail: option.detail,
            })),
            onSelect: async (option, session) => {
              await fetch(`${apiOrigin()}/api/v1/gateway/voice`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ sessionId: String(session.sessionId), input: option.id }),
              });
            },
          },
        }), 'lucky-voice-ui: /voice on dsh\'s command UI');
      });
    }

    exports.apply = apply;
    exports.inject = ['commandUi'];
    return module.exports;
  }
});
