/** deepseek-harness web host — single upstream contact point.
 *  Boots an in-process cordis tree (dsh-base + dsh-web-app) on a dynamic port,
 *  exposed via /api/v1/dsh/info. Idempotent: module-level cache ensures startDshHost()
 *  returns the same Promise on repeated calls. */
import { join, dirname } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import type { Context } from '@deepseek-ai/cordis';
import {
  initProfile,
  loadProfile,
  boot,
  loadOptionalPatches,
  healProfilesModuleFallback,
  PROFILE_PATCH_FILENAME,
  type Profile,
  type ProfileLayer,
} from '@deepseek-ai/dsh-app-boot';
import { provideCmdline, type CmdlineHost } from '@deepseek-ai/dsh-cmdline';
import { dshHomePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import logger from '../utils/logger.js';

const log = logger('dsh');
const PROFILE_NAME = 'lucky';
const BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] as const;
const LUCKY_BUNDLE = '@lucky/dsh-bundle';

/** Append missing lucky bundle entries to the profile manifest's
 *  dsh.profile.bundles list (manifest-driven registration — loadProfile
 *  discovers bundles from here, never from hand-edited patch files). */
async function ensureProfileBundles(profileDir: string, bundles: readonly string[]): Promise<void> {
  const { readFile, writeFile } = await import('node:fs/promises');
  const manifestPath = join(profileDir, 'package.json');
  try {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      dsh?: { profile?: { bundles?: string[] } };
    };
    const list = manifest.dsh?.profile?.bundles ?? [];
    const missing = bundles.filter((b) => !list.includes(b));
    if (missing.length === 0) return;
    manifest.dsh ??= {};
    manifest.dsh.profile ??= {};
    manifest.dsh.profile.bundles = [...list, ...missing];
    await writeFile(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`);
    log.info({ added: missing }, 'profile bundles reconciled via manifest');
  } catch (e) {
    log.warn({ err: (e as Error)?.message }, 'profile manifest reconcile failed');
  }
}

/** Module-level cached Promise — ensures idempotency across calls. */
let cachedHost: Promise<{ port: number; version: string; ctx: Context }> | undefined;

/** Get the package.json absolute path for healProfilesModuleFallback. */
function getPackageJsonPath(): string {
  const rootDir = fileURLToPath(new URL('../..', import.meta.url));
  return join(rootDir, 'package.json');
}

/** Read the dsh version from the boot core's own manifest (dsh CLI parity:
 *  the version travels with the installed package, never a hardcoded string
 *  that rots on upgrade). */
function readDshVersion(): string {
  const manifestPath = join(
    fileURLToPath(new URL('../..', import.meta.url)),
    'node_modules',
    '@deepseek-ai',
    'dsh-base',
    'package.json'
  );
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown };
    return typeof manifest.version === 'string' ? manifest.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Create a minimal root config with empty entry list (profile-boot parity). */
async function createRootConfig(profileDir: string): Promise<string> {
  const configPath = join(profileDir, 'cordis.yml');
  // Always rewrite: the Loader's tree write-back can bake composed rows into
  // this file, which would duplicate every bundle insert on the next boot.
  const { writeFile } = await import('node:fs/promises');
  await writeFile(configPath, '[]\n');
  return configPath;
}

/** Boot the dsh host and return the listening port + version.
 *  Idempotent: returns the same Promise on repeated calls. */
export async function startDshHost(): Promise<{ port: number; version: string }> {
  if (cachedHost) {
    const { port, version } = await cachedHost;
    return { port, version };
  }

  cachedHost = (async () => {
    try {
      const home = resolveDshHome();
      const profileDir = join(home, 'profiles', PROFILE_NAME);

      log.info({ profileDir }, 'initializing dsh profile');

      // 1. heal module fallback (flat symlink closure)
      healProfilesModuleFallback(getPackageJsonPath(), home);

      // 2. init profile (idempotent), then reconcile the bundle list in the
      // profile MANIFEST (the registration surface loadProfile discovers
      // bundles from). Append-only and idempotent: user rows/profiles stay
      // untouched, and lucky's rows live in the bundle package's own patch
      // file — never hand-written into the user's cordis.patch.yml.
      if (!existsSync(profileDir)) {
        initProfile(profileDir, BUNDLES);
      }
      await ensureProfileBundles(profileDir, [...BUNDLES, LUCKY_BUNDLE]);

      // 3. load profile
      const profile: Profile = loadProfile('lucky', PROFILE_NAME, getPackageJsonPath(), home);

      // 4. prepare patches for boot (flat array, not nested)
      // composeEntries is for row index, boot takes flat PatchOptions[]
      const bundlePatches = profile.layers.flatMap((l: ProfileLayer) => l.patches);
      // Shipped agent-preset root — apps/cli composeProfile parity (its
      // profile-boot spreads the composed agent-presets row's config and
      // appends the shipped dir as a system-trust root; the preset dir ships
      // inside the @deepseek-ai/dsh package). Without this the roster is
      // user-root only, which is empty on a fresh install. The dir resolves
      // from the installed package (createRequire), never from this file's
      // own URL — src vs dist layouts would disagree.
      let presetsOverlay: typeof profile.patches = [];
      try {
        const require = createRequire(import.meta.url);
        const dshPkgDir = dirname(require.resolve('@deepseek-ai/dsh/package.json'));
        const shippedPresetRoot = join(dshPkgDir, 'config', 'agent-presets');
        const composed = bundlePatches.flatMap((p) => p.insert ?? []).find((r) => r.id === 'agent-presets');
        if (composed) {
          presetsOverlay = [
            {
              id: 'agent-presets',
              config: {
                ...(composed.config as Record<string, unknown>),
                roots: [{ path: shippedPresetRoot, trust: 'system' }],
              },
            },
          ];
        }
      } catch {
        // @deepseek-ai/dsh not installed — the roster falls back to the user
        // root ($DSH_HOME/.agent-presets); no shipped presets.
      }
      const allPatches: typeof profile.patches = [
        ...bundlePatches,
        ...profile.patches,
        // Home-level user layer ($DSH_HOME/cordis.patch.yml) applies after the
        // profile's own, matching the official profile-boot layer order.
        ...(loadOptionalPatches('lucky', join(home, PROFILE_PATCH_FILENAME)) ?? []),
        ...presetsOverlay,
      ];

      // 5. create root config path (empty entry list per PROFILE_ROOT_CONFIG)
      const rootConfigPath = await createRootConfig(profileDir);

      // 6. boot with --port 0 for dynamic port allocation
      const version = readDshVersion();
      const ctx = await boot('lucky', rootConfigPath, allPatches, async (hostCtx) => {
        // Provide cmdline args for web startup plugin
        const cmdlineHost: CmdlineHost = {
          args: ['--port', '0'],
          exit: () => {
            // No-op exit — we handle shutdown via stopDshHost
          },
        };
        provideCmdline(hostCtx, cmdlineHost);
      });

      // 7. read the dynamically allocated port from webServer service
      // Try both ctx.webServer.port and ctx.get("webServer")?.port
      const webServer = (ctx as { webServer?: { port?: number } }).webServer ?? ctx.get('webServer');
      const port = webServer?.port ?? 0;
      if (port === 0) {
        throw new Error('dsh webServer did not allocate a port');
      }

      log.info({ port, profile: PROFILE_NAME }, 'dsh host ready');
      return { port, version, ctx };
    } catch (e: any) {
      log.error({ err: e?.message ?? String(e) }, 'dsh host boot failed');
      cachedHost = undefined;
      throw e;
    }
  })();

  const { port, version } = await cachedHost;
  return { port, version };
}

/** Stop the dsh host and dispose resources. Call on process shutdown. */
export async function stopDshHost(): Promise<void> {
  if (!cachedHost) return;
  try {
    const { ctx } = await cachedHost;
    // Dispose the cordis fiber
    await ctx?.fiber?.dispose?.();
    log.info('dsh host stopped');
  } catch (e: any) {
    log.warn({ err: e?.message ?? String(e) }, 'dsh host stop failed');
  }
  cachedHost = undefined;
}

/** Get the current host state without booting (for /api/v1/dsh/info). */
export function getDshHostState(): { ready: boolean; port: number | null; version: string | null } {
  return dshHostState;
}

/** Whether the embedded dsh host finished booting (cheap sync check for callers
 *  that must not await — e.g. the event tap on the chat hot path). */
export function isDshHostReady(): boolean {
  return dshHostState.ready;
}

/** Synchronous state for API reads — updated by startDshHostAndUpdate. */
let dshHostState: { ready: boolean; port: number | null; version: string | null } = {
  ready: false,
  port: null,
  version: null,
};

/** Boot wrapper that updates the sync state. */
export async function startDshHostAndUpdate(): Promise<{ port: number; version: string }> {
  const result = await startDshHost();
  dshHostState = { ready: true, port: result.port, version: result.version };
  return result;
}

/** Get the dsh context after boot. Throws if host not started. */
export async function getDshContext(): Promise<Context> {
  if (!cachedHost) {
    throw new Error('dsh host not started — call startDshHost() first');
  }
  const { ctx } = await cachedHost;
  return ctx;
}
