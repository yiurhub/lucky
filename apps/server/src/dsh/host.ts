/** deepseek-harness web host — boots the user's own dsh web profile through
 *  the official launcher path (`runProfile`, the same module the dsh CLI
 *  boots), on dsh web's default port. Lucky's composition rows ride along as a
 *  `--patch` overlay; there is no lucky profile layer on disk. */
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { Context } from '@deepseek-ai/cordis';
import { healProfilesModuleFallback, loadLayeredEnv } from '@deepseek-ai/dsh-app-boot';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import logger from '../utils/logger.js';

const log = logger('dsh');

/** Cross-build singleton bridge. The backend boots this module from src
 *  (tsx dev), while the dsh plugins import its dist copy — two module
 *  instances with separate module-level state. The booted host + readiness
 *  flag live on a Symbol.for global so both instances agree: a turn driven
 *  through the dist pipeline still sees the host the src side started (and
 *  vice versa), or every dist-side isDshHostReady() check would silently
 *  no-op the twin projection for dsh-native sessions. */
const HOST_GLOBAL = Symbol.for('lucky.dshHost');
interface DshHostGlobal {
  cachedHost?: Promise<{ port: number; version: string; ctx: Context; authUrl: string | null }>;
  state: { ready: boolean; port: number | null; version: string | null; authUrl: string | null };
}
const hostGlobal = ((globalThis as Record<symbol, DshHostGlobal>)[HOST_GLOBAL] ??= {
  state: { ready: false, port: null, version: null, authUrl: null },
});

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
      // of the first session (and of any dsh web client).
      const { installFirehose, installAnswerers } = await import('./loop.js');
      installFirehose(ctx);
      installAnswerers(ctx);

      const version = readDshVersion();
      // dsh web enforces browser-session auth: an embedder must load the
      // tokened root URL (exchange mints the 30-day authority cookie). The
      // launch token is process-stable, so resolve it once at boot.
      let authUrl: string | null = null;
      try {
        const connection = ctx.get('connection') as { authenticatedUrl?: (base: string) => string } | undefined;
        authUrl = connection?.authenticatedUrl?.(`http://127.0.0.1:${port}`) ?? null;
      } catch {
        authUrl = null;
      }
      log.info({ port, profile: 'web' }, 'dsh host ready');
      return { port, version, ctx, authUrl };
    } catch (e: any) {
      log.error({ err: e?.message ?? String(e) }, 'dsh host boot failed');
      hostGlobal.cachedHost = undefined;
      throw e;
    }
  })();

  hostGlobal.cachedHost = bootPromise;
  const { port, version, authUrl } = await bootPromise;
  hostGlobal.state = { ready: true, port, version, authUrl };
  return { port, version };
}

/** Stop the dsh host and dispose resources. Call on process shutdown. */
export async function stopDshHost(): Promise<void> {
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
  hostGlobal.state = { ready: false, port: null, version: null, authUrl: null };
}

/** Get the current host state without booting (for /api/v1/dsh/info). */
export function getDshHostState(): {
  ready: boolean;
  port: number | null;
  version: string | null;
  authUrl: string | null;
} {
  return hostGlobal.state;
}

/** Whether the embedded dsh host finished booting (cheap sync check for callers
 *  that must not await — e.g. the event tap on the chat hot path). */
export function isDshHostReady(): boolean {
  return hostGlobal.state.ready;
}

/** Get the dsh context after boot. Throws if host not started. */
export async function getDshContext(): Promise<Context> {
  if (!hostGlobal.cachedHost) {
    throw new Error('dsh host not started — call startDshHost() first');
  }
  const { ctx } = await hostGlobal.cachedHost;
  return ctx;
}
