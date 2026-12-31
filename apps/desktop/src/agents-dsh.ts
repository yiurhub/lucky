/**
 * Agents window integration with deepseek-harness host.
 *
 * The agents window follows the backend's pushed dsh host state (agent-host IPC
 * for a spawned backend, one initial read for an adopted/external one), then
 * loads the dsh web UI (branding ships with the dsh web bundle).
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
import { BrowserWindow, WebContentsView, ipcMain, nativeTheme, webContents, type WebContents } from 'electron'
import { AGENTS_TITLEBAR_CHANNEL, DSH_HOST_STATE_CHANNEL, type DshHostState } from '@lucky/contracts/dsh-host.js'
import { openWindow } from './window-registry.js'
import { windowBackgroundColor } from './window-options.js'
// Consolidated dsh token sheet, inlined at build time — dsh ships the sheets
// as strings inside the theme package's client bundle, so `virtual:dsh-tokens.css`
// is answered by the build's own reader (`scripts/dsh-token-sheets.mjs`), shared
// with the renderer's dsh-theme.css.
import dshTokenSheet from 'virtual:dsh-tokens.css?raw'
import { scope } from './log.js'
import { apiRpc } from './api-fetch.js'
import { onAgentHostState } from './backend.js'

/** Every line this module writes carries its own scope, so a desktop
 *  log reads the same shape as the backend's. */
const log = scope('agents-dsh')

/** The backend's view of the embedded host (`dsh.info` RPC), pushed by the
 *  spawned backend over IPC whenever the runtime state changes. */
interface DshInfo {
  ready?: boolean
  port?: number | null
  authUrl?: string | null
  generation?: number
}

/**
 * Re-root the host's tokened URL onto the machine the backend actually runs on.
 *
 * the backend's `dsh.info` answer reports the URL dsh advertises *to its own machine* — a
 * loopback origin, because the host binds `127.0.0.1` there. A shell pointed at
 * a remote backend copies that URL verbatim and would then load its own
 * loopback, which is either nothing or the wrong dsh: the agents window comes
 * up blank with the remote host's token. Swapping the authority keeps whatever
 * the backend said about scheme, port and token, and only changes the machine.
 *
 * The port is preserved on purpose: a deployment that exposes dsh on its own
 * port answers there, and one that fronts it with a proxy reports the origin it
 * is reached through.
 */
function reRootAuthUrl(authUrl: string, baseUrl: string): string {
  let target: URL
  let origin: URL
  try {
    target = new URL(authUrl)
    origin = new URL(baseUrl)
  } catch {
    return authUrl
  }
  // The backend is on the machine this shell talks to. When the advertised
  // authority is *any* private or loopback address — a host bound to a NIC, a
  // NAT'd cloud VM — the client cannot reach it, and the only address it knows
  // to be reachable is the one it just fetched from. So the rule is: keep the
  // advertised port and token, take the authority from the backend.
  const host = target.hostname.replace(/^\[|\]$/gu, '')
  if (host === origin.hostname) return authUrl
  if (!isUnroutableHost(host)) return authUrl
  target.hostname = origin.hostname
  return target.toString()
}

/** RFC 1918 / loopback / link-local / CGNAT, plus the spellings a host uses for
 *  itself. An advertised URL on one of these names a machine the client is not
 *  on. */
function isUnroutableHost(host: string): boolean {
  if (host === 'localhost') return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host)
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    if (a === 127 || a === 10) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 169 && b === 254) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }
  // `::1`, `fe80::/10`, `fc00::/7` — the IPv6 equivalents.
  const lower = host.toLowerCase()
  return lower === '::1' || lower === '::' || /^fe[89ab]/u.test(lower) || /^f[cd]/u.test(lower)
}

/** One host-info snapshot → the shell's navigation state, when ready. */
function hostStateOf(info: DshInfo | null, baseUrl: string): { state: DshHostState; port: number } | null {
  const port = info?.port ?? null
  if (!info?.ready || typeof port !== 'number' || port <= 0) return null
  // The advertised URL is the host's own loopback origin; re-root it onto the
  // backend's machine so a remote install opens the remote dsh rather than a
  // loopback that holds nothing.
  const advertised = info.authUrl || `http://127.0.0.1:${port}`
  return { state: { generation: info.generation ?? 0, url: reRootAuthUrl(advertised, baseUrl) }, port }
}

/**
 * Watch the backend's agent runtime for this window's whole life and push the
 * URL its frame should load.
 *
 * The main process owns this the way dsh's own desktop shell owns its window
 * navigation: the app URL is loaded once the backend reports ready, and the
 * page itself never reloads (dsh's client only reconnects its event stream).
 * A restart is a new boot generation with its own token on the same port, so
 * following it is the shell's job. Updates are pushed by the spawned backend
 * (`agent-host` IPC); adopted/external backends get one initial HTTP read.
 */
function watchDshHost(
  win: BrowserWindow,
  baseUrl: string,
  onReady: (url: string, port: number) => void,
): { port: () => number | null } {
  let current: DshHostState | null = null
  let port: number | null = null
  let loaded: string | null = null
  let disposed = false
  const apply = (info: DshInfo | null): void => {
    if (disposed || win.isDestroyed()) return
    const next = hostStateOf(info, baseUrl)
    const state = next?.state ?? null
    const listening = next?.port ?? null
    port = listening
    if (state === null) {
      if (current !== null) log.info('dsh host not ready')
    } else if (current?.generation !== state.generation) {
      log.info(`dsh host ready at port ${listening}, generation ${state.generation}`)
    }
    current = state
    win.webContents.send(DSH_HOST_STATE_CHANNEL, state)
    // A reboot is the one thing that navigates: dsh's client only reconnects
    // its event stream, so the page must not reload on an unchanged state.
    if (state !== null && state.url !== loaded && listening !== null) {
      loaded = state.url
      onReady(state.url, listening)
    }
  }
  // Spawned backend: state changes arrive over IPC as the runtime boots/restarts.
  const offPush = onAgentHostState((pushed) => {
    apply(pushed)
  })
  // Adopted/external backend (no IPC channel): one initial read.
  let initialising = true
  void apiRpc<DshInfo>(baseUrl, 'dsh.info')
    .then((info) => { if (disposed || !initialising) return; apply(info) })
    .catch(() => undefined)
    .finally(() => { initialising = false })
  win.on('closed', () => {
    disposed = true
    offPush()
  })
  return { port: () => port }
}

/**
 * Configure an agents BrowserWindow for dsh integration.
 *
 * Lucky keeps its one shared titlebar across every window, so the agents window
 * stays Lucky's own document and the dsh app is attached below it as a child
 * `WebContentsView`. That is a real webContents, not a frame inside the shell:
 * the app keeps its own document, its own session cookies count as first-party
 * (no cookie rewriting), and a dsh reboot is a navigation rather than a frame
 * swap. dsh draws no window chrome of its own — its desktop shell keeps the OS
 * frame — so nothing is being suppressed to make room for the titlebar.
 *
 * This side owns the host watch that navigates the view, injects the theme
 * sheets the dsh frontend only consumes, and runs the theme token bridge.
 */
export function setupAgentsWindow(win: BrowserWindow, baseUrl: string): void {
  // Prevent title changes from dsh (it sets document.title to session title)
  win.on('page-title-updated', (e) => {
    e.preventDefault()
    win.setTitle('Lucky Agents')
  })
  win.setTitle('Lucky Agents')

  let view: WebContentsView | null = null
  let port: number | null = null
  // The titlebar's height is padding-driven (`.ui-titlebar`), so the shell
  // measures it and reports it here rather than main mirroring a constant that
  // could drift from the stylesheet. Zero until the shell's first report.
  let titlebarHeight = 0

  const applyBounds = (): void => {
    if (view === null || win.isDestroyed()) return
    const [width, height] = win.getContentSize()
    const viewHeight = Math.max(0, height - titlebarHeight)
    if (viewHeight === 0) log.warn(`agents view has zero height (content ${height}, titlebar ${titlebarHeight})`)
    view.setBounds({ x: 0, y: titlebarHeight, width, height: viewHeight })
    view.webContents.invalidate()
  }

  ipcMain.handle(AGENTS_TITLEBAR_CHANNEL, (event, height: unknown) => {
    // Only this window's shell may move this window's app view.
    if (event.sender !== win.webContents) return
    if (typeof height !== 'number' || !Number.isFinite(height) || height < 0) return
    titlebarHeight = Math.round(height)
    applyBounds()
  })

  win.on('resize', applyBounds)
  let viewBackground = ''
  const syncViewBackground = (): void => {
    const color = windowBackgroundColor()
    if (color === viewBackground) return
    viewBackground = color
    if (view !== null && !win.isDestroyed()) view.setBackgroundColor(color)
  }
  nativeTheme.on('updated', syncViewBackground)
  win.on('closed', () => {
    nativeTheme.off('updated', syncViewBackground)
    // A child view outlives its parent's document unless it is closed here.
    view?.webContents.close()
    view = null
    agentsView = null
    bridgeReady = false
    if (pendingOpenSession !== null) {
      clearTimeout(pendingOpenSession.timer)
      const pending = pendingOpenSession
      pendingOpenSession = null
      pending.resolve(false)
    }
  })

  const host = watchDshHost(win, baseUrl, (url, listening) => {
    port = listening
    if (view === null) {
      view = new WebContentsView({
        // No preload: the dsh app is a foreign document and Lucky's bridge is
        // not its contract. Same webPreferences every other dsh surface uses.
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
      })
      view.setBackgroundColor(windowBackgroundColor())
      win.contentView.addChildView(view)
      // A blank agents window has no DevTools shortcut; pipe the foreign
      // document's failures and console errors into the main log so a 401 or a
      // client-boot error names itself instead of showing white.
      view.webContents.on('did-fail-load', (_e, code, description, url) => {
        log.warn(`agents view load failed ${code} ${description} ${url}`)
      })
      view.webContents.on('console-message', (details) => {
        if (details.message.includes(BRIDGE_READY_MARKER)) onBridgeReady()
        if (details.level === 'warning' || details.level === 'error') {
          log.warn(`[agents view] ${details.message} (${details.sourceId}:${String(details.lineNumber)})`)
        }
      })
      void injectDshThemeSheets(view.webContents, () => port)
      startTokenBridge(view.webContents)
      agentsView = view.webContents
    }
    applyBounds()
    bridgeReady = false
    void view.webContents.loadURL(url)
    // dsh's client can restore a session whose controller reference was
    // released (a host restart or a gateway-driven session), which cascades
    // into `sessions service unavailable` and empty file previews. Re-open the
    // backend's active session through dsh's own workspace bridge — the same
    // `__OPEN_SESSION__` seam the console uses for session clicks.
    void openActiveSessionInView(baseUrl)
  })
  port = host.port()
}

/** The dsh app view of the live agents window — the target a session-open
 *  request executes in. One agents window exists by design. */
let agentsView: WebContents | null = null

/** Marker the `@lucky/dsh-bridge` client plugin logs once it has installed
 *  the page's `__OPEN_SESSION__` global (console-message is our channel into
 *  a foreign document that carries no preload). */
const BRIDGE_READY_MARKER = '__lucky_bridge_ready__'
/** One queued open waits at most this long for the bridge before lapsing. */
const OPEN_SESSION_TIMEOUT_MS = 30_000
interface PendingOpenSession {
  sessionId: string
  resolve: (opened: boolean) => void
  timer: NodeJS.Timeout
}
let bridgeReady = false
let pendingOpenSession: PendingOpenSession | null = null

/** The id rides as an embedded JSON literal, never as code. */
function openSessionScript(sessionId: string): string {
  return `typeof window.__OPEN_SESSION__ === 'function' && (window.__OPEN_SESSION__(${JSON.stringify(sessionId)}), true)`
}

async function runOpenSession(sessionId: string): Promise<boolean> {
  const wc = agentsView
  if (wc === null || wc.isDestroyed()) return false
  try {
    return await wc.executeJavaScript(openSessionScript(sessionId), true) === true
  } catch {
    // Navigated or gone mid-boot.
    return false
  }
}

function queueOpenSession(sessionId: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      if (pendingOpenSession?.resolve === resolve) pendingOpenSession = null
      resolve(false)
    }, OPEN_SESSION_TIMEOUT_MS)
    timer.unref()
    pendingOpenSession = { sessionId, resolve, timer }
  })
}

/** Queue one open until the bridge announces itself, unless the view is ready
 *  now. A newer request supersedes the one still waiting. */
function openSessionInView(sessionId: string): Promise<boolean> {
  if (pendingOpenSession !== null) {
    clearTimeout(pendingOpenSession.timer)
    const stale = pendingOpenSession.resolve
    pendingOpenSession = null
    stale(false)
  }
  if (!bridgeReady) return queueOpenSession(sessionId)
  return runOpenSession(sessionId).then(opened => opened ? true : queueOpenSession(sessionId))
}

/** The bridge plugin mounted (or remounted): flush the open that was waiting. */
function onBridgeReady(): void {
  bridgeReady = true
  const pending = pendingOpenSession
  if (pending === null) return
  pendingOpenSession = null
  clearTimeout(pending.timer)
  void runOpenSession(pending.sessionId).then(pending.resolve)
}

/** `dsh:open-session` — open a session in the agents window's dsh app. The
 *  window opens-or-focuses, then the page global lucky's dsh client bundle
 *  exposes (`__OPEN_SESSION__`, a thin call on dsh's own
 *  uiWorkspace.openSession) runs once the bridge announces it is mounted. */
export function registerDshOpenSession(): void {
  ipcMain.handle('dsh:open-session', async (_e, sessionId: unknown): Promise<boolean> => {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    openWindow('agents')
    return openSessionInView(sessionId)
  })
}

// ── dsh token sheets injection ─────────────────────────────────────
//
// The dsh web frontend only USES the --dsw-alias-*/--dsw-static-* token
// sheets; it never ships them — the official desktop shell injects them into
// its web surface. Embedded here, nothing else provides them, so every var()
// falls back to the UA default and the UI renders unstyled. The theme package
// carries the sheets only as build-inlined strings, so `virtual:dsh-tokens.css`
// is answered by the build's own reader (`scripts/dsh-token-sheets.mjs` — the
// one the renderer's dsh-theme.css uses) and inlined via `?raw`; dev and
// packaged share one source. Pushed into the dsh page as an idempotent style
// tag whenever a frame finishes loading.

async function injectDshThemeSheets(wc: WebContents, hostPort: () => number | null): Promise<void> {
  const css = dshTokenSheet
  const js = `(() => {
    const existing = document.getElementById('lucky-dsh-theme-sheets');
    if (existing) return;
    const tag = document.createElement('style');
    tag.id = 'lucky-dsh-theme-sheets';
    tag.textContent = ${JSON.stringify(css)};
    document.head.appendChild(tag);
  })()`
  // The port is read per frame load, not once: a dsh reboot remounts the
  // frame, and a window opened while the host was down still gets its sheets.
  const inject = async (): Promise<void> => {
    const port = hostPort()
    if (port === null) return
    for (const frame of collectFrames(wc.mainFrame)) {
      if (!frame.url.includes(`:${port}`)) continue
      try {
        await frame.executeJavaScript(js, false)
      } catch {
        // Frame not ready yet — the did-frame-finish-load hook retries.
      }
    }
  }
  wc.on('did-frame-finish-load', () => {
    void inject()
  })
  await inject()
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
  // Toast (tooltip tokens stay lucky-pinned; community themes that set them
  // inline on the dsh page body are still sampled by the inline-prop loop)
  '--dsw-alias-toast-bg',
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
]

/** Marker a frame's token sample rides on (console.debug → console-message). */
const TOKEN_MARKER = '__lucky_theme_tokens__'
let lastTokenHash = ''

/** Installed once per dsh frame: re-samples the bridged tokens only when the
 *  document changes, instead of polling the page on a timer. */
function tokenObserverScript(): string {
  return `(() => {
    if (window.__luckyTokenObserver) return;
    window.__luckyTokenObserver = true;
    const tokens = ${JSON.stringify(BRIDGE_TOKENS)};
    const MARKER = ${JSON.stringify(TOKEN_MARKER)};
    let timer = 0;
    const sample = () => {
      timer = 0;
      const body = document.body;
      if (!body) return;
      const cs = getComputedStyle(body);
      const result = {};
      for (const t of tokens) {
        const v = cs.getPropertyValue(t).trim();
        if (v) result[t] = v;
      }
      for (let i = 0; i < body.style.length; i++) {
        const prop = body.style[i];
        if (prop.startsWith('--dsw-') || prop.startsWith('--dsh-')) {
          const v = body.style.getPropertyValue(prop).trim();
          if (v) result[prop] = v;
        }
      }
      result['data-ds-dark-theme'] = body.hasAttribute('data-ds-dark-theme') ? '1' : '';
      try { console.debug(MARKER + JSON.stringify(result)); } catch {}
    };
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(sample, 120);
    };
    const start = () => {
      const root = document.documentElement;
      const body = document.body;
      if (!root || !body) return false;
      const mo = new MutationObserver(schedule);
      mo.observe(root, { attributes: true });
      mo.observe(body, { attributes: true });
      mo.observe(document.head, { childList: true, subtree: true });
      schedule();
      return true;
    };
    if (!start()) document.addEventListener('DOMContentLoaded', start, { once: true });
  })()`
}

/**
 * Start the theme token bridge for the given agents window: inject the
 * change observer into the dsh frames and broadcast any changed token set to
 * the renderer windows.
 */
function startTokenBridge(appWc: WebContents): void {
  const inject = async (): Promise<void> => {
    if (appWc.isDestroyed()) return
    const js = tokenObserverScript()
    for (const frame of collectFrames(appWc.mainFrame)) {
      try {
        await frame.executeJavaScript(js, false)
      } catch {
        // Frame not ready or cross-origin blocked — the finish-load hook retries.
      }
    }
  }
  const onConsole = (details: { message: string }): void => {
    const message = details.message
    const at = message.indexOf(TOKEN_MARKER)
    if (at < 0) return
    try {
      const tokens = JSON.parse(message.slice(at + TOKEN_MARKER.length)) as Record<string, string>
      if (Object.keys(tokens).length === 0) return
      const hash = hashTokens(tokens)
      if (hash === lastTokenHash) return
      lastTokenHash = hash
      broadcastTokens(tokens)
      log.debug(`broadcast ${Object.keys(tokens).length} token overrides`)
    } catch (e) {
      log.debug(`token sample parse failed: ${(e as Error).message}`)
    }
  }
  appWc.on('did-frame-finish-load', () => { void inject() })
  appWc.on('console-message', onConsole)
  void inject()
  appWc.on('destroyed', () => {
    try {
      appWc.removeListener('console-message', onConsole)
    } catch {
      /* already gone */
    }
  })
}

/** Depth-first frame collection (main frame first, then child iframes). */
function collectFrames(frame: Electron.WebFrameMain): Electron.WebFrameMain[] {
  const out: Electron.WebFrameMain[] = [frame]
  for (const child of frame.frames) out.push(...collectFrames(child))
  return out
}

/**
 * Broadcast token overrides to all renderer webContents.
 * Each renderer window applies them to its own body via the dsh:theme-tokens
 * IPC handler (see preload/renderer).
 */
function broadcastTokens(tokens: Record<string, string>): void {
  const allWc = webContents.getAllWebContents()
  for (const wc of allWc) {
    if (wc.isDestroyed()) continue
    // Don't send back to the agents window itself (it's the source)
    try {
      wc.send('dsh:theme-tokens', tokens)
    } catch {
      // Some webContents may not have a renderer ready yet
    }
  }
}

/** Simple stable hash for comparing token snapshots. */
function hashTokens(tokens: Record<string, string>): string {
  const keys = Object.keys(tokens).sort()
  let h = 0
  for (const k of keys) {
    const str = `${k}:${tokens[k]};`
    for (let i = 0; i < str.length; i++) {
      h = ((h << 5) - h + str.charCodeAt(i)) | 0
    }
  }
  return String(h)
}


/** Open the backend's active session in the agents view through dsh's own
 *  workspace-open bridge once the page has booted it. */
async function openActiveSessionInView(baseUrl: string): Promise<void> {
  let sessionId = ''
  try {
    const body = await apiRpc<{ id?: unknown }>(baseUrl, 'sessions.active')
    if (typeof body.id === 'string') sessionId = body.id
  } catch {
    return
  }
  if (!sessionId) return
  await openSessionInView(sessionId)
}
