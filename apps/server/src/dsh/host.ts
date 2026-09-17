/** deepseek-harness web host — boots the user's own dsh web profile through
 *  the official launcher path (`runProfile`, the same module the dsh CLI
 *  boots), on dsh web's default port. Lucky's composition rows ride along as a
 *  `--patch` overlay; there is no lucky profile layer on disk. */
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { Context } from '@deepseek-ai/cordis';
import { healProfilesModuleFallback, loadLayeredEnv } from '@deepseek-ai/dsh-app-boot';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import { PROBE_INTERVAL_MS, probeStep } from './watchdog.js';
import logger from '../utils/logger.js';

const log = logger('dsh');

/** Cross-build singleton bridge. The backend boots this module from src
 *  (tsx dev), while the dsh plugins import its dist copy — two module
 *  instances with separate module-level state. The booted host + readiness
 *  flag live on a Symbol.for global so both instances agree: a turn driven
 *  through the dist pipeline still sees the host the src side started (and
 *  vice versa), or every dist-side isDshHostReady() check would silently
 *  no-op the twin projection for dsh-native sessions. The supervisor state
 *  rides the same object for the same reason — a restart asked for through
 *  the dist copy must move the host the src copy booted. */
const HOST_GLOBAL = Symbol.for('lucky.dshHost');
interface DshRuntime {
  port: number;
  version: string;
  ctx: Context;
  authUrl: string | null;
}
interface DshHostState {
  ready: boolean;
  port: number | null;
  version: string | null;
  authUrl: string | null;
  /** Bumped on every successful boot — a stable identity for one tree's
   *  lifetime, so surfaces holding a frame or a cached ctx can tell a reboot
   *  apart from the tree they loaded. */
  generation: number;
}
interface DshHostGlobal {
  cachedHost?: Promise<DshRuntime>;
  /** The tree is booted and its ctx is usable. True from the moment the tree
   *  is up, which is EARLIER than `state.ready`: the boot installs resolve the
   *  host through getDshContext() while they run. */
  up: boolean;
  state: DshHostState;
  /** Lucky's post-boot installs (session, providers, gateway bridge, MCP),
   *  re-run after every boot — see setDshBootHook. */
  boot?: () => Promise<void>;
  /** Watchdog armed: a boot succeeded and no explicit shutdown ran since. */
  armed: boolean;
  /** Consecutive failed liveness probes. */
  fails: number;
  /** Consecutive failed restarts, reset by any successful boot. */
  attempts: number;
  restarting?: Promise<void>;
  watchdog?: NodeJS.Timeout;
}
const hostGlobal = ((globalThis as Record<symbol, DshHostGlobal>)[HOST_GLOBAL] ??= {
  up: false,
  state: { ready: false, port: null, version: null, authUrl: null, generation: 0 },
  armed: false,
  fails: 0,
  attempts: 0,
});

/** TCP-connect the host's own port: the dsh web server closing is what a dead
 *  tree means for every surface, and a refused connect reports it without
 *  reading anything dsh keeps private. */
function probePort(port: number | null): Promise<boolean> {
  if (port === null) return Promise.resolve(false);
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' });
    const settle = (alive: boolean): void => {
      socket.destroy();
      resolve(alive);
    };
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
    socket.setTimeout(PROBE_INTERVAL_MS / 5, () => settle(false));
  });
}

async function watchdogTick(): Promise<void> {
  if (!hostGlobal.armed || hostGlobal.restarting) return;
  const step = probeStep(await probePort(hostGlobal.state.port), hostGlobal.fails, hostGlobal.attempts);
  hostGlobal.fails = step.fails;
  if (step.action === 'restart') {
    await reboot('watchdog').catch(() => {});
  } else if (step.action === 'giveup') {
    // Stand down rather than kill lucky: the host stays down, /api/v1/dsh/info
    // reports it, and an explicit restart resets the budget.
    hostGlobal.armed = false;
    log.error({ attempts: hostGlobal.attempts }, 'dsh host did not come back — watchdog standing down');
  }
}

/** Reboot the host: dispose, drop lucky's cached dsh-side state, boot again.
 *  Concurrent callers share one reboot. */
function reboot(reason: string): Promise<void> {
  hostGlobal.restarting ??= (async () => {
    try {
      log.warn({ reason }, 'restarting dsh host');
      await stopDshHost();
      const { resetDshRuntimeState } = await import('./loop.js');
      resetDshRuntimeState();
      // Re-armed before the boot so a failed boot is itself retried; a
      // successful one arms it again and clears the counter.
      hostGlobal.armed = true;
      await startDshHost();
    } catch (e: any) {
      hostGlobal.attempts += 1;
      log.error({ err: e?.message, attempts: hostGlobal.attempts }, 'dsh host restart failed');
      throw e;
    } finally {
      hostGlobal.restarting = undefined;
    }
  })();
  return hostGlobal.restarting;
}

/** Restart the dsh host on demand — the entry other plugins and the console
 *  use. Resets the retry budget first, so a host the watchdog gave up on is
 *  attempted again. */
export function restartDshHost(): Promise<void> {
  hostGlobal.attempts = 0;
  return reboot('requested');
}

/** Register lucky's post-boot installs. They run after every boot, so a
 *  restarted host is as fully wired as the first one. */
export function setDshBootHook(boot: () => Promise<void>): void {
  hostGlobal.boot = boot;
}

/** Lucky's package.json — the heal anchor. In the pnpm workspace this is
 *  apps/server/package.json; node resolution from here reaches the hoisted
 *  workspace install and the healed profile closure links this package. */
function getPackageJsonPath(): string {
  return join(fileURLToPath(new URL('../..', import.meta.url)), 'package.json');
}

/** The lucky bundle patch file — composition rows applied as an official
 *  `--patch` overlay, never a profile layer. Lives in a `plugins/` dir above
 *  the app package: the workspace root in dev, the app dir itself in the
 *  packaged backend bundle. Walked up so both layouts resolve. */
function luckyBundlePatch(): string {
  let dir = dirname(getPackageJsonPath());
  for (let i = 0; i < 4; i++, dir = dirname(dir)) {
    const p = join(dir, 'plugins', 'lucky-bundle', 'cordis.patch.yml');
    if (existsSync(p)) return p;
  }
  throw new Error('lucky-bundle cordis.patch.yml not found above the app package');
}

/** dsh's heal guards its module-fallback write with a pid lock; a killed
 *  holder orphans it and every later boot times out ("atomic-write: timed
 *  out waiting for the writer lock" — dsh treats orphan recovery as an
 *  operator action). Automate exactly that operator step: when the lock
 *  names a dead pid, remove it before healing. A live pid (or an unreadable
 *  lock) is left alone — another boot owns it. */
function recoverOrphanHealLock(): void {
  try {
    const lock = dshHomePath('profiles', 'node_modules.lock');
    const pid = Number(readFileSync(lock, 'utf-8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return;
    try {
      process.kill(pid, 0);
      return; // holder alive — legitimate lock
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code !== 'ESRCH') return; // EPERM etc. — treat as alive
    }
    rmSync(lock, { force: true });
    log.warn({ pid }, 'removed orphaned dsh heal lock (holder dead)');
  } catch {
    /* no lock / unreadable — the heal creates its own */
  }
}

/** Read the dsh version from the boot core's own manifest (dsh CLI parity:
 *  the version travels with the installed package, never a hardcoded string
 *  that rots on upgrade). Resolved through node_modules lookup so it works
 *  in both hoisted-workspace and installed layouts. */
function readDshVersion(): string {
  try {
    const manifestPath = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-base/package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown };
    return typeof manifest.version === 'string' ? manifest.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** dsh's `runProfile` ships as a hash-named chunk with no exports-map
 *  subpath — glob it like the plugin command does; the re-export shim is the
 *  stable surface. */
async function loadRunProfile(): Promise<
  (options: {
    environment: unknown;
    profile: string;
    patchFiles: string[];
    args: string[];
  }) => Promise<{ ctx: Context; shutdown: unknown }>
> {
  const require = createRequire(import.meta.url);
  const libDir = join(require.resolve('@deepseek-ai/dsh/package.json'), '..', 'lib');
  const shim = readdirSync(libDir)
    .filter((f) => /^profile-boot-.*\.js$/.test(f))
    .find((f) => readFileSync(join(libDir, f), 'utf8').includes('export { runProfile }'));
  if (!shim) throw new Error('dsh profile-boot module not found in @deepseek-ai/dsh/lib');
  const mod = (await import(`file://${join(libDir, shim).replaceAll('\\', '/')}`)) as {
    runProfile: (options: {
      environment: unknown;
      profile: string;
      patchFiles: string[];
      args: string[];
    }) => Promise<{ ctx: Context; shutdown: unknown }>;
  };
  return mod.runProfile;
}

/** Boot the dsh host and return the listening port + version.
 *  Idempotent: returns the same Promise on repeated calls. */
export async function startDshHost(): Promise<{ port: number; version: string }> {
  if (hostGlobal.cachedHost) {
    const { port, version } = await hostGlobal.cachedHost;
    return { port, version };
  }

  const bootPromise = (async () => {
    try {
      const runProfile = await loadRunProfile();
      // Heal lucky's own closure into the shared profile fallback: the
      // overlay rows resolve @lucky/* from it, while runProfile heals the
      // dsh side. Both are additive symlink closures.
      recoverOrphanHealLock();
      await healProfilesModuleFallback({ installAnchor: getPackageJsonPath() });
      const { ctx } = await runProfile({
        environment: loadLayeredEnv('dsh'),
        profile: 'web',
        patchFiles: [luckyBundlePatch()],
        // No --port: dsh web's own default (the webStartup ?? 3080 bundle
        // expression) applies — a stable port across restarts, so surfaces
        // pointing at the host (agents iframe) never chase a moving target.
        args: [],
      });
      const webServer = (ctx as { webServer?: { port?: number } }).webServer ?? ctx.get('webServer');
      const port = webServer?.port ?? 0;
      if (port === 0) {
        throw new Error('dsh webServer did not allocate a port');
      }

      // Process-wide taps install once, from the boot path — before any turn
      // can run, so the wire frames and the interactive answerers exist ahead
      // of the first session (and of any dsh web client). They are fiber
      // effects of THIS tree, so a reboot re-installs them on the new one.
      const { installFirehose, installAnswerers } = await import('./loop.js');
      installFirehose(ctx);
      installAnswerers(ctx);

      // The supervisor's own face to other plugins, on the tree they run in —
      // the same provide-after-boot shape luckyAgentBridge uses.
      ctx.provide('luckyDshSupervisor', {
        restart: (): Promise<void> => restartDshHost(),
        state: (): DshHostState => getDshHostState(),
      });

      const version = readDshVersion();
      // dsh web enforces browser-session auth: an embedder must load the
      // tokened root URL (exchange mints the 30-day authority cookie). A tree
      // mints its own token, so this is per boot — a rebooted host answers a
      // new URL, and the frame that follows `generation` picks it up.
      let authUrl: string | null = null;
      try {
        const connection = ctx.get('connection') as { authenticatedUrl?: (base: string) => string } | undefined;
        authUrl = connection?.authenticatedUrl?.(`http://127.0.0.1:${port}`) ?? null;
      } catch {
        authUrl = null;
      }

      // Published BEFORE the boot installs run: they resolve the host through
      // getDshContext(), which awaits this slot — a slot still holding this
      // very promise would deadlock the boot against itself.
      const runtime: DshRuntime = { port, version, ctx, authUrl };
      hostGlobal.cachedHost = Promise.resolve(runtime);
      hostGlobal.up = true;

      // Lucky's post-boot installs. Awaiting them inside the boot is what
      // makes a restart a full re-boot rather than a bare tree swap.
      await hostGlobal.boot?.();

      log.info({ port, profile: 'web' }, 'dsh host ready');
      return runtime;
    } catch (e: any) {
      log.error({ err: e?.message ?? String(e) }, 'dsh host boot failed');
      hostGlobal.up = false;
      hostGlobal.cachedHost = undefined;
      throw e;
    }
  })();

  hostGlobal.cachedHost = bootPromise;
  const runtime = await bootPromise;
  const { port, version, authUrl } = runtime;
  hostGlobal.state = { ...hostGlobal.state, ready: true, port, version, authUrl, generation: hostGlobal.state.generation + 1 };
  hostGlobal.armed = true;
  hostGlobal.fails = 0;
  hostGlobal.attempts = 0;
  armWatchdog();
  return { port, version };
}

/** Start the liveness watchdog once. Unref'd: it never holds the process open,
 *  and lucky's own HTTP server outliving it is not this timer's business. */
function armWatchdog(): void {
  hostGlobal.watchdog ??= setInterval(() => void watchdogTick(), PROBE_INTERVAL_MS).unref();
}

/** Stop the dsh host and dispose resources. Call on process shutdown. */
export async function stopDshHost(): Promise<void> {
  // Never a supervisor target: an explicit shutdown is not a death to recover
  // from.
  hostGlobal.armed = false;
  if (!hostGlobal.cachedHost) return;
  try {
    const { ctx } = await hostGlobal.cachedHost;
    // Dispose the cordis fiber
    await ctx?.fiber?.dispose?.();
    log.info('dsh host stopped');
  } catch (e: any) {
    log.warn({ err: e?.message ?? String(e) }, 'dsh host stop failed');
  }
  hostGlobal.cachedHost = undefined;
  hostGlobal.up = false;
  hostGlobal.state = { ...hostGlobal.state, ready: false, port: null, version: null, authUrl: null };
}

/** Get the current host state without booting (for /api/v1/dsh/info). */
export function getDshHostState(): DshHostState {
  return hostGlobal.state;
}

/** Whether the embedded dsh host is up (cheap sync check for callers that must
 *  not await — e.g. the event tap on the chat hot path). True from the moment
 *  the tree boots: `state.ready` is the narrower "boot installs finished"
 *  fact, and a consumer that awaits getDshContext() under this check is
 *  exactly what keeps a reboot transparent. */
export function isDshHostReady(): boolean {
  return hostGlobal.up;
}

/** Get the dsh context after boot. Throws if host not started. */
export async function getDshContext(): Promise<Context> {
  if (!hostGlobal.cachedHost) {
    throw new Error('dsh host not started — call startDshHost() first');
  }
  const { ctx } = await hostGlobal.cachedHost;
  return ctx;
}
