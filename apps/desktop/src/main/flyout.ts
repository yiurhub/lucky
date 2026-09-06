// Transient flyout windows — small frameless transparent panels that pop
// out beside an action-panel icon. They live in their OWN OS window so
// their content is never clipped by the pet window's 280×360 rect and
// never needs scrollbars. Only one flyout exists at a time. Dismissed
// on blur (click anywhere else), Escape, or selection.
//
// State for the TTS flyout is PERSISTED: the pet hands its current settings
// to the flyout on open, and the flyout writes changes back through
// `settings.update` so they survive a restart. The persona flyout is
// self-sufficient (reads personas via IPC, switches session via
// settings.update).
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, ipcMain } from 'electron';
import { findPreloadScript } from './window-registry.js';
import log from './log.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const live2dDir = join(__dirname, '..', 'renderer');

// Estimated creation size per kind. The renderer reports its real measured
// size on mount (flyout:resize) so the window then fits exactly.
const SIZES: Record<string, { width: number; height: number }> = {
  personas: { width: 200, height: 220 },
  tts: { width: 210, height: 210 },
  models: { width: 220, height: 280 },
};

let flyoutWin: BrowserWindow | null = null;
// The pet window the open flyout is anchored to (for re-centering on
// resize). The flyout's own webContents is not the pet's, so we can't
// rediscover it from the resize IPC — remember it on open instead.
let flyoutPet: BrowserWindow | null = null;

function closeFlyout(): void {
  if (flyoutWin && !flyoutWin.isDestroyed()) flyoutWin.close();
  flyoutWin = null;
  flyoutPet = null;
}

interface OpenOpts {
  kind: string;
  state?: unknown;
}

export function registerFlyoutIpc(getPetWindow: () => BrowserWindow | null): void {
  // Center the flyout on the pet (live2d) character window — both axes —
  // so it overlays the character dead-center. Every flyout (personas / tts /
  // models) goes through this one path, so they all land at the same spot.
  // `flyout:resize` re-runs it after the renderer reports the real measured
  // size so the centering holds (a flyout larger than the window stays
  // centered and overflows symmetrically — that's by design, it's its own
  // OS window).
  function placeFlyout(win: BrowserWindow, pet: BrowserWindow): void {
    const [w, h] = win.getSize();
    const [px, py] = pet.getPosition();
    const [pw, ph] = pet.getSize();
    const fx = Math.round(px + pw / 2 - w / 2);
    const fy = Math.round(py + ph / 2 - h / 2);
    win.setPosition(fx, fy);
  }

  const open = (opts: OpenOpts, pet: BrowserWindow | null): boolean => {
    if (!pet) return false;
    closeFlyout(); // one flyout at a time
    flyoutPet = pet;

    const size = SIZES[opts.kind] ?? { width: 200, height: 200 };

    const win = new BrowserWindow({
      width: size.width,
      height: size.height,
      transparent: true,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      focusable: true,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        preload: findPreloadScript(),
      },
    });
    placeFlyout(win, pet);
    flyoutWin = win;

    const kindQ = encodeURIComponent(opts.kind);
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl) {
      void win.loadURL(`${devUrl}?window=flyout&kind=${kindQ}`);
    } else {
      void win.loadFile(join(live2dDir, 'index.html'), { query: { window: 'flyout', kind: opts.kind } });
    }

    win.on('closed', () => {
      if (flyoutWin === win) flyoutWin = null;
      if (flyoutPet === pet) flyoutPet = null;
      if (!pet.isDestroyed()) pet.webContents.send('flyout:closed', { kind: opts.kind });
    });

    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
      // Hand the TTS flyout its initial values (the pet's current state).
      if (opts.state !== undefined) win.webContents.send('flyout:init', opts.state);
      // Dismiss when focus leaves the flyout. Attached after a short delay
      // so the initial focus handshake doesn't trip an instant close. The
      // pet and the flyout are BOTH always-on-top, so the OS can bounce
      // focus once while settling — ignore any blur that lands within the
      // settle window after show, then close on blur normally.
      const shownAt = Date.now();
      setTimeout(() => {
        if (win.isDestroyed()) return;
        win.on('blur', () => {
          if (Date.now() - shownAt < 400) return;
          closeFlyout();
        });
      }, 150);
    });

    return true;
  };

  ipcMain.handle('flyout:open', async (e, opts: unknown) => {
    try {
      if (!opts || typeof opts !== 'object' || typeof (opts as OpenOpts).kind !== 'string') {
        throw new Error('flyout:open requires { kind }');
      }
      // Anchor to the window that opened the flyout (the action panel's
      // own window — correct for per-agent pet windows too), falling back
      // to the main pet window when the sender can't be resolved.
      const senderWin = BrowserWindow.fromWebContents(e.sender);
      const pet = senderWin && !senderWin.isDestroyed() ? senderWin : getPetWindow();
      return open(opts as OpenOpts, pet);
    } catch (err) {
      log.error(`IPC flyout:open -> throw: ${(err as Error).message}`);
      throw err;
    }
  });

  ipcMain.handle('flyout:close', async () => {
    closeFlyout();
    return true;
  });

  // The flyout measures its own content and asks to be resized to fit
  // (e.g. a persona list whose height depends on count). Re-place it
  // against the pet window it opened on so it stays centered. The resize
  // IPC's sender is the flyout's own webContents, so we use the pet window
  // remembered at open time rather than getPetWindow().
  ipcMain.handle('flyout:resize', (e, w: unknown, h: unknown) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return true;
    if (!Number.isFinite(w) || !Number.isFinite(h) || (w as number) <= 0 || (h as number) <= 0) return true;
    win.setSize(Math.round(w as number), Math.round(h as number));
    const pet = flyoutPet;
    if (pet && !pet.isDestroyed()) placeFlyout(win, pet);
    return true;
  });
}
