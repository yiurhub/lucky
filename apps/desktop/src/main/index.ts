import { join, basename, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { app, BrowserWindow, ipcMain, protocol, screen, Menu, globalShortcut, dialog, session, shell } from 'electron';
import { WINDOW_LIMITS } from '@shared/app-config.js';
import type {
  Settings,
  Persona,
  RegistrySource,
  ManageableSource,
  RegistryHit,
  ModelInfo,
  MessageCursorPage,
  BackendEnvelope,
  AdapterMeta,
  SkillPreview,
  McpPreview,
  ProviderPreview,
} from '@shared/types.js';
import type { UsageResult } from '@server/services/providers/usage-query';
import type { ProviderMeta, UsageScript } from '@server/config/schemas';
import { WINDOW_DEFAULTS } from './window-options.js';
import { PATHS } from './lucky-paths.js';
import { loadSettings, saveSettings, SettingsPatchSchema, getDefaultSettings } from './settings.js';
import { registerLive2DProtocol } from './protocol.js';
import { startPersonaWatcher } from './persona-watcher.js';
import { hasModel, getModelResources, getModelUrl, resolveModelUrl } from './live2d/model-loader.js';
import { setAlwaysOnTop, setIgnoreMouseEvents, close, resizeToFit, moveToClamped } from './window-control.js';
import {
  registerWindow,
  openWindow,
  buildStandardWindow,
  findPreloadScript,
  getWindow,
  markAppQuitting,
  warmupWindow,
} from './window-registry.js';
import { registerFlyoutIpc } from './flyout.js';
import { registerAskIpc } from './ask.js';
import { registerApprovalIpc } from './approval.js';
import { setupAgentsWindow } from './agents-dsh.js';
import { startBundledBackend, stopBundledBackend, waitForBackend } from './backend.js';
import {
  startVoice,
  feedVoice,
  stopVoice,
  listVoiceModels,
  downloadVoiceModel,
  removeVoiceModel,
  cancelVoiceDownload,
  pauseVoiceDownload,
} from './voice/stt.js';
import log from './log.js';

// Register `live2d://` as a privileged custom scheme BEFORE app is ready.
// Without this, renderer's `fetch('live2d://...')` from PIXI's Live2D loader
// is rejected by Electron's protocol security layer ("TypeError: fetch failed").
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'live2d',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
    },
  },
]);

// ANGLE backend selection. Default is D3D11 (set explicitly for clarity):
// on the NVIDIA dGPU — where the app should be pinned via Windows Graphics
// Settings ("high performance") — D3D11 is the standard path and composites
// transparent windows correctly (bubble overlay included). The historical
// `use-angle=gl` pin existed because this machine's AMD iGPU runs a 2020
// driver whose D3D11 path crashes; but under WGL the GPU compositor never
// presents a pure-DOM transparent window (the bubble overlay reports
// visible + healthy DOM yet paints nothing — WebGL canvases like the pet
// still show). So: D3D11 on the dGPU fixes the bubbles. To fall back to the
// old iGPU-safe GL pin, run with LUCKY_ANGLE=gl. The watchdog/blocklist
// switches stay: they keep Chromium from disabling the GPU on flaky
// hardware either way. Before ready.
app.commandLine.appendSwitch('use-angle', process.env.LUCKY_ANGLE ?? 'd3d11');
app.commandLine.appendSwitch('disable-gpu-watchdog');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

// App identity for the Windows taskbar / Task Manager — without this the
// running app shows as "Electron". Safe to call before ready; does not
// touch the userData path (unlike app.setName).
app.setAppUserModelId('Lucky Live2D');

const mainDir = fileURLToPath(new URL('.', import.meta.url));
const live2dDir = join(mainDir, '..', 'renderer');

// Read once at startup; the renderer queries this through `system:info`.
// `app.getAppPath()` is the canonical root (works in both dev and the bundled `out/` build).
const PKG = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf-8')) as {
  version: string;
  name: string;
};

let mainWindow: BrowserWindow | null = null;
let stopWatcher: (() => void) | null = null;
let settings: Settings = loadSettings();
// Per-window drag target keyed by BrowserWindow.id — frozen at drag start
// (position + size) so we never read getSize() back during moves. Reading
// it back on every mousemove is what feeds the Windows DPI rounding drift
// loop (see moveToClamped); a transparent frameless window creeps larger
// without the size freeze.
const dragState = new Map<number, { x: number; y: number; w: number; h: number }>();

// DevTools shortcut — hoisted to module scope so both the main pet
// window and the per-agent pet windows can share it. Frameless /
// no-app-menu setups (and windows where a modal has eaten focus) don't
// route Chromium's built-in Ctrl+Shift+I / F12 to the focused
// webContents, so we hook before-input-event directly.
function hookDevtoolsShortcut(wc: Electron.WebContents): void {
  wc.on('before-input-event', (event, input) => {
    const isToggle = (input.key.toLowerCase() === 'i' && input.control && input.shift) || input.key === 'F12';
    if (isToggle) {
      if (input.type === 'keyDown') wc.toggleDevTools();
      event.preventDefault();
    }
  });
}

// Fullscreen click-through overlay above the pet — chat bubbles live in
// their own OS window so a long reply can span the full screen width
// without being clipped by the pet's small rect. Display-only, never steals focus.
let bubbleOverlayWin: BrowserWindow | null = null;
// Head anchor in PET-WINDOW client coords, reported by the renderer. Held
// here so we can re-translate to screen coords on move/resize without
// round-tripping back to the renderer each time.
let lastHeadClient: { x: number; y: number } | null = null;

/** A fullscreen transparent overlay only needs to be on screen while it has
 *  something to paint. Keeps one hidden until content arrives and hides it
 *  again the moment the overlay reports its stack empty, so an idle overlay
 *  stops costing DWM compositing time. */
function makeOverlayVisibility(getWin: () => BrowserWindow | null): {
  show(): void;
  hide(): void;
} {
  const win = (): BrowserWindow | null => {
    const w = getWin();
    return w && !w.isDestroyed() ? w : null;
  };
  return {
    show(): void {
      const w = win();
      if (w && !w.isVisible()) {
        w.showInactive();
        // Re-layer into the DWM z-order — a transparent click-through
        // window shown via showInactive can sit un-composited until an
        // explicit moveTop() nudges Windows to paint it.
        w.moveTop();
      }
    },
    hide(): void {
      const w = win();
      if (w && w.isVisible()) w.hide();
    },
  };
}

const bubbleVis = makeOverlayVisibility(() => bubbleOverlayWin);

function createWindow(): void {
  const preloadPath = findPreloadScript();
  log.info(`[boot] createWindow: begin, preload=${preloadPath}`);
  const display = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = display.workAreaSize;
  const x = Math.max(0, sw - WINDOW_DEFAULTS.width - WINDOW_LIMITS.edgeOffset);
  const y = Math.max(0, sh - WINDOW_DEFAULTS.height - WINDOW_LIMITS.edgeOffset);

  // Diagnostic mode: LUCKY_FORCE_OPAQUE=1 renders the pet as a plain
  // opaque rectangle, so "renderer paints nothing" and "transparent
  // compositing failed on this machine" can be told apart with one env var.
  const forceOpaque = process.env.LUCKY_FORCE_OPAQUE === '1';
  mainWindow = new BrowserWindow({
    ...WINDOW_DEFAULTS,
    ...(forceOpaque ? { transparent: false, skipTaskbar: false, backgroundColor: '#101418' } : {}),
    title: 'Lucky Live2D',
    x,
    y,
    webPreferences: {
      ...WINDOW_DEFAULTS.webPreferences,
      preload: preloadPath,
    },
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
    log.info(`renderer: dev server at ${devUrl}`);
  } else {
    void mainWindow.loadFile(join(live2dDir, 'index.html'));
    log.info(`renderer: file at ${join(live2dDir, 'index.html')}`);
  }
  // A failed renderer load never reaches ready-to-show, so the window stays
  // hidden with zero signal — this listener is the only trace it happened.
  mainWindow.webContents.on('did-fail-load', (_e, errorCode, description, url) => {
    if (errorCode === -3) return; // ABORTED — routine navigation cancel
    log.warn(`renderer load failed (${errorCode}): ${description} ${url}`);
  });
  mainWindow.webContents.on('did-finish-load', () => log.info('[boot] did-finish-load'));
  // Preload parse/throw — the exact failure class that silently kills the
  // first paint. Without this hook it only surfaces as a missing show().
  mainWindow.webContents.on('preload-error', (_e, path, err) => {
    log.warn(`preload failed: ${path} ${err}`);
  });
  // The one death that dodges both did-fail-load and ready-to-show: the
  // renderer (or GPU helper) crashing before the first paint.
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    log.warn(`[boot] render-process-gone: ${details.reason} exitCode=${details.exitCode}`);
  });
  // Explicit DevTools shortcut — frameless / no-app-menu setups (and
  // windows where a modal has eaten focus) don't route Chromium's built-in
  // Ctrl+Shift+I / F12 to the focused webContents. Hooking before-input-event
  // on every webContents guarantees the shortcut opens DevTools regardless
  // of focus state, and preventDefault stops it before the React app sees it.
  hookDevtoolsShortcut(mainWindow.webContents);
  mainWindow.on('ready-to-show', () => {
    log.info('[boot] ready-to-show → show()');
    mainWindow?.show();
    // visible=true + sane bounds while the user sees nothing = the window
    // IS on screen but paints nothing (transparent/empty) — the split
    // between "never shown" and "shown but physically invisible".
    log.info(
      `[boot] pet window shown, visible=${mainWindow?.isVisible()}, bounds=${JSON.stringify(mainWindow?.getBounds())}`
    );
    // Pet window keeps the default click semantics so every click within
    // the pet rect is delivered to the renderer. setIgnoreMouseEvents here
    // would prevent model-area clicks from reaching PIXI (breaks the
    // click-reaction feature). The renderer's CSS uses `pointer-events: none`
    // on `.root` and `pointer-events: auto` on the stage canvas, action panel,
    // input, and bubbles to route events to the right React handlers.
  });

  // Pipe renderer console output into the main process log so we can see
  // it in the terminal (no DevTools needed).
  mainWindow.webContents.on('console-message', (_e, level, message, line, source) => {
    const tag = ['log', 'warn', 'error', 'info'][level] ?? 'log';
    log.info(`[renderer ${tag}] ${message} (${source}:${String(line)})`);
  });

  // Suppress Electron's default context menu. The renderer's React
  // onContextMenu opens the custom action panel — without this the OS
  // shows a generic black menu on top of it.
  mainWindow.webContents.on('context-menu', (e) => {
    e.preventDefault();
  });
  mainWindow.on('closed', () => {
    stopWatcher?.();
    stopWatcher = null;
    if (bubbleOverlayWin && !bubbleOverlayWin.isDestroyed()) bubbleOverlayWin.destroy();
    bubbleOverlayWin = null;
    mainWindow = null;
    // Closing the pet exits the app. hideOnClose secondary windows (console,
    // agents) stay alive hidden, which would stop window-all-closed from
    // firing — quit explicitly so before-quit marks quitting and the hidden
    // windows get destroyed instead of re-hidden, letting the process exit.
    if (process.platform !== 'darwin') app.quit();
  });

  // Window sizing is renderer-driven via window:resizeToFit — the bubble
  // stack can grow up without being clipped at the top of the pet window.
  // Renderer chooses width = WINDOW_DEFAULTS.width (desktop-pet look) and
  // height = max(WINDOW_DEFAULTS.height, bubble + model + input).

  stopWatcher = startPersonaWatcher(settings.sessionId);

  setAlwaysOnTop(mainWindow, settings.alwaysOnTop);

  // Whenever the pet window moves or resizes, the head's screen position
  // changes — re-translate the held client anchor and push the new screen
  // anchor to the bubble overlay so the stack follows the character.
  mainWindow.on('move', () => {
    sendBubbleAnchor();
  });
  mainWindow.on('resize', () => {
    sendBubbleAnchor();
  });

  startCursorTracker();
}

// Last bubble snapshot the pet pushed — held so a replay can fire when the
// overlay finishes loading (it may mount after the first reply already streamed in).
let lastBubbles: unknown = null;

// Per-agent pet windows — each non-`main` agent gets its own OS window when
// the user opens one via `pet:open`. The renderer reads its agent id from
// the `?agent=<id>` URL query so its SSE stream and persona bindings are
// scoped to that agent. Position is staggered so multiple windows don't
// stack on top of each other.
const petWindows = new Map<string, BrowserWindow>();

function openPetWindow(agentId: string): boolean {
  if (agentId === 'main') {
    // Main agent always uses the legacy single-window path — open it
    // if it isn't already, otherwise focus.
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.focus();
      return true;
    }
    createWindow();
    return true;
  }
  const existing = petWindows.get(agentId);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return true;
  }
  const display = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = display.workAreaSize;
  // Stagger each new window diagonally so users can see all of them.
  const stagger = petWindows.size * 36;
  const w = new BrowserWindow({
    ...WINDOW_DEFAULTS,
    x: Math.max(0, sw - WINDOW_DEFAULTS.width - WINDOW_LIMITS.edgeOffset - stagger),
    y: Math.max(0, sh - WINDOW_DEFAULTS.height - WINDOW_LIMITS.edgeOffset - stagger),
    title: `Lucky · @${agentId}`,
    webPreferences: {
      ...WINDOW_DEFAULTS.webPreferences,
      preload: findPreloadScript(),
    },
  });
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void w.loadURL(`${devUrl}?agent=${encodeURIComponent(agentId)}`);
  } else {
    void w.loadFile(join(live2dDir, 'index.html'), { query: { agent: agentId } });
  }
  hookDevtoolsShortcut(w.webContents);
  w.on('ready-to-show', () => w.show());
  w.webContents.on('console-message', (_e, level, message, line, source) => {
    const tag = ['log', 'warn', 'error', 'info'][level] ?? 'log';
    log.info(`[renderer ${tag} @${agentId}] ${message} (${source}:${String(line)})`);
  });
  w.webContents.on('context-menu', (e) => e.preventDefault());
  w.on('closed', () => {
    if (petWindows.get(agentId) === w) petWindows.delete(agentId);
  });
  petWindows.set(agentId, w);
  log.info(`opened pet window for @${agentId}`);
  startCursorTracker();
  return true;
}

function closePetWindow(agentId: string): boolean {
  if (agentId === 'main') {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    return true;
  }
  const w = petWindows.get(agentId);
  if (!w) return false;
  w.close();
  return true;
}

// Global cursor tracker — the pet follows the cursor anywhere on the virtual
// desktop, not just inside its own window, so there is no "left the window →
// reset gaze" path: the cursor is always somewhere on screen. Electron main
// has no global mouse-move event, so we poll screen.getCursorScreenPoint() on
// a timer and forward changed positions to every live pet window, each tagged
// with that window's own screen origin so the renderer can map the global
// point into canvas-local coords. Auto-stops once no pet window remains.
let cursorTimer: NodeJS.Timeout | null = null;
let lastCursorX = Number.NaN;
let lastCursorY = Number.NaN;
const CURSOR_POLL_MS = 33; // ~30Hz; the model's focus controller lerps, so this stays smooth without busy-polling.

function livePetWindows(): BrowserWindow[] {
  const wins: BrowserWindow[] = [];
  if (mainWindow && !mainWindow.isDestroyed()) wins.push(mainWindow);
  for (const w of petWindows.values()) if (!w.isDestroyed()) wins.push(w);
  return wins;
}

// Resolve which session a given webContents is "live for". Pet windows
// carry `?agent=<sid>` in their URL (set by openPetWindow); the main
// window carries no agent param and falls back to settings.sessionId.
// Tolerant of malformed URLs / missing params so a window mid-load
// never crashes the IPC chain.
function sessionIdForSender(sender: Electron.WebContents): string {
  try {
    const url = new URL(sender.getURL());
    const agent = url.searchParams.get('agent');
    if (agent && agent !== 'main') return agent;
  } catch {
    /* fall through */
  }
  return settings.sessionId;
}

function startCursorTracker(): void {
  if (cursorTimer) return;
  const tick = (): void => {
    const wins = livePetWindows();
    if (wins.length === 0) {
      stopCursorTracker();
      return;
    }
    const p = screen.getCursorScreenPoint();
    // Dedup: skip the IPC unless the cursor actually moved. Keeps the renderer
    // idle (and the rAF coalesced to one focus() per frame) while the mouse
    // is still.
    if (p.x === lastCursorX && p.y === lastCursorY) return;
    lastCursorX = p.x;
    lastCursorY = p.y;
    for (const w of wins) {
      try {
        const [wx, wy] = w.getPosition();
        w.webContents.send('cursor:screen', { cx: p.x, cy: p.y, wx, wy });
      } catch {
        /* window tearing down between poll and send */
      }
    }
  };
  cursorTimer = setInterval(tick, CURSOR_POLL_MS);
}

function stopCursorTracker(): void {
  if (!cursorTimer) return;
  clearInterval(cursorTimer);
  cursorTimer = null;
}

// Create the fullscreen, transparent, click-through overlay that paints chat
// bubbles above the pet's head. Idempotent — lives the whole app lifetime,
// fully transparent until the pet pushes messages.
function createBubbleOverlay(): void {
  if (bubbleOverlayWin && !bubbleOverlayWin.isDestroyed()) return;
  const b = screen.getPrimaryDisplay().bounds;
  bubbleOverlayWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    transparent: true,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    focusable: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // The overlay sits above the pet and covers the screen; Chromium's
      // occlusion tracker would otherwise flag the PET as occluded and
      // throttle its rAF loop to ~1Hz, which is the pipeline that pushes
      // bubble updates — perceived as sluggish bubble streaming.
      backgroundThrottling: false,
      preload: findPreloadScript(),
    },
  });
  // Display-only click-through: events pass straight through to windows
  // beneath WITHOUT being routed through this renderer. `forward: true` would
  // make the OS forward every mouse-move across the whole screen into this
  // process (continuous IPC + hit-test work) for nothing — the bubble
  // surface has no mouse handlers, so there is nothing to receive them.
  bubbleOverlayWin.setIgnoreMouseEvents(true, { forward: false });
  // Pipe the overlay renderer's console into the main log. This window has
  // no DevTools shortcut, so without this a render error or a missed IPC
  // event here is completely invisible — which is why "bubbles don't show"
  // had no clue in the terminal.
  bubbleOverlayWin.webContents.on('console-message', (_e, level, message, line, source) => {
    const tag = ['log', 'warn', 'error', 'info'][level] ?? 'log';
    log.info(`[bubble ${tag}] ${message} (${source}:${String(line)})`);
  });
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void bubbleOverlayWin.loadURL(`${devUrl}?window=bubbles`);
    log.info(`bubble overlay: dev at ${devUrl}?window=bubbles`);
  } else {
    void bubbleOverlayWin.loadFile(join(live2dDir, 'index.html'), { query: { window: 'bubbles' } });
    log.info('bubble overlay: file loaded');
  }
  bubbleOverlayWin.on('closed', () => {
    if (bubbleOverlayWin === null) return;
    bubbleOverlayWin = null;
  });
  // Window stays hidden on load; bubbleVis shows it when the pet pushes
  // non-empty messages and the overlay reports back (bubble:empty) once its
  // stack has been destroyed, so an idle overlay stops costing DWM
  // compositing time.
}

// Translate the pet's held client head-anchor into the overlay window's
// client coords and push it. Called on pet move/resize and on fresh anchor.
// The renderer applies `.bubble-stack { transform: translateX(-50%) }` to
// centre each bubble on the head.
function sendBubbleAnchor(): void {
  if (!bubbleOverlayWin || bubbleOverlayWin.isDestroyed()) return;
  if (!mainWindow || mainWindow.isDestroyed() || !lastHeadClient) return;
  const [px, py] = mainWindow.getPosition();
  const [ox, oy] = bubbleOverlayWin.getPosition();
  bubbleOverlayWin.webContents.send('bubble:anchor', {
    x: px + lastHeadClient.x - ox,
    y: py + lastHeadClient.y - oy,
  });
}

// Re-bind a different sessionId to the pet window — settings + persona
// watcher follow.
function rebindSession(newSessionId: string): void {
  if (!mainWindow) return;
  settings = { ...settings, sessionId: newSessionId };
  saveSettings(settings);
  stopWatcher?.();
  stopWatcher = startPersonaWatcher(newSessionId);
  mainWindow.webContents.send('session:persona-changed', { sessionId: newSessionId });
}

function registerIpc(): void {
  // Wrap every handler with error logging only — success traffic is too
  // noisy on every mouse-move during dragging.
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

  h('settings:get', () => settings);

  // Zod-parsed default settings so the renderer can show "reset to default"
  // affordances without hardcoding any default value on its side.
  // Re-parsed on every call — cheap, keeps the source of truth in one place.
  h('settings:defaults', () => getDefaultSettings());

  // ── fs — Explorer file browsing (ipcBridge.fs parity). Electron
  // main owns the filesystem; the renderer gets a typed, size-capped
  // window onto it. Paths are absolute OS paths; `fs:list` with an empty
  // path starts at the lucky root (`~/.lucky/`).
  const FS_PREVIEW_LIMIT = 1024 * 1024;
  const FS_ROOT = PATHS.root;

  h('fs:home', () => FS_ROOT);

  h('fs:list', async (p: string) => {
    const dir = p || FS_ROOT;
    const dirents = await readdir(dir, { withFileTypes: true });
    const entries: Array<{ name: string; path: string; isDir: boolean; size: number; mtimeMs: number }> = [];
    for (const d of dirents) {
      const abs = join(dir, d.name);
      let size = 0;
      let mtimeMs = 0;
      try {
        const s = await stat(abs);
        size = s.size;
        mtimeMs = s.mtimeMs;
      } catch {
        // broken symlink or vanished entry — list with zeros
      }
      entries.push({ name: d.name, path: abs, isDir: d.isDirectory(), size, mtimeMs });
    }
    entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
    return entries;
  });

  h('fs:read', async (p: string) => {
    const s = await stat(p);
    if (s.isDirectory()) throw new Error('is a directory');
    if (s.size > FS_PREVIEW_LIMIT) throw new Error('file too large to preview');
    return await readFile(p, 'utf8');
  });

  // fs:search — project filename search (fs/search parity over one root:
  // the workspace dir). Walks the tree bounded (20k entries, skips node_modules
  // + .git like listFiles), filters by name/path substring, returns hits with
  // the absolute path + path relative to the root. The renderer ranks them.
  const FS_SEARCH_MAX_FILES = 20_000;
  h('fs:search', async (root: string, query: string) => {
    const dir = root || FS_ROOT;
    const q = String(query ?? '')
      .trim()
      .toLowerCase();
    const hits: Array<{ name: string; full_path: string; relative_path: string; is_dir: boolean }> = [];
    const stack: string[] = [dir];
    let visited = 0;
    while (stack.length > 0 && visited < FS_SEARCH_MAX_FILES) {
      const current = stack.pop()!;
      let dirents: import('node:fs').Dirent[];
      try {
        dirents = await readdir(current, { withFileTypes: true });
      } catch {
        continue; // unreadable dir — skip
      }
      for (const d of dirents) {
        if (visited++ > FS_SEARCH_MAX_FILES) break;
        if (d.name === 'node_modules' || d.name === '.git') continue;
        const abs = join(current, d.name);
        const isDir = d.isDirectory();
        const rel = relative(dir, abs).replace(/\\/g, '/');
        if (!q || d.name.toLowerCase().includes(q) || rel.toLowerCase().includes(q)) {
          hits.push({ name: d.name, full_path: abs, relative_path: rel, is_dir: isDir });
        }
        if (isDir) stack.push(abs);
      }
    }
    return hits;
  });

  h('fs:rename', async (p: string, newName: string) => {
    await rename(p, join(dirname(p), newName));
    return true;
  });

  h('fs:delete', async (p: string) => {
    const s = await stat(p);
    if (s.isDirectory()) throw new Error('is a directory');
    await unlink(p);
    return true;
  });

  h('fs:import', async (targetDir: string, sourcePaths: string[]) => {
    await mkdir(targetDir, { recursive: true });
    let copied = 0;
    for (const src of sourcePaths) {
      try {
        await copyFile(src, join(targetDir, basename(src)));
        copied += 1;
      } catch {
        // skip unreadable / non-file sources
      }
    }
    return copied;
  });

  // Active session id (settings.sessionId is the source of truth). Used by
  // surfaces that don't have a store (e.g. the persona flyout renders
  // without a StoresProvider) and need to call session-bound IPC.
  h('sessions:active', () => settings.sessionId);

  // Build info — version + platform + electron + node. Read from
  // package.json once at startup; the renderer uses this for the About
  // panel so the version string never has to be typed twice.
  h('system:info', () => ({
    name: PKG.name,
    version: PKG.version,
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
    platform: process.platform,
  }));

  // Generic window opener — pass the registered window name (matches
  // WINDOW_PRESETS keys). Optional second arg opts the window into
  // alwaysOnTop; default is whatever the preset says (usually NOT on top).
  h('window:open', (name: unknown, opts?: { alwaysOnTop?: boolean | 'modal-panel' }) => {
    if (typeof name !== 'string' || !name) {
      throw new Error('window:open requires a non-empty string name');
    }
    return openWindow(name, opts ?? {});
  });

  // Native folder picker — the upstream-clone "workspace / open folder"
  // lane (GuidWorkspaceFootnote / GuidActionRow `/open`). Parent-less
  // so the dialog can anchor on the focused window from any caller.
  h('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || r.filePaths.length === 0) return null;
    return r.filePaths[0];
  });
  // Native file picker — the upstream-clone attach / `@`-file lanes. Multi-
  // select, any extension (the sendbox filters supported kinds later).
  h('dialog:pickFiles', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
    if (r.canceled || r.filePaths.length === 0) return [];
    return r.filePaths;
  });

  // Move an arbitrary window by a relative delta. Seeds the per-window drag
  // target (position + size) from getPosition()/getSize() on the first
  // move of a drag, then accumulates dx/dy without readback — the readback
  // loop is the DPI rounding drift bug on Windows (see moveToClamped).
  // Size locked at drag start so it can't creep larger on every mousemove.
  function moveBy(win: BrowserWindow, dx: number, dy: number): void {
    let state = dragState.get(win.id);
    if (!state) {
      const [x, y] = win.getPosition();
      const [w, h] = win.getSize();
      state = { x, y, w, h };
      dragState.set(win.id, state);
    }
    state.x += dx;
    state.y += dy;
    moveToClamped(win, state.x, state.y, state.w, state.h);
  }
  h('settings:update', (patch: unknown) => {
    const parsed = SettingsPatchSchema.safeParse(patch);
    if (!parsed.success) {
      throw new Error(
        'Invalid settings patch: ' + parsed.error.issues.map((i: { message: string }) => i.message).join('; ')
      );
    }
    const next: Settings = { ...settings, ...parsed.data };
    if (parsed.data.sessionId && parsed.data.sessionId !== settings.sessionId) {
      rebindSession(parsed.data.sessionId);
    } else {
      settings = next;
      saveSettings(settings);
    }
    if (parsed.data.alwaysOnTop !== undefined && mainWindow) {
      setAlwaysOnTop(mainWindow, parsed.data.alwaysOnTop);
    }
    // Broadcast new settings to every open window so controlled inputs
    // (checkboxes, etc.) reflect the saved value without close + reopen.
    // Settings are the source of truth on the main side; renderers re-derive.
    const allWins = BrowserWindow.getAllWindows();
    for (const w of allWins) {
      if (!w.isDestroyed()) w.webContents.send('settings:updated', next);
    }
    return settings;
  });

  // Persona read/write. Routed through the backend HTTP API
  // (`/api/v1/personas/...`) so the same path serves the renderer here and
  // any future HTTP client (CLI, scripts). One write path keeps the
  // "save did nothing" failure mode out.
  // Inline each persona's avatar.png as a data URL so the renderer can
  // use `persona.avatar` directly as an <img> src — no per-card HTTP hop.
  const withAvatar = async (p: Persona): Promise<Persona> => {
    try {
      const buf = await readFile(join(dirname(PATHS.persona(p.id)), 'avatar.png'));
      return { ...p, avatar: `data:image/png;base64,${buf.toString('base64')}` };
    } catch {
      return p;
    }
  };
  h('personas:list', () =>
    backendGet<{ personas: Persona[] }>('/api/v1/personas').then((r) =>
      Promise.all((r?.personas ?? []).map(withAvatar))
    )
  );
  // personas:current resolves the persona bound to the live-config
  // session (`live2d-config.json.sessionId`, via sessionIdForSender's
  // settings fallback — pet `?agent=` overrides still win per window).
  // The backend session fold (`boundPersona`) is the only authority: its
  // route 404s until the dsh phase materializes the session, and naming a
  // default here would put an unrelated character on the stage that nothing
  // later corrects. Null means "not resolvable yet" — callers re-pull.
  ipcMain.handle('personas:current', async (e) => {
    const sid = sessionIdForSender(e.sender);
    try {
      const remote = await backendGet<{ persona?: string; boundPersona?: string }>(
        `/api/v1/sessions/${encodeURIComponent(sid)}`
      ).catch(() => null);
      const pid = remote?.boundPersona || remote?.persona;
      if (!pid) return null;
      const personaRaw = await readFile(PATHS.persona(pid), 'utf-8');
      return await withAvatar(JSON.parse(personaRaw) as Persona);
    } catch (err) {
      log.warn(`personas:current: resolve failed for ${sid}: ${(err as Error).message}`);
      return null;
    }
  });
  h('personas:modelResources', (id: string) => getModelResources(id));
  h('personas:hasModel', (id: string) => hasModel(id));
  h('personas:modelUrl', (id: string) => getModelUrl(id));
  // Resolve an arbitrary live2d_model value to a live2d:// URL (the
  // persona editor's unsaved preview — getModelUrl only works for a
  // saved persona on disk).
  h('models:resolve', (value: string) => resolveModelUrl(String(value ?? '')));
  // models:list scans ~/.lucky/live2d through the backend's
  // /api/v1/live2d/models, which lists the same dirs without parsing
  // model3.json. Resolution to live2d:// URLs still happens in
  // model-loader.ts because no other client needs it.
  h('models:list', () => backendGet<{ models: ModelInfo[] }>('/api/v1/live2d/models').then((r) => r?.models ?? []));

  h('personas:create', (raw: unknown) =>
    backendPost<{ ok: true; id: string; persona: Persona }>('/api/v1/personas', raw ?? {}).then(async (r) => {
      if (!r.ok) throw new Error(r.error ?? `保存失败：HTTP ${r.status}`);
      // Broadcast so the personas:list-changed subscriber in core/stores.tsx
      // re-fetches and the persona panel grid reflects the new row. Without
      // this, save writes the file but the panel keeps showing stale data.
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('personas:list-changed');
      }
      return { ...r.data, persona: await withAvatar(r.data.persona) };
    })
  );
  h('personas:update', (id: unknown, raw: unknown) => {
    if (typeof id !== 'string' || !id) throw new Error('personas:update: id required');
    return backendPut<{ ok: true; id: string; persona: Persona }>(
      `/api/v1/personas/${encodeURIComponent(id)}`,
      raw ?? {}
    ).then(async (r) => {
      if (!r.ok) throw new Error(r.error ?? `保存失败：HTTP ${r.status}`);
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('personas:list-changed');
      }
      return { ...r.data, persona: await withAvatar(r.data.persona) };
    });
  });
  // Persist the persona's avatar image — the renderer's Live2D head
  // close-up, captured from the persona editor preview canvas.
  h('personas:set-avatar', (id: unknown, dataUrl: unknown) => {
    if (typeof id !== 'string' || !id) throw new Error('personas:set-avatar: id required');
    if (typeof dataUrl !== 'string' || !dataUrl) throw new Error('personas:set-avatar: dataUrl required');
    return backendPut<{ ok: true; id: string; persona: Persona }>(`/api/v1/personas/${encodeURIComponent(id)}/avatar`, {
      dataUrl,
    }).then(async (r) => {
      if (!r.ok) throw new Error(r.error ?? `保存头像失败：HTTP ${r.status}`);
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('personas:list-changed');
      }
      return { ...r.data, persona: await withAvatar(r.data.persona) };
    });
  });
  h('personas:remove', (id: string) =>
    backendDelete<{ ok: boolean }>(`/api/v1/personas/${encodeURIComponent(id)}`).then((r) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('personas:list-changed');
      }
      return r;
    })
  );

  // Backend HTTP calls — main forwards IPCs from the settings window's
  // Sessions/Backend/Tools panels to the lucky HTTP API at apiBaseUrl.
  // Read paths fall through to null on failure (renderer's EmptyState
  // catches it). Write paths return a discriminated BackendResult so the
  // caller can surface the backend's actual error field (a generic
  // "后端不可达" used to fire for valid 400s too).
  type BackendResult<T> = BackendEnvelope<T>;

  /** Backstop for every backend call — the backend's own bounds (MCP probe
   *  15s, connect settle 30s) are the real limits; this guarantees a request
   *  that never answers can't hold a renderer-side lock (or a panel spinner)
   *  forever. */
  const BACKEND_TIMEOUT_MS = 60_000;

  /** Timeout-aware error text for the fetch-layer catch below. */
  function fetchFailMsg(e: unknown): string {
    const err = e as Error;
    return err.name === 'TimeoutError' ? `后端超过 ${BACKEND_TIMEOUT_MS / 1000}s 未响应` : err.message;
  }

  /** A backend that is not reachable yet is a supported state, not a failure:
   *  the read helpers below hand their callers null / `status: 0`, the
   *  renderer treats that as "not up yet" and refetches when the health probe
   *  flips live, and a backend that died is respawned (backend.ts). A boot that
   *  reads before `lucky serve` is listening is ordinary, so it is logged at
   *  debug — a rejected *response* is still an error by the callers that own
   *  it, and the renderer's own health surfaces report the state to the user. */
  function logUnreachable(method: string, path: string, e: unknown): void {
    log.debug(`backend ${method} ${path} unreachable: ${fetchFailMsg(e)} — treated as "not up yet"`);
  }

  async function backendGet<T>(path: string): Promise<T | null> {
    try {
      const res = await fetch(`${settings.apiBaseUrl}${path}`, { signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS) });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch (e) {
      logUnreachable('GET', path, e);
      return null;
    }
  }
  // Envelope read path — non-2xx and transport failures come back as
  // `{ ok:false, status, error }` (status 0 = unreachable) instead of null,
  // so the renderer can tell "backend down" from "HTTP 404".
  async function backendGetOk<T>(path: string): Promise<BackendEnvelope<T>> {
    try {
      const res = await fetch(`${settings.apiBaseUrl}${path}`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: unknown };
        return {
          ok: false,
          status: res.status,
          error: typeof body.error === 'string' ? body.error : `HTTP ${res.status}`,
        };
      }
      return { ok: true, data: (await res.json()) as T };
    } catch (e) {
      const msg = (e as Error).message;
      logUnreachable('GET', path, e);
      return { ok: false, status: 0, error: msg };
    }
  }
  // Preview routes wrap their payload in `{ preview }` — unwrap it into the
  // envelope the IPC contract promises.
  async function backendPreview<P>(path: string): Promise<BackendEnvelope<P>> {
    const r = await backendGetOk<{ preview: P }>(path);
    return r.ok ? { ok: true, data: r.data.preview } : r;
  }
  /** Query string from non-empty values only. */
  function qs(params: Record<string, string | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    return q.toString();
  }

  async function backendPost<T>(path: string, body: unknown): Promise<BackendResult<T>> {
    let res: Response;
    try {
      res = await fetch(`${settings.apiBaseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
      });
    } catch (e) {
      const msg = fetchFailMsg(e);
      log.error(`backend POST ${path} failed: ${msg}`);
      return { ok: false, status: 0, error: msg };
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: unknown; needsAuth?: unknown };
      return {
        ok: false,
        status: res.status,
        error: typeof errBody.error === 'string' ? errBody.error : `HTTP ${res.status}`,
        // Probe verdicts ride the error body (401/403 = alive but unauthenticated)
        // — surfaced so callers can distinguish them from real failures.
        needsAuth: typeof errBody.needsAuth === 'boolean' ? errBody.needsAuth : undefined,
      };
    }
    return { ok: true, data: (await res.json()) as T };
  }
  async function backendPut<T>(path: string, body: unknown): Promise<BackendResult<T>> {
    let res: Response;
    try {
      res = await fetch(`${settings.apiBaseUrl}${path}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
      });
    } catch (e) {
      const msg = fetchFailMsg(e);
      log.error(`backend PUT ${path} failed: ${msg}`);
      return { ok: false, status: 0, error: msg };
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: unknown; needsAuth?: unknown };
      return {
        ok: false,
        status: res.status,
        error: typeof errBody.error === 'string' ? errBody.error : `HTTP ${res.status}`,
        // Probe verdicts ride the error body (401/403 = alive but unauthenticated)
        // — surfaced so callers can distinguish them from real failures.
        needsAuth: typeof errBody.needsAuth === 'boolean' ? errBody.needsAuth : undefined,
      };
    }
    return { ok: true, data: (await res.json()) as T };
  }
  async function backendDelete<T>(path: string): Promise<BackendResult<T>> {
    let res: Response;
    try {
      res = await fetch(`${settings.apiBaseUrl}${path}`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
      });
    } catch (e) {
      const msg = fetchFailMsg(e);
      log.error(`backend DELETE ${path} failed: ${msg}`);
      return { ok: false, status: 0, error: msg };
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: unknown; needsAuth?: unknown };
      return {
        ok: false,
        status: res.status,
        error: typeof errBody.error === 'string' ? errBody.error : `HTTP ${res.status}`,
        // Probe verdicts ride the error body (401/403 = alive but unauthenticated)
        // — surfaced so callers can distinguish them from real failures.
        needsAuth: typeof errBody.needsAuth === 'boolean' ? errBody.needsAuth : undefined,
      };
    }
    return { ok: true, data: (await res.json()) as T };
  }

  h('sessions:list', async () => {
    const r = await backendGet<{ sessions: unknown[] }>('/api/v1/sessions');
    return r?.sessions ?? [];
  });
  h('sessions:get', (id: string) => backendGet<unknown>(`/api/v1/sessions/${id}`));
  h('sessions:create', (body?: { id?: string; persona?: string; model?: string }) =>
    backendPost<unknown>('/api/v1/sessions', body ?? {})
  );
  h('sessions:bind', async (id: string) => {
    const r = await backendPost<{ ok: boolean }>(`/api/v1/sessions/${id}/bind`, {});
    // Broadcast session:active-changed so the pet reloads chat history from
    // the new checkpoint. Without this, the bind only flips a server flag
    // and the renderer's chat keeps showing the old session's messages.
    if (r?.ok) {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('session:active-changed', { sessionId: id });
      }
    }
    return r;
  });
  // Persona-only rebind — updates the session's persona without changing
  // the active session. The flyout calls this so picking a character
  // doesn't kick the user into a different conversation thread.
  h('sessions:bind-persona', async (body: { id: string; persona: string }) => {
    const r = await backendPost<{ ok: boolean }>(`/api/v1/sessions/${body.id}/persona`, { persona: body.persona });
    // Broadcast so the personas panel's "active" highlight moves immediately
    // — the store re-fetches current persona + hasModel on this event (see
    // useInit in stores.tsx). Without it the highlight only updates if the
    // on-disk watcher happens to fire, which is indirect and often missed.
    if (r?.ok) {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('session:persona-changed', { sessionId: body.id });
      }
    }
    return r;
  });
  h('sessions:history', (params: { id: string; limit?: number }) =>
    backendGet<{
      id: string;
      count: number;
      messages: Array<{
        id: string;
        role: string;
        content: string;
        toolName?: string;
        tokenCount: number;
        createdAt: number;
      }>;
    }>(`/api/v1/sessions/${params.id}/history${params.limit ? `?limit=${params.limit}` : ''}`)
  );
  // Cursor-paged transcript window (MessageCursorPage parity) — the
  // SessionDetail modal + conversation page page backward through a
  // 1000+ message history instead of mounting it all at once.
  h(
    'sessions:messages',
    (params: {
      id: string;
      limit?: number;
      before?: string;
      anchorMessageId?: string;
      contentMode?: 'compact' | 'full';
    }) => {
      const qs = new URLSearchParams();
      if (params.limit !== undefined) qs.set('limit', String(params.limit));
      if (params.before) qs.set('before', params.before);
      if (params.anchorMessageId) qs.set('anchor_message_id', params.anchorMessageId);
      if (params.contentMode) qs.set('content_mode', params.contentMode);
      const q = qs.toString();
      return backendGet<MessageCursorPage>(`/api/v1/sessions/${params.id}/messages${q ? `?${q}` : ''}`);
    }
  );
  h('sessions:delete', (id: string) => backendDelete<{ ok: boolean }>(`/api/v1/sessions/${id}`));
  h('sessions:reset', (id: string) => backendPost<{ ok: boolean }>(`/api/v1/sessions/${id}/reset`, {}));
  h('sessions:stats', (id: string) =>
    backendGet<{
      id: string;
      messageCount: number;
      modelId: string;
      contextWindow: number;
      maxTokens: number;
      currentTokens: number;
      usage: number;
    }>(`/api/v1/sessions/${id}/stats`)
  );
  h('llm:models', async () => {
    const r = await backendGet<{
      defaultModel: string;
      models: { id: string; provider: string; contextWindow: number; maxTokens: number; displayName?: string }[];
    }>('/api/v1/models');
    return r?.models ?? [];
  });

  h('config:export', () => backendGetOk<unknown>('/api/v1/config/export'));

  // TTS engine registry — the renderer reads the wired-up engines + active
  // defaults.tts.primary. Backend derives from loadConfig(); we proxy.
  h('tts:engines', () =>
    backendGet<{
      active: string;
      engines: { id: string; displayName: string; providerId: string; modelId: string }[];
      providers: { id: string; baseUrl: string }[];
    }>('/api/v1/tts/engines')
  );
  // Create a TTS engine — appends a TTS model to a provider and optionally
  // makes it active. Surfaces the Zod / 4xx message as-is so the modal can
  // show it without a translation layer.
  h(
    'tts:create-engine',
    (body: { providerId: string; modelId: string; displayName: string; url: string; setActive?: boolean }) =>
      backendPost<
        | {
            ok: boolean;
            engineId: string;
            active: string;
            engines: { id: string; displayName: string; providerId: string; modelId: string }[];
          }
        | { error: string }
      >('/api/v1/tts/engines', body)
  );
  // Patch an engine's displayName + url. `setActive` also moves
  // defaults.tts.primary. Backend returns the refreshed row + full list +
  // new active id so the renderer can replace list state in one IPC call.
  h(
    'tts:update-engine',
    (providerId: string, modelId: string, body: { displayName: string; url: string; setActive?: boolean }) =>
      backendPut<
        | {
            ok: true;
            engine: { id: string; displayName: string; providerId: string; modelId: string; url?: string };
            engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
            active: string;
          }
        | { error: string }
      >(`/api/v1/tts/engines/${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`, body)
  );
  // Delete an engine — backend may roll defaults.tts.primary to the next
  // remaining engine; returned `engines` reflects post-delete state.
  h('tts:delete-engine', (providerId: string, modelId: string) =>
    backendDelete<{
      ok: true;
      active: string;
      engines: { id: string; displayName: string; providerId: string; modelId: string; url?: string }[];
    }>(`/api/v1/tts/engines/${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`)
  );

  // Providers — effective list + catalog browse + CRUD over ~/.lucky/providers.json.
  // List returns the merged view (config.json seed + local).
  h('providers:list', async () => {
    const r = await backendGet<{
      providers: {
        id: string;
        displayName: string;
        baseUrl: string;
        api: string;
        apiKey: string;
        icon?: string;
        source: 'seed' | 'local' | 'default';
        models: {
          id: string;
          name: string;
          input: ('text' | 'tts')[];
          contextWindow?: number;
          maxTokens?: number;
          url?: string;
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
        }[];
      }[];
      defaultModel?: string;
    }>('/api/v1/providers');
    // Pass the envelope through (providers + the live default) so the panel
    // can badge the card that currently holds defaults.model.primary without
    // a second round-trip.
    return { providers: r?.providers ?? [], defaultModel: r?.defaultModel ?? '' };
  });
  h('providers:catalog', (q: string, sourceId: string, opts: { limit?: number; offset?: number } = {}) => {
    const params = new URLSearchParams({ q });
    if (sourceId) params.set('source', sourceId);
    if (typeof opts.limit === 'number') params.set('limit', String(opts.limit));
    if (typeof opts.offset === 'number') params.set('offset', String(opts.offset));
    return backendGet<{
      results: {
        providerId: string;
        providerName: string;
        baseUrl: string;
        api: string;
        model: {
          id: string;
          name: string;
          input: string[];
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
          contextWindow?: number;
          maxTokens?: number;
          toolCall: boolean;
        };
      }[];
      total?: number;
      error?: string;
    }>(`/api/v1/providers/catalog?${params.toString()}`);
  });
  h('providers:search', async (q: string) => {
    const r = await backendGet<{ results: RegistryHit[]; error?: string }>(
      `/api/v1/providers/search?q=${encodeURIComponent(q)}`
    );
    return r?.results ?? [];
  });
  h('providers:presets', async () => {
    const r = await backendGet<{
      presets: {
        id: string;
        name: string;
        baseUrl: string;
        api: string;
        icon?: string;
        iconColor?: string;
        category?: string;
        websiteUrl?: string;
        models: string[];
      }[];
    }>('/api/v1/providers/presets');
    return r?.presets ?? [];
  });
  h('providers:sources', async () => {
    const r = await backendGet<{ sources: RegistrySource[] }>('/api/v1/providers/sources');
    return r?.sources ?? [];
  });
  // Deep preview of one catalog provider (+ optional pinned model) — the
  // hub detail view's data. `source` picks the catalog source (defaults to
  // models.dev on the backend).
  h('providers:catalog-detail', (providerId: string, modelId?: string, sourceId?: string) =>
    backendPreview<ProviderPreview>(
      `/api/v1/providers/catalog/detail?${qs({ provider: providerId, model: modelId, source: sourceId })}`
    )
  );
  h(
    'providers:add',
    (
      name: string,
      body: {
        baseUrl: string;
        apiKey: string;
        api: string;
        displayName?: string;
        icon?: string;
        meta?: ProviderMeta;
        models: {
          id: string;
          name: string;
          input: ('text' | 'tts')[];
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
          contextWindow?: number;
          maxTokens?: number;
          url?: string;
        }[];
      }
    ) =>
      backendPost<{ ok: true; provider: unknown } | { error: string }>(
        `/api/v1/providers?name=${encodeURIComponent(name)}`,
        body
      )
  );
  h(
    'providers:update',
    (
      name: string,
      body: {
        baseUrl: string;
        apiKey: string;
        api: string;
        displayName?: string;
        icon?: string;
        meta?: ProviderMeta;
        models: {
          id: string;
          name: string;
          input: ('text' | 'tts')[];
          cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
          contextWindow?: number;
          maxTokens?: number;
          url?: string;
        }[];
      }
    ) =>
      backendPut<{ ok: true; provider: unknown } | { error: string }>(
        `/api/v1/providers/${encodeURIComponent(name)}`,
        body
      )
  );
  h('providers:remove', (name: string) =>
    backendDelete<{ ok: boolean }>(`/api/v1/providers/${encodeURIComponent(name)}`)
  );
  h('providers:set-default', (name: string, body: { modelId: string }) =>
    backendPost<{ ok: boolean; primary: string } | { error: string }>(
      `/api/v1/providers/${encodeURIComponent(name)}/default`,
      body
    )
  );
  // Per-provider usage query + configuration. The envelope is returned whole so
  // the row shows the backend's own message: a query the provider answered is a
  // 200 even when `success` is false, and only transport failures are non-2xx.
  h('providers:query-usage', async (name: string) => {
    const env = await backendGetOk<UsageResult>(`/api/v1/providers/${encodeURIComponent(name)}/usage`);
    return env.ok ? { result: env.data } : { error: env.error ?? `HTTP ${env.status}` };
  });
  h('providers:save-usage', (name: string, body: UsageScript) =>
    backendPut<{ ok: boolean } | { error: string }>(`/api/v1/providers/${encodeURIComponent(name)}/usage`, body)
  );
  h('providers:test-usage', (name: string, body: UsageScript) =>
    backendPost<UsageResult | { error: string }>(`/api/v1/providers/${encodeURIComponent(name)}/usage/test`, body)
  );

  h('tools:list', async () => {
    // Return the full envelope, not just `tools`: the `enabled` map is the
    // source of truth for renderer-side (live2d) tool toggle state, which
    // isn't in the backend `tools` array. The Tools tab merges backend tools
    // with the static live2d set, reading each tool's state from here.
    const r = await backendGet<{
      tools: { name: string; description: string; enabled: boolean; source: string }[];
      enabled: Record<string, boolean>;
    }>('/api/v1/tools');
    return { tools: r?.tools ?? [], enabled: r?.enabled ?? {} };
  });
  h('tools:toggle', (body: { name: string; enabled: boolean }) =>
    backendPost<{ ok: boolean }>('/api/v1/tools/toggle', body)
  );

  h('skills:list', async () => {
    const r = await backendGet<{
      skills: {
        name: string;
        description: string;
        source: string;
        installedAt: number;
        enabled: boolean;
        invocation?: { modelInvocable: boolean; userInvocable: boolean };
      }[];
    }>('/api/v1/skills');
    return r?.skills ?? [];
  });
  h('skills:search', (q: string) =>
    backendGet<{
      results: { id: string; skillId: string; name: string; source: string; installs: number }[];
      error?: string;
    }>(`/api/v1/skills/search?q=${encodeURIComponent(q)}`)
  );
  h('skills:install', (body: { source: string }) =>
    backendPost<{ results: unknown[] }>('/api/v1/skills/install', body)
  );
  h('skills:uninstall', (name: string) => backendDelete<{ ok: boolean }>(`/api/v1/skills/${name}`));
  // Toggle a skill's enabled state. Persisted to ~/.lucky/skills.json by
  // the backend; the route emits skill:enabled-changed so other open
  // settings windows refresh. Idempotent.
  h('skills:toggle', (body: { name: string; enabled: boolean }) =>
    backendPost<{ ok: boolean }>(`/api/v1/skills/${encodeURIComponent(body.name)}/toggle`, { enabled: body.enabled })
  );
  // SkillDetailModal reads the full InstalledSkill (body, parsed
  // frontmatter, install path, timestamp) here. Returns 404 on unknown names.
  h('skills:read', (name: string) =>
    backendGet<{
      skill: {
        name: string;
        description: string;
        source: string;
        installedAt: number;
        body: string;
        path: string;
        properties: Record<string, unknown>;
      };
    }>(`/api/v1/skills/${encodeURIComponent(name)}`)
  );
  // Effective skill install sources (enabled built-ins + custom). Powers the
  // search-results badge row + the manage-sources modal's skill section.
  h('skills:sources', async () => {
    const r = await backendGet<{ sources: RegistrySource[] }>('/api/v1/skills/sources');
    return r?.sources ?? [];
  });
  // Pre-install preview — the hub skill's files + parsed SKILL.md, no disk
  // writes. Passes the hit's registryId so the right source adapter resolves.
  h('skills:preview', (id: string, registryId?: string) =>
    backendPreview<SkillPreview>(`/api/v1/skills/preview?${qs({ id, registryId })}`)
  );

  h('mcp:list', async () => {
    const r = await backendGet<{
      servers: {
        id: string;
        name: string;
        command: string;
        args: string[];
        env?: Record<string, string>;
        status: string;
        toolCount: number;
        lastError?: string;
        needsAuth?: boolean;
        enabled: boolean;
      }[];
    }>('/api/v1/mcp');
    return r?.servers ?? [];
  });
  // Toggle a MCP server's enabled state. Disabled = the backend disconnects
  // the stdio process and drops its tools from the live pool. The route
  // emits mcp:enabled-changed so other open settings windows refresh.
  // Config-sourced servers (config.json mcpServers) are 403.
  h('mcp:toggle', (body: { id: string; enabled: boolean }) =>
    backendPost<{ ok: boolean }>(`/api/v1/mcp/${encodeURIComponent(body.id)}/toggle`, { enabled: body.enabled })
  );
  // Force the backend to re-probe every MCP server and refresh the
  // in-memory status cache. Slow path; only call when the user explicitly
  // asks (the panel auto-triggers this once on first mount and after add/remove).
  h('mcp:refresh', async () => {
    const r = await backendGet<{
      servers: {
        id: string;
        name: string;
        command: string;
        args: string[];
        env?: Record<string, string>;
        status: string;
        toolCount: number;
        lastError?: string;
        needsAuth?: boolean;
        enabled: boolean;
      }[];
    }>('/api/v1/mcp/refresh');
    return r?.servers ?? [];
  });

  // Usage — aggregate time-series + heatmap for the 用量 panel. Optional
  // `session` scopes the aggregation to one session's checkpoint data;
  // per-day / 7×24 buckets are computed on the backend so the renderer only draws.
  h('usage:aggregate', (body?: { days?: number; session?: string }) => {
    const params = new URLSearchParams();
    if (body?.days) params.set('days', String(body.days));
    if (body?.session) params.set('session', body.session);
    const qs = params.toString();
    return backendGet<unknown>(`/api/v1/usage/aggregate${qs ? `?${qs}` : ''}`);
  });
  h(
    'usage:requestLogs',
    (body?: {
      page?: number;
      pageSize?: number;
      startDate?: number;
      endDate?: number;
      statusCode?: number;
      session?: string;
    }) => {
      const params = new URLSearchParams();
      if (body?.page != null) params.set('page', String(body.page));
      if (body?.pageSize != null) params.set('pageSize', String(body.pageSize));
      if (body?.startDate != null) params.set('startDate', String(body.startDate));
      if (body?.endDate != null) params.set('endDate', String(body.endDate));
      if (body?.statusCode != null) params.set('statusCode', String(body.statusCode));
      if (body?.session != null) params.set('session', body.session);
      const qs = params.toString();
      return backendGet<unknown>(`/api/v1/usage/request-logs${qs ? `?${qs}` : ''}`);
    }
  );
  h('usage:providerStats', (body?: { startDate?: number; endDate?: number; session?: string }) => {
    const params = new URLSearchParams();
    if (body?.startDate != null) params.set('startDate', String(body.startDate));
    if (body?.endDate != null) params.set('endDate', String(body.endDate));
    if (body?.session != null) params.set('session', body.session);
    const qs = params.toString();
    return backendGet<unknown>(`/api/v1/usage/provider-stats${qs ? `?${qs}` : ''}`);
  });
  h('usage:modelStats', (body?: { startDate?: number; endDate?: number; session?: string }) => {
    const params = new URLSearchParams();
    if (body?.startDate != null) params.set('startDate', String(body.startDate));
    if (body?.endDate != null) params.set('endDate', String(body.endDate));
    if (body?.session != null) params.set('session', body.session);
    const qs = params.toString();
    return backendGet<unknown>(`/api/v1/usage/model-stats${qs ? `?${qs}` : ''}`);
  });
  h('usage:trends', (body?: { startDate?: number; endDate?: number; session?: string }) => {
    const params = new URLSearchParams();
    if (body?.startDate != null) params.set('startDate', String(body.startDate));
    if (body?.endDate != null) params.set('endDate', String(body.endDate));
    if (body?.session != null) params.set('session', body.session);
    const qs = params.toString();
    return backendGet<unknown>(`/api/v1/usage/trends${qs ? `?${qs}` : ''}`);
  });
  h(
    'mcp:add',
    (
      body:
        | { name: string; command: string; args: string[]; env?: Record<string, string> }
        | { name: string; url: string; type?: 'http' | 'sse'; headers?: Record<string, string>; auth?: 'oauth' }
    ) =>
      backendPost<{ ok: boolean; id: string; status?: string; toolCount?: number; error?: string }>('/api/v1/mcp', body)
  );
  h(
    'mcp:update',
    (
      id: string,
      body:
        | { name: string; command: string; args: string[]; env?: Record<string, string> }
        | { name: string; url: string; type?: 'http' | 'sse'; headers?: Record<string, string>; auth?: 'oauth' }
    ) =>
      backendPut<{ ok: boolean; id: string; status?: string; toolCount?: number; error?: string }>(
        `/api/v1/mcp/${id}`,
        body
      )
  );
  h('mcp:remove', (id: string) => backendDelete<{ ok: boolean }>(`/api/v1/mcp/${id}`));
  h('mcp:test', async (id: string) => {
    const r = await backendPost<{ ok: boolean; error?: string; latencyMs?: number; needsAuth?: boolean }>(
      `/api/v1/mcp/${id}/test`,
      {}
    );
    // Fetch-layer failure (status 0) = this app can't reach its own backend —
    // a different story from the probe's verdict about the MCP endpoint.
    if (!r.ok) {
      return {
        ok: false,
        backendDown: r.status === 0,
        needsAuth: r.needsAuth,
        error: r.error ?? (r.status === 0 ? '后端不可达' : '连接失败'),
      };
    }
    return r.data;
  });
  // Start the backend's OAuth flow for a parked server. The flow waits on a
  // browser callback for minutes, so the backend answers 202 right away — the
  // panel re-reads the list until the server stops reporting needsAuth.
  h('mcp:auth', (id: string) =>
    backendPost<{ ok: boolean; status?: string }>(`/api/v1/mcp/${encodeURIComponent(id)}/auth`, {})
  );
  // Reachability probe for an unsaved remote endpoint (standalone
  // pre-flight; the add modal verifies inside the save handshake).
  // Reachability probe for an unsaved remote endpoint. Own fetch instead of
  // backendPost: the probe verdict (ok/error/needsAuth) IS the payload — the
  // BackendResult envelope would flatten it and drop the needsAuth class,
  // and the route answers 502 exactly when the verdict is interesting.
  h('mcp:test-url', async (body: { url: string; headers?: Record<string, string> }) => {
    try {
      const res = await fetch(`${settings.apiBaseUrl}/api/v1/mcp/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => null)) as {
        ok: boolean;
        latencyMs?: number;
        serverInfo?: { name?: string; version?: string };
        needsAuth?: boolean;
        error?: string;
      } | null;
      if (!data) return { ok: false, error: `HTTP ${res.status}` };
      return data;
    } catch (e) {
      const msg = (e as Error).message;
      log.error(`backend POST /api/v1/mcp/test failed: ${msg}`);
      return { ok: false, error: msg };
    }
  });
  // Registry search for MCP — aggregates the official MCP registry (plus any
  // custom mcp sources). Each hit carries a resolved `spec` so the frontend
  // installs it with one tap by calling mcp:add. The first search warms a
  // process-lifetime index on the backend; subsequent searches are instant.
  h('mcp:search', (q: string) =>
    backendGet<{ results: RegistryHit[]; error?: string }>(`/api/v1/mcp/search?q=${encodeURIComponent(q)}`)
  );
  // Effective MCP install sources, for the badge row + manage modal.
  h('mcp:sources', async () => {
    const r = await backendGet<{ sources: RegistrySource[] }>('/api/v1/mcp/sources');
    return r?.sources ?? [];
  });
  // Pre-install preview — registry entry detail (or built-in catalog row)
  // with the resolved spec, no writes. Install still goes through mcp:add.
  h('mcp:preview', (id: string, registryId?: string) =>
    backendPreview<McpPreview>(`/api/v1/mcp/preview?${qs({ id, registryId })}`)
  );

  // Unified source management — reads/writes user overrides in
  // ~/.lucky/registries.json. One surface lists + toggles built-ins and
  // adds/removes custom sources across both skill and mcp kinds; the per-kind
  // /sources endpoints above derive from the same file.
  h('registries:get', async () => {
    const r = await backendGet<{ sources: ManageableSource[] }>('/api/v1/registries');
    return r?.sources ?? [];
  });
  // Adapter-catalog-aware read — returns the raw envelope (sources + adapters)
  // so the caller can tell "backend down" from "no sources".
  h('registries:catalog', () =>
    backendGetOk<{ sources: ManageableSource[]; adapters: AdapterMeta[] }>('/api/v1/registries')
  );
  h('registries:set', async (sources: ManageableSource[]) => {
    const r = await backendPut<{ sources: ManageableSource[] }>('/api/v1/registries', { sources });
    return r?.ok ? (r.data?.sources ?? []) : [];
  });

  // ── Agents IPC ── proxies to backend /api/v1/agents. The renderer
  //    talks to main (single boundary), main talks to the backend.
  //    Lets the settings window CRUD agents and route @mentions without
  //    the renderer needing direct network access (CSP friendly).
  h('agents:list', async () => {
    const r = await backendGet<{
      agents: {
        name: string;
        description?: string;
        persona?: string;
        model?: string;
        parentName?: string;
        status?: string;
      }[];
    }>('/api/v1/agents');
    return r?.agents ?? [];
  });
  h(
    'agents:create',
    async (body: { name: string; description?: string; persona?: string; model?: string; parentName?: string }) =>
      backendPost<{ ok: true; name: string }>('/api/v1/agents', body)
  );
  h('agents:delete', async (name: string) =>
    backendDelete<{ ok: boolean }>(`/api/v1/agents/${encodeURIComponent(name)}`)
  );
  h(
    'agents:sendMessage',
    async (name: string, body: { prompt: string; mode?: 'default' | 'plan' | 'accept-edits' | 'bypass-permissions' }) =>
      backendPost<{ ok: boolean; agent: string; text: string }>(
        `/api/v1/agents/${encodeURIComponent(name)}/messages`,
        body
      )
  );

  // Tool approval resume — the pet window pushes an interrupt modal with
  // Approve / Reject; on resolve we forward the verdict to the chat
  // resume endpoint so the LangGraph graph picks up where it left off.
  // Same wire shape the ask window already uses, kept here so the
  // renderer doesn't need its own fetch path.
  h('approval:resolve', async (body: { sessionId: string; approved: boolean; feedback?: string }) => {
    const sid = body?.sessionId || settings.sessionId;
    // Legacy IPC (no live renderer caller) — translate the old boolean verdict
    // into the CC-parity resume shape so a stale caller can't send a resume the
    // backend no longer understands (which would hang the agent).
    const resume: Record<string, unknown> = { behavior: body?.approved ? 'allow' : 'deny' };
    if (body?.feedback) resume.feedback = body.feedback;
    return backendPost<{ ok: boolean }>('/api/v1/chat', { sessionId: sid, resume, stream: false });
  });

  // ── Pet window lifecycle ── each agent can have its own pet window
  //    on the desktop. The "main" agent always has one (created on app
  //    startup). Other agents get one on demand via pet:open. Closing
  //    hides the window so the agent keeps existing — pet:close + the
  //    settings toggle is the explicit way to retire it.
  h('pet:open', async (_e, agentId: string) => {
    if (!agentId || typeof agentId !== 'string') return false;
    openPetWindow(agentId);
    return true;
  });
  h('pet:close', async (_e, agentId: string) => {
    if (!agentId || typeof agentId !== 'string') return false;
    closePetWindow(agentId);
    return true;
  });
  h('pet:list', async () => [...petWindows.keys()]);

  // Pin the SENDER's window above everything (true) or surface it back into
  // the taskbar / Alt+Tab order (false). Each window toggles its own frame —
  // pet / bubble / voice / settings all call this and each gets the right one.
  ipcMain.handle('window:setAlwaysOnTop', async (e, on: boolean) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return;
      setAlwaysOnTop(win, on);
    } catch (err) {
      log.error(`IPC window:setAlwaysOnTop -> throw: ${(err as Error).message}`);
    }
  });
  // Make the SENDER's window click-through. `forward=true` lets the focused
  // window underneath still receive the click (used when the caller sits
  // on top of interactive UI like the bubble overlay).
  ipcMain.handle('window:setIgnoreMouseEvents', async (e, ignore: boolean, forward?: boolean) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return;
      setIgnoreMouseEvents(win, ignore, forward);
    } catch (err) {
      log.error(`IPC window:setIgnoreMouseEvents -> throw: ${(err as Error).message}`);
    }
  });
  // Move the SENDER's window by a relative delta — so the pet and every
  // secondary window each move their own frame.
  ipcMain.handle('window:moveBy', async (e, dx: number, dy: number) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return;
      moveBy(win, dx, dy);
    } catch (err) {
      log.error(`IPC window:moveBy -> throw: ${(err as Error).message}`);
    }
  });
  ipcMain.handle('window:dragEnd', async (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (win) dragState.delete(win.id);
    } catch (err) {
      log.error(`IPC window:dragEnd -> throw: ${(err as Error).message}`);
    }
  });
  // Close the SENDER's window — app quit follows window-all-closed below for
  // the pet. Each secondary window closes its own frame.
  ipcMain.handle('window:close', async (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return;
      close(win);
    } catch (err) {
      log.error(`IPC window:close -> throw: ${(err as Error).message}`);
    }
  });
  // Resize the SENDER's window. Clamped via resizeToFit; ignored on NaN /
  // non-positive inputs. Renderer-driven so any window can self-size.
  ipcMain.handle('window:resizeToFit', async (e, width: number, height: number) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return;
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        resizeToFit(win, Math.round(width), Math.round(height));
      }
    } catch (err) {
      log.error(`IPC window:resizeToFit -> throw: ${(err as Error).message}`);
    }
  });
  // Frameless-window controls for the upstream-clone titlebar (min/max/restore).
  // Each acts on the SENDER's own window so the agents panel — and any other
  // frameless standard window — drives its own frame. The preload exposes these
  // as window.lucky.window.windowControls.{minimize,maximize,unmaximize,
  // isMaximized}; the maximize/restore transition is emitted back via
  // 'window:maximized-changed' (wired in window-registry) so the titlebar's
  // icon swaps in sync with the OS frame instead of needing a re-query.
  ipcMain.handle('window:isMaximized', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    return Boolean(win && !win.isDestroyed() && win.isMaximized());
  });
  ipcMain.handle('window:minimize', async (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return;
      win.minimize();
    } catch (err) {
      log.error(`IPC window:minimize -> throw: ${(err as Error).message}`);
    }
  });
  ipcMain.handle('window:maximize', async (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return;
      if (!win.isMaximized()) win.maximize();
    } catch (err) {
      log.error(`IPC window:maximize -> throw: ${(err as Error).message}`);
    }
  });
  ipcMain.handle('window:unmaximize', async (e) => {
    try {
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!win || win.isDestroyed()) return;
      if (win.isMaximized()) win.unmaximize();
    } catch (err) {
      log.error(`IPC window:unmaximize -> throw: ${(err as Error).message}`);
    }
  });

  // ── Cross-window chat mirror (pet → agents) ────────────────────
  // The pet window is the sole legitimate subscriber for its turn (it owns
  // the POST /api/v1/chat stream). It forwards each streamed event here so
  // the agents window can display the same turn live in whichever row matches
  // the pet's active session — without a second backend run (the SSE route is
  // strictly per-request, so two subscribers would double-charge the turn).
  // Fire-and-forget `send` (no ack); unicast to the agents
  // window only and drop silently when it isn't open — the agents window
  // reloads the full turn from history next time it opens the session.
  ipcMain.on('chat:forward-chunk', (e, payload: { sessionId: string; event: unknown }) => {
    if (!payload || typeof payload.sessionId !== 'string') return;
    // Bidirectional display mirror: whichever window owns a turn forwards its
    // frames; main relays to every OTHER window (agents window + pet windows)
    // so the same turn paints everywhere without a second backend run. The
    // sender is excluded so a window never receives its own frames back.
    const sender = e.sender;
    const agents = getWindow('agents');
    if (agents && !agents.isDestroyed() && agents.webContents !== sender) {
      agents.webContents.send('chat:mirror-chunk', payload);
    }
    const pets: BrowserWindow[] = [mainWindow, ...petWindows.values()].filter(
      (w): w is BrowserWindow => w !== null && !w.isDestroyed()
    );
    for (const pet of pets) {
      if (pet.webContents === sender) continue;
      pet.webContents.send('chat:mirror-chunk', payload);
    }
  });

  // ── Bubble overlay bridge ───────────────────────────────────────
  // The pet window is the source of truth for chat — it pushes the
  // render-ready bubble list + head anchor, main forwards to the overlay.
  // Anchor arrives in PET client coords; main translates into overlay coords
  // (see sendBubbleAnchor) so the overlay needs no screen knowledge.
  h('bubble:push-messages', (bubbles: unknown) => {
    lastBubbles = bubbles;
    // Create overlay immediately on first push (even if empty) so it's ready
    // to receive bubbles when AI responses arrive.
    createBubbleOverlay();

    // Show only while there are bubbles to paint.
    if (Array.isArray(bubbles) && bubbles.length > 0) {
      bubbleVis.show();
    }
    if (bubbleOverlayWin && !bubbleOverlayWin.isDestroyed()) {
      bubbleOverlayWin.webContents.send('bubble:messages', bubbles);
    }
    return true;
  });
  h('bubble:push-anchor', (client: unknown) => {
    const c = client as { x?: number; y?: number };
    if (c && typeof c.x === 'number' && typeof c.y === 'number') {
      lastHeadClient = { x: c.x, y: c.y };
      sendBubbleAnchor();
    }
    return true;
  });
  h('bubble:notify-ai-end', () => {
    // Fan out to the bubble overlay so every bubble — newest included —
    // starts its destroy countdown now.
    if (bubbleOverlayWin && !bubbleOverlayWin.isDestroyed()) {
      bubbleOverlayWin.webContents.send('bubble:ai-end');
    }
    return true;
  });
  h('bubble:empty', () => {
    // Overlay → main: its stack is empty (every bubble was destroyed), so
    // there is nothing left to paint — drop the window.
    bubbleVis.hide();
    return true;
  });
  h('bubble:ready', () => {
    // Overlay → main: it has mounted and registered its listeners. Replay any
    // content that streamed in during the lazy load + the head anchor now, so
    // the delivery lands on a listening renderer. did-finish-load fired too
    // early (before the effect that registers the listeners), which is why a
    // first-reply bubble used to vanish or park at screen-center.
    if (!bubbleOverlayWin || bubbleOverlayWin.isDestroyed()) return true;
    if (lastBubbles !== null) bubbleOverlayWin.webContents.send('bubble:messages', lastBubbles);
    sendBubbleAnchor();
    return true;
  });
  // ── Voice dictation (offline Whisper via sherpa-onnx) ──────────────
  // The pet window owns the mic + AudioWorklet and streams 16 kHz mono PCM
  // here; the Whisper engine (./voice/stt.ts) accumulates it and decodes on
  // stop, emitting voice:transcript / voice:listening / voice:status back to
  // THIS sender. start/stop round-trip (invoke); audio is fire-and-forget.
  ipcMain.handle('voice:start', (e, opts) => startVoice(e.sender, (opts ?? {}) as { modelId?: string }));
  ipcMain.on('voice:audio', (e, buf) => {
    void feedVoice(e.sender, Buffer.from(buf as ArrayBuffer));
  });
  ipcMain.handle('voice:stop', (e) => stopVoice(e.sender));
  // Settings-panel IPCs: list / pre-download / remove the cached model so
  // users can pre-load it instead of waiting on the first hotkey press.
  ipcMain.handle('voice:models:list', () => listVoiceModels());
  ipcMain.handle('voice:models:download', (e, modelId: string) => downloadVoiceModel(e.sender, modelId));
  ipcMain.handle('voice:models:remove', (_e, modelId: string) => removeVoiceModel(modelId));
  ipcMain.handle('voice:models:pause', (_e, modelId: string) => pauseVoiceDownload(modelId));
  ipcMain.handle('voice:models:resume', (e, modelId: string) => {
    // Always start a fresh download — the partial on disk will be picked up
    // via Range. The state map only tracks an in-flight entry; once
    // paused/cancelled it's deleted and resume simply restarts ensureModel.
    void downloadVoiceModel(e.sender, modelId).catch(() => {
      /* surfaced via toast */
    });
    return true;
  });
  ipcMain.handle('voice:models:cancel', async (_e, modelId: string) => {
    // cancelVoiceDownload awaits the download loop's ws.close() so the file
    // handle is released before we delete the partial.
    await cancelVoiceDownload(modelId);
    await removeVoiceModel(modelId).catch(() => {});
    return true;
  });

  // Flyouts / ask / approval windows don't own the StageController
  // (it lives in the pet window). Let them ask main to broadcast a
  // playMotion / setExpression to every renderer; the pet window's
  // activeStage consumer picks it up and fires the action.
  // Global hotkey registration (VTube Studio parity) — the renderer
  // pushes the active global-scope bindings on every settings change;
  // main unregisters the previous set then registers the new one via
  // Electron's `globalShortcut`. Each fire routes through the pet
  // window so the model reacts identically to window-scoped binds.
  let registeredHotkeys = new Map<string, boolean>();
  ipcMain.handle('live2d:hotkeys:register', (_e, raw: unknown) => {
    for (const k of registeredHotkeys.keys()) {
      try {
        globalShortcut.unregister(k);
      } catch {
        /* ignore */
      }
    }
    registeredHotkeys = new Map();
    if (!Array.isArray(raw)) return;
    const petWin = (): BrowserWindow | null => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed() && (w.title === 'Lucky Live2D' || w.title.startsWith('Lucky · @'))) return w;
      }
      return null;
    };
    for (const b of raw) {
      const key = (b as { key?: unknown })?.key;
      if (typeof key !== 'string' || !key) continue;
      try {
        const ok = globalShortcut.register(key, () => {
          const win = petWin();
          if (!win || win.isDestroyed()) return;
          win.webContents.send('live2d:dispatch', b);
        });
        if (ok) registeredHotkeys.set(key, true);
      } catch {
        /* invalid accelerator — skip */
      }
    }
  });
  ipcMain.handle('live2d:dispatch', (_e, payload: unknown) => {
    const p = payload as {
      kind?: string;
      name?: string;
      index?: number;
      file?: string;
      mode?: 'replace' | 'stack';
    } | null;
    if (!p || typeof p.kind !== 'string') return false;
    const safe = (typeof p.name === 'string' ? p.name : '').slice(0, 128);
    const safePayload: { kind: string; name: string; index?: number; file?: string; mode?: 'replace' | 'stack' } = {
      kind: p.kind,
      name: safe,
    };
    if (p.kind !== 'motion' && !safe) return false;
    if (Number.isInteger(p.index) && (p.index as number) >= 0) safePayload.index = p.index;
    if (typeof p.file === 'string' && p.file.length > 0) safePayload.file = p.file.slice(0, 256);
    if (p.mode === 'stack' || p.mode === 'replace') safePayload.mode = p.mode;
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send('live2d:dispatch', safePayload);
    }
    return true;
  });
  // Push live model vocabulary to every window. The pet renderer calls
  // this whenever the loaded model changes; any open flyout listens on
  // `live2d:model-info` and re-renders. This avoids the race where the
  // action panel snapshots an empty list because the model hadn't
  // finished loading when the flyout was opened.
  ipcMain.on('live2d:publish-model', (e, payload: unknown) => {
    const p = payload as { motions?: unknown; expressions?: unknown; parts?: unknown } | null;
    if (!p) return;
    const motions = Array.isArray(p.motions)
      ? (p.motions as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 256)
      : [];
    const expressions = Array.isArray(p.expressions)
      ? (p.expressions as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 512)
      : [];
    const parts = Array.isArray(p.parts) ? p.parts : [];
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && w.webContents.id !== e.sender.id) {
        w.webContents.send('live2d:model-info', { motions, expressions, parts });
      }
    }
  });
  // Flyout requests fresh data — every window that publishes model
  // info must answer. Pet window is the only owner; ask it via a
  // targeted request so a freshly-opened flyout doesn't have to wait
  // for the next persona switch to get its first paint.
  ipcMain.on('live2d:request-model-info', (e) => {
    const sender = e.sender;
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && w.webContents.id !== sender.id) {
        // Pet renderer hears the request and re-publishes.
        w.webContents.send('live2d:request-model-info');
      }
    }
  });
}

if (process.env.ELECTRON_RENDERER_URL) {
  process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';
}

app
  .whenReady()
  .then(async () => {
    log.info('[boot] whenReady entered');

    // ── Content-Security-Policy ─────────────────────────────────────
    // Applied to every response on the default session (all windows share
    // it unless they call session.fromPartition). Must run before any
    // window is created so the first load already carries the header.
    const isDev = Boolean(process.env.ELECTRON_RENDERER_URL);
    const csp = [
      "default-src 'self'",
      isDev
        ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" // Vite HMR needs eval
        : "script-src 'self'",
      "style-src 'self' 'unsafe-inline'", // React inline styles + PIXI
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "media-src 'self' data: blob:",
      "connect-src 'self' data: blob: ws: http://localhost:* " + (settings.apiBaseUrl ?? ''),
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-src 'self'",
    ].join('; ');

    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [csp],
        },
      });
    });

    // The backend comes up before any window does: an install shape that owns
    // its backend must not paint a UI against nothing. A backend already
    // serving this address (a user-run `lucky serve`, or `pnpm dev`'s server)
    // is adopted rather than duplicated.
    await startBundledBackend(settings.apiBaseUrl);
    await waitForBackend(settings.apiBaseUrl);
    // Hide the OS-drawn application menu — Electron's default on Windows puts
    // it inside the title bar, which clashes with our custom chrome. Right-
    // click context menus still work via the renderer's React onContextMenu.
    Menu.setApplicationMenu(null);
    // registerLive2DProtocol must run after app is ready (protocol.handle
    // reads defaultSession which requires ready state).
    registerLive2DProtocol();
    log.info('[boot] live2d protocol registered');
    // Register every named OS window. Adding a new window = one entry in
    // WINDOW_PRESETS + one registerWindow call here. Factories pass through
    // to buildStandardWindow (chrome, preload, loadURL, alwaysOnTop layering).
    registerWindow('console', (preset, opts) => buildStandardWindow('console', preset, opts));

    // Agents window loads the dsh host web UI with Lucky branding.
    // Starts with a placeholder page while polling for dsh readiness.
    registerWindow('agents', (preset, opts) => {
      const win = buildStandardWindow('agents', preset, opts);
      // Determine placeholder URL (dev or production)
      const devUrl = process.env.ELECTRON_RENDERER_URL;
      const placeholderUrl = devUrl
        ? `${devUrl}?window=agents`
        : `file://${join(live2dDir, 'index.html')}?window=agents`;
      // Kick off dsh readiness polling + load
      void setupAgentsWindow(win, settings.apiBaseUrl, placeholderUrl);
      return win;
    });

    createWindow();
    registerIpc();
    registerFlyoutIpc(() => mainWindow);
    registerAskIpc(() => mainWindow);
    registerApprovalIpc();
    log.info(`lucky-live2d started, sessionId=${settings.sessionId}, apiBaseUrl=${settings.apiBaseUrl}`);
    // Warm up the heavy settings + agents windows in the background: each is
    // its own renderer process, so a first open would otherwise pay the full
    // chunk-load + React mount cost. Pre-creating them hidden means the first
    // open is just a show(). Staggered + delayed so the pet window boots first
    // and the two renderers don't compete for CPU/disk at the same instant.
    setTimeout(() => warmupWindow('console'), 2000);
    setTimeout(() => warmupWindow('agents'), 2800);
  })
  .catch(() => {
    log.error('app init failed');
  });

app.on('before-quit', () => {
  // Let hideOnClose windows die instead of re-hiding — without this a hidden
  // console/agents window would keep the process alive and the app would hang.
  markAppQuitting();
  stopBundledBackend();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Links render as target="_blank", which Electron's default turns into a
// popup BrowserWindow. Route every webContents' window.open (including the
// agents shell's dsh iframe) to the OS browser instead; anything not http(s)
// is dropped rather than handed to the shell.
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
});

// Any helper process dying (GPU, utility, renderer without a window hook)
// — paired with render-process-gone for the invisible-window forensics.
app.on('child-process-gone', (_e, details) => {
  log.warn(`[boot] child-process-gone (${details.type}): ${details.reason} exitCode=${details.exitCode}`);
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
