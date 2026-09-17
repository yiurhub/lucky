/**
 * Agents window integration with deepseek-harness host.
 *
 * The agents window polls the backend for dsh readiness, then loads the dsh web UI
 * (branding ships with the dsh web bundle).
 *
 * Theme token bridge: samples alias tokens from the dsh page's computed style
 * and broadcasts them to all renderer windows.  This is what makes community
 * theme plugins (which override --dsw-alias-* tokens on the dsh page's body)
 * propagate to every Lucky window — console, pet, ask, approval, etc.
 *
 * Why a bridge and not just import:
 *   - dsh community themes run inside the dsh web page (Cordis plugins that
 *     call ctx.theme.register() or ctx.theme.overrideTokens()).
 *   - Those plugins write inline style vars to the dsh page's <body>.
 *   - Lucky windows are separate BrowserWindows with their own documents.
 *   - The bridge reads computed token values from the agents window and
 *     re-applies them as inline vars on each Lucky window's body.
 *
 * Only BUILTIN_INSPECT_TOKENS plus a curated set of semantic alias tokens
 * are bridged — these are the tokens a community theme is expected to
 * override.  Static palette tokens are never bridged (themes operate at the
 * alias layer per dsh's documented extension model).
 */
import { BrowserWindow, session, webContents } from 'electron';
import { DSH_HOST_STATE_CHANNEL, type DshHostState } from '@shared/dsh-host.js';
// Consolidated dsh token sheet, extracted at build time from the theme
// package's client bundle by scripts/extract-dsh-tokens.mjs (same generator
// the renderer's dsh-theme.css imports) and inlined here via `?raw`.
import dshTokenSheet from '../../renderer/generated/dsh-tokens.css?raw';
import log from './log.js';

/** How often the main process re-reads the backend's dsh host state. */
const POLL_INTERVAL_MS = 2000;

/** The backend's view of the embedded host (`GET /api/v1/dsh/info`). */
interface DshInfo {
  ready?: boolean;
  port?: number | null;
  authUrl?: string | null;
  generation?: number;
}

/**
 * Watch the backend's dsh host for this window's whole life and push the URL
 * its frame should load.
 *
 * The main process owns this the way dsh's own desktop shell owns its window
 * navigation: the app URL is loaded once the backend reports ready, and the
 * page itself never reloads (dsh's client only reconnects its event stream).
 * A dsh restart is a new boot generation with its own token on the same port,
 * so following it is the shell's job — not a timer the page keeps.
 */
function watchDshHost(win: BrowserWindow, apiBaseUrl: string): { port: () => number | null } {
  let current: DshHostState | null = null;
  let port: number | null = null;
  const tick = async (): Promise<void> => {
    let state: DshHostState | null = null;
    let listening: number | null = null;
    try {
      const res = await fetch(`${apiBaseUrl}/api/v1/dsh/info`);
      const info = res.ok ? ((await res.json()) as DshInfo) : null;
      const p = info?.port ?? null;
      if (info?.ready && typeof p === 'number' && p > 0) {
        listening = p;
        state = { generation: info.generation ?? 0, url: info.authUrl || `http://127.0.0.1:${p}` };
      }
    } catch {
      /* backend not answering — the host went with it */
    }
    if (win.isDestroyed()) return;
    port = listening;
    if (state === null) {
      if (current !== null) log.info('[agents-dsh] dsh host not ready');
    } else if (current?.generation !== state.generation) {
      log.info(`[agents-dsh] dsh host ready at port ${listening}, generation ${state.generation}`);
    }
    current = state;
    // Published every tick, not only on change: this watch's first read can
    // land before the shell subscribes, and a repeated state is a no-op there.
    win.webContents.send(DSH_HOST_STATE_CHANNEL, state);
  };
  const timer = setInterval(() => void tick(), POLL_INTERVAL_MS);
  win.on('closed', () => clearInterval(timer));
  void tick();
  return { port: () => port };
}

/**
 * Configure an agents BrowserWindow for dsh integration.
 *
 * The window is frameless and renders the renderer-side shell
 * (agents-shell.tsx: shared standard titlebar + the dsh web UI in an iframe),
 * so this side owns the host watch that tells the shell which URL to load,
 * injects the theme sheets the dsh frontend only consumes, and runs the theme
 * token bridge. The bridge samples alias tokens from whichever frame hosts the
 * dsh page (the shell's iframe) and broadcasts them to all Lucky renderer
 * windows so community themes propagate.
 */
export async function setupAgentsWindow(
  win: BrowserWindow,
  apiBaseUrl: string,
  _placeholderUrl: string
): Promise<void> {
  // Prevent title changes from dsh (it sets document.title to session title)
  win.on('page-title-updated', (e) => {
    e.preventDefault();
    win.setTitle('Lucky Agents');
  });
  win.setTitle('Lucky Agents');

  // dsh web's browser-session cookie carries no SameSite attribute (defaults
  // to Lax), so it never rides the shell iframe's post-token-exchange
  // navigation — the frame would land back on 401 forever. Rewrite the
  // dsh-auth cookie to None+Secure on the wire (127.0.0.1 is a trustworthy
  // origin, Secure cookies are accepted there); third-party-cookie blocking
  // stays off by default in Electron, so the embedded frame keeps its
  // session. Session-scoped, idempotent (re-registering replaces the filter).
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['http://127.0.0.1/*'] }, (details, cb) => {
    const headers = details.responseHeaders ?? {};
    const key = Object.keys(headers).find((k) => k.toLowerCase() === 'set-cookie');
    const cookies = key ? (headers[key] as string[]) : undefined;
    if (cookies?.some((c) => c.startsWith('dsh-auth-'))) {
      headers[key as string] = cookies.map((c) => (c.startsWith('dsh-auth-') ? `${c}; SameSite=None; Secure` : c));
    }
    cb({ responseHeaders: headers });
  });

  // The shell loads whatever URL this watch publishes — it holds no readiness
  // state of its own, so a rebooted host is followed without a retry there.
  const host = watchDshHost(win, apiBaseUrl);
  await injectDshThemeSheets(win, host.port);
  startTokenBridge(win);
}

// ── dsh token sheets injection ─────────────────────────────────────
//
// The dsh web frontend only USES the --dsw-alias-*/--dsw-static-* token
// sheets; it never ships them — the official desktop shell injects them into
// its web surface. Embedded here, nothing else provides them, so every var()
// falls back to the UA default and the UI renders unstyled. Since 0.1.2 the
// theme package ships the consolidated sheet only as a runtime-injected JS
// string, so the build extracts it into renderer/generated/dsh-tokens.css
// (scripts/extract-dsh-tokens.mjs — same generator the renderer imports) and
// it is inlined via `?raw`; dev and packaged share one source. Pushed into
// the dsh iframe as an idempotent style tag whenever a frame finishes loading.

async function injectDshThemeSheets(win: BrowserWindow, hostPort: () => number | null): Promise<void> {
  const css = dshTokenSheet;
  const js = `(() => {
    const existing = document.getElementById('lucky-dsh-theme-sheets');
    if (existing) return;
    const tag = document.createElement('style');
    tag.id = 'lucky-dsh-theme-sheets';
    tag.textContent = ${JSON.stringify(css)};
    document.head.appendChild(tag);
  })()`;
  // The port is read per frame load, not once: a dsh reboot remounts the
  // frame, and a window opened while the host was down still gets its sheets.
  const inject = async (): Promise<void> => {
    const port = hostPort();
    if (port === null) return;
    for (const frame of collectFrames(win.webContents.mainFrame)) {
      if (!frame.url.includes(`:${port}`)) continue;
      try {
        await frame.executeJavaScript(js, false);
      } catch {
        // Frame not ready yet — the did-frame-finish-load hook retries.
      }
    }
  };
  win.webContents.on('did-frame-finish-load', () => {
    void inject();
  });
  await inject();
}

// ── Theme token bridge ─────────────────────────────────────────────
//
// Tokens to sample from the dsh page.  This is the BUILTIN_INSPECT_TOKENS
// set (from @deepseek-ai/dsh-client-ui-theme) plus a curated set of
// semantic alias tokens that community themes commonly override.
// Only alias-layer tokens are bridged — never static palette values.
const BRIDGE_TOKENS = [
  // Surface
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-layer-3',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-bg-skeleton',
  // Borders
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-border-l3',
  '--dsw-alias-border-l4',
  // Brand
  '--dsw-alias-brand-primary',
  '--dsw-alias-brand-text',
  // Text
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-tertiary',
  '--dsw-alias-label-caption',
  '--dsw-alias-label-dimmed',
  // Buttons
  '--dsw-alias-button-primary-fill',
  '--dsw-alias-button-primary-hover',
  '--dsw-alias-button-ghost-active-fill',
  '--dsw-alias-button-ghost-active-border',
  // Interactive
  '--dsw-alias-interactive-bg-hover',
  '--dsw-alias-interactive-bg-active',
  '--dsw-alias-interactive-bg-hover-accent',
  '--dsw-alias-interactive-bg-hover-danger',
  // Status / semantic
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-success-secondary',
  '--dsw-alias-state-success-tertiary',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-error-secondary',
  '--dsw-alias-state-warn-primary',
  '--dsw-alias-state-warn-secondary',
  '--dsw-alias-state-warn-tertiary',
  '--dsw-alias-state-warn-label',
  '--dsw-alias-state-business-primary',
  '--dsw-alias-state-business-tertiary',
  // Specific surfaces
  '--dsw-specific-sidebar-fill',
  '--dsw-specific-sidebar-nav-item-active',
  '--dsw-specific-sidebar-nav-item-hover',
  '--dsw-specific-sidebar-nav-item-active-accent',
  '--dsw-specific-bubble',
  '--dsw-specific-bubble-highlight',
  '--dsw-specific-menu',
  '--dsw-specific-tip',
  '--dsw-specific-selector',
  // Toast / tooltip
  '--dsw-alias-toast-bg',
  '--dsw-alias-tooltip-bg',
  // Scrollbar
  '--dsw-alias-scrollbar-bg-l1',
  '--dsw-alias-scrollbar-bg-l2',
  '--dsw-alias-scrollbar-hover-l1',
  '--dsw-alias-scrollbar-hover-l2',
  // Markdown
  '--dsw-alias-markdown-code-block',
  '--dsw-alias-markdown-inline-code',
  '--dsw-alias-markdown-tag',
  '--dsw-alias-markdown-placeholder',
  // Shadows
  '--dsw-shadow-lv1',
  '--dsw-shadow-lv2',
  '--dsw-shadow-lv3',
];

const TOKEN_POLL_INTERVAL_MS = 2000;
let bridgeTimer: ReturnType<typeof setInterval> | null = null;
let lastTokenHash = '';

/**
 * Start the theme token bridge for the given agents window.
 * Periodically samples computed token values from the dsh page's body
 * and broadcasts any changes to all renderer windows via IPC.
 */
function startTokenBridge(agentsWin: BrowserWindow): void {
  const sampleAndBroadcast = async (): Promise<void> => {
    if (agentsWin.isDestroyed()) {
      stopTokenBridge();
      return;
    }

    try {
      const tokens = await sampleTokens(agentsWin);
      if (!tokens) return;

      const hash = hashTokens(tokens);
      if (hash === lastTokenHash) return; // nothing changed
      lastTokenHash = hash;

      broadcastTokens(tokens);
      log.debug(`[dsh-theme-bridge] broadcast ${Object.keys(tokens).length} token overrides`);
    } catch (e) {
      log.debug(`[dsh-theme-bridge] sample failed: ${(e as Error).message}`);
    }
  };

  // Initial sample after a short delay (let the dsh page settle)
  setTimeout(() => {
    void sampleAndBroadcast();
  }, 3000);

  bridgeTimer = setInterval(() => {
    void sampleAndBroadcast();
  }, TOKEN_POLL_INTERVAL_MS);

  agentsWin.on('closed', () => {
    stopTokenBridge();
  });
}

function stopTokenBridge(): void {
  if (bridgeTimer) {
    clearInterval(bridgeTimer);
    bridgeTimer = null;
  }
}

/**
 * Sample computed token values from the agents window's document.body.
 * Returns a record of token name → resolved CSS value, or null if the
 * page isn't ready (e.g. still on placeholder).
 */
async function sampleTokens(agentsWin: BrowserWindow): Promise<Record<string, string> | null> {
  const js = `
    (() => {
      const tokens = ${JSON.stringify(BRIDGE_TOKENS)};
      const body = document.body;
      if (!body) return null;
      const cs = getComputedStyle(body);
      const result = {};
      for (const t of tokens) {
        const v = cs.getPropertyValue(t).trim();
        if (v) result[t] = v;
      }
      // Also check inline style on body for theme plugin overrides
      for (let i = 0; i < body.style.length; i++) {
        const prop = body.style[i];
        if (prop.startsWith('--dsw-') || prop.startsWith('--dsh-')) {
          const v = body.style.getPropertyValue(prop).trim();
          if (v) result[prop] = v;
        }
      }
      // Mirror the dsh page's resolved color scheme so consumer windows
      // flip their own data-ds-dark-theme in lockstep — the sampled
      // values are meaningless without the mode that produced them.
      result['data-ds-dark-theme'] = body.hasAttribute('data-ds-dark-theme') ? '1' : '';
      return result;
    })()
  `;

  // The dsh page lives in the shell's iframe — sample every live frame and
  // prefer the first one that actually carries dsh tokens.
  for (const wc of collectFrames(agentsWin.webContents.mainFrame)) {
    try {
      const result = (await wc.executeJavaScript(js, false)) as Record<string, string> | null;
      if (result && Object.keys(result).length > 0) return result;
    } catch {
      // Frame not ready or cross-origin blocked — try the next one.
    }
  }
  return null;
}

/** Depth-first frame collection (main frame first, then child iframes). */
function collectFrames(frame: Electron.WebFrameMain): Electron.WebFrameMain[] {
  const out: Electron.WebFrameMain[] = [frame];
  for (const child of frame.frames) out.push(...collectFrames(child));
  return out;
}

/**
 * Broadcast token overrides to all renderer webContents.
 * Each renderer window applies them to its own body via the dsh:theme-tokens
 * IPC handler (see preload/renderer).
 */
function broadcastTokens(tokens: Record<string, string>): void {
  const allWc = webContents.getAllWebContents();
  for (const wc of allWc) {
    if (wc.isDestroyed()) continue;
    // Don't send back to the agents window itself (it's the source)
    try {
      wc.send('dsh:theme-tokens', tokens);
    } catch {
      // Some webContents may not have a renderer ready yet
    }
  }
}

/** Simple stable hash for comparing token snapshots. */
function hashTokens(tokens: Record<string, string>): string {
  const keys = Object.keys(tokens).sort();
  let h = 0;
  for (const k of keys) {
    const str = `${k}:${tokens[k]};`;
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
  }
  return String(h);
}
