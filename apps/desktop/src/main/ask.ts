// Independent "ask" OS window — the LLM ask interrupt surface. Lives in its
// own OS window so a pending question is never clipped by the pet's small
// rect and the user can interact with it even when the pet window is busy.
// Built on the shared window-registry (chrome + load behavior come from
// `WINDOW_PRESETS.ask` + `LIVE2D_CHROME`); this module owns only what's
// ask-specific:
//
//   - Position anchored above the model's head (refreshed on every
//     ask:open so a pet move between questions is honoured).
//   - Closed handler: tell the pet the question was cancelled so the
//     agent doesn't hang and the input lock releases.
//   - pendingReq buffer + `ask:getPending` IPC so the renderer recovers
//     from the did-finish-load race (IPC push fires before React mounts,
//     so a push-only design loses the first event on every fresh window).
//
// State lifecycle:
//   - pet calls `ask:open` with `{ questions: [...] }` (CC AskUserQuestion shape)
//   - main opens (or reuses) the ask window via openWindow('ask'), parks
//     the request in `pendingReq`, forwards via `ask:request`
//   - the ask renderer shows tabs + options; user picks → calls `ask:reply`
//     with `{ answers: { [questionText]: 'label' } }`
//   - main forwards the reply to the pet, closes the window
//
// All configuration (window geometry, anchor offsets, IPC payload shapes,
// behaviour policy) lives in `@shared/ask-config`; this module imports
// `ASK_DEFAULTS` for position math and the Zod schemas for IPC validation.
import { BrowserWindow, ipcMain, screen } from 'electron';
import { ASK_DEFAULTS, AskAnyRequestSchema, AskReplySchema, type AskAnyRequest } from '@shared/ask-config.js';
import { buildStandardWindow, getWindow, openWindow, registerWindow, type WindowFactory } from './window-registry.js';
import { WINDOW_PRESETS } from './window-options.js';
import log from './log.js';

let pendingReq: AskAnyRequest | null = null;
let petWindowGetter: (() => BrowserWindow | null) | null = null;
// Reply-delivered guard for the dismiss path. hideOnClose intercepts a
// user close (Alt+F4, taskbar) into hide(), so `closed` - and the
// `ask:cancelled` it used to fire - never runs for a dismiss, and the
// parked turn would hang. `replied` tracks whether the reply IPC already
// signalled the opener; the factory's `close` handler emits an
// empty-answers reply only when it hasn't. Reset per open.
let replied = false;
// Opener tracking: the ask OS window can be opened from either the pet
// window (pet path sends a message → its stream hits an interrupt →
// sse-client calls ask.open) or the settings / agent-panel window
// (agents-panel.tsx opens ask for a tool call's question). The reply +
// opened + closed lifecycle events must all route back to the OPENER, not
// always the pet — broadcasting to the pet leaks the verdict into a
// second sendMessage stream in the pet renderer and surfaces the answer
// as pet bubbles (the "ask reply landed in the pet overlay" bug).
// Captured in `ask:open` from the IPC sender; defaulted to the pet window
// if the opener is gone (e.g. a renderer reload during a pending ask).
let currentOpener: BrowserWindow | null = null;
// Anchor: the pet renderer reports the model's head position in PET-WINDOW
// client coords (same convention as the bubble overlay). We translate to
// screen coords at compute time using the pet window's current screen
// position — never caching, so a pet move between requests is honoured on
// the next ask:open.
let lastHeadClient: { x: number; y: number } | null = null;

function askWindow(): BrowserWindow | null {
  return getWindow('ask');
}

function closeAsk(): void {
  // hide() (not destroy()): the ask window is prewarmed — it stays alive
  // hidden after a reply so the next question reopens instantly (openWindow
  // shows the cached instance). hide() skips the OS teardown that close()
  // runs (which can hang at modal-panel z-order on Windows); force-destroy
  // happens only on app quit (before-quit) or an X/Esc cancel (which still
  // calls window.close() → destroy → the `closed` cancel handler). Registry
  // miss is handled by the generic window:close handler.
  askWindow()?.hide();
}

function computePosition(): { x: number; y: number } {
  const preset = WINDOW_PRESETS.ask;
  const wa = screen.getPrimaryDisplay().workArea;
  const { gapPx, edgeMarginPx, vertical, fallbackCenter } = ASK_DEFAULTS.anchor;
  if (lastHeadClient && petWindowGetter) {
    const pet = petWindowGetter();
    if (pet && !pet.isDestroyed()) {
      const [px, py] = pet.getPosition();
      const screenX = px + lastHeadClient.x;
      const screenY = py + lastHeadClient.y;
      // Centre horizontally over the head, clamped to the work area.
      const ax = Math.round(screenX - preset.width / 2);
      // Vertical: try above first (matches AskAnchorPolicy.vertical =
      // 'above' / 'auto'); 'below' is the explicit opposite. If the
      // requested side would clip the work area, flip — the LLM is
      // asking for input, dropping below is better than truncating.
      const aboveY = screenY - preset.height - gapPx;
      const belowY = screenY + gapPx;
      const fitsAbove = aboveY >= wa.y + edgeMarginPx;
      const fitsBelow = belowY <= wa.y + wa.height - preset.height - edgeMarginPx;
      let y: number;
      if (vertical === 'above') {
        y = fitsAbove ? aboveY : fitsBelow ? belowY : aboveY;
      } else if (vertical === 'below') {
        y = fitsBelow ? belowY : fitsAbove ? aboveY : belowY;
      } else {
        // auto: prefer above, fall back to below, fall back to clamped above.
        y = fitsAbove ? aboveY : fitsBelow ? belowY : aboveY;
      }
      // Re-clamp the chosen y to the work area (the fallback path may
      // overshoot when neither side fits).
      y = Math.max(wa.y + edgeMarginPx, Math.min(y, wa.y + wa.height - preset.height - edgeMarginPx));
      const x = Math.max(wa.x + edgeMarginPx, Math.min(ax, wa.x + wa.width - preset.width - edgeMarginPx));
      return { x, y };
    }
  }
  // Head anchor not reported yet — centre in the work area so the user has
  // a stable target while waiting. When fallbackCenter is false, skip the
  // centre and let the OS place it.
  if (!fallbackCenter) {
    return { x: Math.round(wa.x + edgeMarginPx), y: Math.round(wa.y + edgeMarginPx) };
  }
  return {
    x: Math.round(wa.x + (wa.width - preset.width) / 2),
    y: Math.round(wa.y + (wa.height - preset.height) / 2),
  };
}

export function registerAskIpc(getPetWindow: () => BrowserWindow | null): void {
  petWindowGetter = getPetWindow;

  // Ask window factory. Chrome + load behavior come from buildStandardWindow
  // (which layers preset.alwaysOnTop onto per-open opts). The ask preset sets
  // `alwaysOnTop: 'modal-panel'` so a pending question sits above the bubble
  // overlay. This factory only adds ask-specific bits: head anchor position
  // + the close/closed handlers (dismiss + quit signaling for the opener).
  const factory: WindowFactory = (preset, opts) => {
    const win = buildStandardWindow('ask', preset, opts);
    // Reposition before show so the window doesn't flash at screen center
    // for a frame (buildStandardWindow constructs with show:false; ready-
    // to-show triggers show).
    const { x, y } = computePosition();
    win.setPosition(x, y);
    // A dismiss WITHOUT a reply (Alt+F4, taskbar close, focus loss) on a
    // hideOnClose window fires `close` (intercepted into hide) but NOT
    // `closed`, so the opener would never learn the question was dismissed
    // and the parked turn would hang. The reply IPC path sets `replied`
    // first; this `close` handler only fires for a bare dismiss, sending an
    // empty-answers reply (the same cancel contract the renderer's Esc/X
    // uses - the ask tool returns no-answer) + ask:closed to release the
    // opener's input lock. Falls back to the pet only when the opener is
    // gone (e.g. a renderer reload during a pending ask).
    win.on('close', () => {
      if (replied) return;
      replied = true;
      const opener = currentOpener && !currentOpener.isDestroyed() ? currentOpener : (petWindowGetter?.() ?? null);
      if (opener && !opener.isDestroyed()) {
        opener.webContents.send('ask:reply', { answers: {} });
        opener.webContents.send('ask:closed', { id: 'current' });
      }
    });
    // Quit-time teardown: `closed` only fires when hideOnClose lets the
    // close proceed (app quit). Best-effort notify so a destroying opener
    // isn't left parked; the `close` handler above already covered user
    // dismisses.
    win.on('closed', () => {
      const opener = currentOpener && !currentOpener.isDestroyed() ? currentOpener : (petWindowGetter?.() ?? null);
      if (opener && !opener.isDestroyed()) {
        opener.webContents.send('ask:cancelled');
        opener.webContents.send('ask:closed', { id: 'current' });
      }
    });
    return win;
  };
  registerWindow('ask', factory);

  // ask:open needs the IPC sender so we can route the verdict back to the
  // right window — the `h` helper discards `event`, so this handler is
  // registered with `ipcMain.handle` directly.
  ipcMain.handle('ask:open', (event, payload: unknown) => {
    // Zod validates the wire shape — dsh-user-questions parity:
    // `questions: [{id?, question, detail?, header?, options?, multiSelect?}]`.
    // Throws on bad input.
    const parsed = AskAnyRequestSchema.safeParse(payload);
    if (!parsed.success) {
      const msg = `ask:open invalid: ${parsed.error.issues[0]?.message ?? 'bad shape'}`;
      log.error(msg);
      throw new Error(msg);
    }
    const req = parsed.data;
    pendingReq = req;
    replied = false;
    // Capture the opener for ask:reply / ask:closed routing. The pet is the
    // default fallback if the sender can't be resolved to a live window.
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    currentOpener = senderWin ?? petWindowGetter?.() ?? null;
    const optCount = req.questions.reduce((n, q) => n + (q.options?.length ?? 0), 0);
    log.info(`[ask] open: ${req.questions.length} q, ${optCount} options, opener=${currentOpener?.id ?? 'none'}`);

    // Notify the opener so it can flip askPending BEFORE the window shows
    // (a racing double-click must not sneak a new message in). Pet path uses
    // this to lock voice input; settings path uses it the same way.
    if (currentOpener && !currentOpener.isDestroyed()) {
      currentOpener.webContents.send('ask:opened', { id: 'current' });
    }

    // Reuse the existing window if it survived a previous ask — the user is
    // still mid-conversation, replacing the question beats stacking a
    // second one. The renderer resets its state on each 'ask:request'
    // event. The ask preset is alwaysOnTop: modal-panel so a fresh open
    // puts it above the bubble overlay on its own.
    if (!openWindow('ask', { alwaysOnTop: 'modal-panel' })) return false;
    const win = askWindow();
    if (!win) return true;
    // Refresh position so a head move since the last ask is honoured.
    const { x, y } = computePosition();
    win.setPosition(x, y);
    if (!win.isVisible()) win.show();
    win.focus();

    // Forward the request once the renderer is ready. For a fresh
    // window we wait for did-finish-load; for a reused one the
    // renderer is already mounted.
    const send = (): void => {
      if (!win || win.isDestroyed()) return;
      win.webContents.send('ask:request', req);
    };
    if (win.webContents.isLoading()) {
      win.webContents.once('did-finish-load', send);
    } else {
      send();
    }
    return true;
  });

  h('ask:reply', (payload: unknown) => {
    // CC parity: reply is `{ answers: { [questionText]: 'label' } }` keyed
    // by full question text — multi-select labels are comma-joined by the
    // renderer to match the upstream tool's flatten-into-string contract.
    // Route the reply to the OPENER (the window that opened this ask), not
    // unconditionally to the pet. The pet renderer doesn't know the ask
    // was opened from a different window; if it receives ask:reply it
    // would start a parallel sendMessage stream and the user's answer
    // would surface as pet bubbles. Fall back to the pet only when no
    // opener was captured (e.g. a legacy code path that bypassed
    // ask:open).
    const opener = currentOpener && !currentOpener.isDestroyed() ? currentOpener : (petWindowGetter?.() ?? null);
    const parsed = AskReplySchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`ask:reply invalid: ${parsed.error.issues[0]?.message ?? 'bad shape'}`);
    }
    replied = true;
    if (opener) {
      opener.webContents.send('ask:reply', { answers: parsed.data.answers });
      opener.webContents.send('ask:closed', { id: 'current' });
    }
    setImmediate(() => closeAsk());
    currentOpener = null;
    return true;
  });

  // No ask:close handler — the generic window:close(name='ask') in
  // main/index.ts handles destruction, and the factory's 'closed'
  // event handler already fires 'ask:closed' to the opener (releasing the
  // input lock). One generic close path instead of two ask-specific
  // IPCs that all do the same destroy().

  // Pull the most recent pending request and clear it. The ask renderer
  // calls this on mount to recover from the did-finish-load race (the
  // IPC `send` fires before React registers the listener, so a push-only
  // design loses the first event on every fresh window).
  h('ask:getPending', () => {
    const req = pendingReq;
    pendingReq = null;
    return req;
  });

  h('ask:setHeadAnchor', (payload: unknown) => {
    if (payload && typeof payload === 'object') {
      const p = payload as { x?: unknown; y?: unknown };
      if (typeof p.x === 'number' && typeof p.y === 'number') {
        lastHeadClient = { x: p.x, y: p.y };
      } else {
        lastHeadClient = null;
      }
    } else {
      lastHeadClient = null;
    }
    return true;
  });
}

// Thin handle wrapper — same pattern as in index.ts. Wraps every handler
// with error logging so a thrown handler is surfaced in main logs
// instead of silently turning into an unhandled promise rejection.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const h = (ch: string, fn: (...args: any[]) => any) => {
  ipcMain.handle(ch, async (_e, ...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log.error(`IPC ${ch} -> throw: ${(err as Error).message}`);
      throw err;
    }
  });
};
