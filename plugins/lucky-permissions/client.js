/* global window, document, MutationObserver, fetch */
/**
 * Browser half of @lucky/dsh-permissions — loaded into the dsh web client
 * because the package declares `dsh.client`, and registered the way dsh's own
 * client bundles are: the page facade takes `{ id, factory }` and the id must
 * equal the plugin's package name.
 *
 * dsh's own approval card speaks a closed decision vocabulary (allowed-once /
 * rejected) and declares no action slot, so the 「允许始终」 verdict the
 * lucky approval window and the gateway offer has nowhere to live in dsh's
 * markup. This half adds it where dsh renders the card: one button appended to
 * the action row, carrying dsh's own button classes so it reads as part of the
 * card, wired to the same rule the other two surfaces persist — the click
 * posts the request facts to the host route and then presses dsh's own allow
 * button, so the grant itself stays dsh's decision.
 *
 * The card is found by dsh's own marker attribute and the pending approval by
 * dsh's own published snapshot, so nothing here guesses at request state.
 *
 * The factory's module-table `require` goes unused: this bundle pulls nothing
 * from dsh's client modules.
 */
window.__ModuleLoader__.load({
  id: '@lucky/dsh-permissions',
  factory: (_require) => {
    const module = { exports: {} };
    const exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    /** Route the host face registers; both halves carry this path. */
    const ROUTE = '/lucky/approval-remember';
    /** dsh's marker on an approval card's root element. */
    const CARD = '[data-approval-key]';
    /** Set once a card carries our button, so a rescan never doubles it. */
    const MARK = 'data-lucky-rule';
    /** The verdict this button stands for — the same words the lucky window
     *  and the gateway chats offer. */
    const LABEL = '允许始终';

    function apply(ctx) {
      /** The pending approval one card stands for: dsh publishes it in the
       *  session snapshot under the same key its card carries, so the click
       *  never has to guess which request it belongs to. */
      const approvalOf = (key) => {
        if (!key) return null;
        const snapshot = ctx.uiSession.pendingInteractions.getSnapshot();
        for (const interaction of snapshot.values()) {
          if (interaction && interaction.kind === 'approval' && interaction.key === key) return interaction;
        }
        return null;
      };

      /** Persist the rule the other two surfaces write for this verdict. The
       *  allow itself is dsh's own button's call — pressed after the write so
       *  the next matching call finds the rule on disk. */
      const remember = async (approval) => {
        if (approval === null) return;
        try {
          await fetch(ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              sessionId: String(approval.sessionId),
              toolName: approval.toolName,
              callId: approval.callId === undefined ? '' : String(approval.callId),
            }),
          });
        } catch (error) {
          ctx.logger?.warn?.('lucky-permissions: persisting the approval rule failed', error);
        }
      };

      /** Add the button to every approval card dsh rendered without it: dsh's
       *  own allow action is the last button in the card, sitting in the action
       *  group after its reject button. The new button joins that group beside
       *  it and borrows dsh's own classes so it reads as part of the card. */
      const scan = () => {
        for (const card of document.querySelectorAll(CARD)) {
          if (card.hasAttribute(MARK)) continue;
          const buttons = card.querySelectorAll('button');
          const allow = buttons[buttons.length - 1];
          const row = allow === undefined ? null : allow.parentElement;
          if (allow === undefined || row === null) continue;
          card.setAttribute(MARK, '1');
          const button = document.createElement('button');
          button.type = 'button';
          button.className = allow.className;
          button.textContent = LABEL;
          button.addEventListener('click', () => {
            if (allow.disabled || button.disabled) return;
            button.disabled = true;
            void remember(approvalOf(card.getAttribute('data-approval-key'))).then(() => {
              allow.click();
            });
          });
          allow.after(button);
        }
      };

      // dsh mounts and unmounts approval cards as the conversation moves; the
      // observer fires on both the moment they happen, so no timer idles
      // between cards. `scan` is idempotent (MARK), so a batch of mutations
      // costs one pass over the cards that exist.
      const observer = new MutationObserver(scan);
      observer.observe(document.body, { childList: true, subtree: true });
      scan();
      ctx.effect(() => () => {
        observer.disconnect();
      });
    }

    exports.apply = apply;
    exports.inject = ['uiSession'];
    return module.exports;
  }
});
