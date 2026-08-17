/** deepseek-harness web host — single upstream contact point.
 *  Boots an in-process cordis tree (dsh-base + dsh-web-app) on a dynamic port,
 *  exposed via /api/v1/dsh/info. Idempotent: module-level cache ensures startDshHost()
 *  returns the same Promise on repeated calls. */
import { join } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  initProfile,
  loadProfile,
  boot,
  composeEntries,
  loadOptionalPatches,
  healProfilesModuleFallback,
  PROFILE_PATCH_FILENAME,
  type CordisProfile,
  type CordisHostContext,
} from "@deepseek-ai/dsh-app-boot";
import { provideCmdline } from "@deepseek-ai/dsh-cmdline";
import { getHomePaths } from "@deepseek-ai/dsh-home-paths";
import logger from "@/utils/logger.js";

const log = logger("dsh");
const PROFILE_NAME = "lucky";
const BUNDLES = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"];

/** Module-level cached Promise — ensures idempotency across calls. */
let cachedHost: Promise<{ port: number; version: string; ctx: CordisHostContext }> | undefined;

/** Get the package.json absolute path for healProfilesModuleFallback. */
function getPackageJsonPath(): string {
  const rootDir = fileURLToPath(new URL("../..", import.meta.url));
  return join(rootDir, "package.json");
}

/** Create a minimal root config with empty entry list (profile-boot parity). */
function createRootConfig(profileDir: string): Record<string, unknown> {
  return {
    profiles: {
      [PROFILE_NAME]: {
        $base: "..",
        root: profileDir,
      },
    },
  };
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
      const homePaths = getHomePaths();
      const profileDir = join(homePaths.profilesDir, PROFILE_NAME);

      log.info({ profileDir }, "initializing dsh profile");

      // 1. heal module fallback (flat symlink closure)
      healProfilesModuleFallback(getPackageJsonPath());

      // 2. init profile (idempotent)
      if (!existsSync(profileDir)) {
        await initProfile(profileDir, BUNDLES);
      }

      // 3. load profile
      const profile: CordisProfile = await loadProfile(profileDir);

      // 4. compose patches (bundle + profile + home)
      const patches = await loadOptionalPatches(profileDir);
      const profilePatchPath = join(profileDir, PROFILE_PATCH_FILENAME);
      const composed = composeEntries(patches, profilePatchPath);

      // 5. create root config (empty entry list per PROFILE_ROOT_CONFIG)
      const rootConfig = createRootConfig(profileDir);

      // 6. boot with --port 0 for dynamic port allocation
      const version = "0.1.0-rc.6";
      const ctx = await boot(`lucky-${PROFILE_NAME}`, rootConfig, composed, async (hostCtx) => {
        // Provide cmdline args for web startup plugin
        provideCmdline(hostCtx, {
          args: ["--port", "0"],
          exit: () => {
            // No-op exit — we handle shutdown via stopDshHost
          },
        });
      });

      // 7. read the dynamically allocated port from webServer
      const port = ctx.get("webServer")?.listenedPort ?? 0;
      if (port === 0) {
        throw new Error("dsh webServer did not allocate a port");
      }

      log.info({ port, profile: PROFILE_NAME }, "dsh host ready");
      return { port, version, ctx };
    } catch (e: any) {
      log.error({ err: e?.message ?? String(e) }, "dsh host boot failed");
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
    await ctx.fiber?.dispose?.();
    log.info("dsh host stopped");
  } catch (e: any) {
    log.warn({ err: e?.message ?? String(e) }, "dsh host stop failed");
  }
  cachedHost = undefined;
}

/** Get the current host state without booting (for /api/v1/dsh/info). */
export function getDshHostState(): { ready: boolean; port: number | null; version: string | null } {
  if (!cachedHost) return { ready: false, port: null, version: null };
  // We can't synchronously read the port from the Promise, so we store it separately
  return dshHostState;
}

/** Synchronous state for API reads — updated by startDshHost. */
let dshHostState: { ready: boolean; port: number | null; version: string | null } = {
  ready: false,
  port: null,
  version: null,
};

/** Update the synchronous state after boot. */
async function updateDshHostState(): Promise<void> {
  try {
    const { port, version } = await startDshHost();
    dshHostState = { ready: true, port, version };
  } catch {
    dshHostState = { ready: false, port: null, version: null };
  }
}

/** Boot wrapper that updates the sync state. */
export async function startDshHostAndUpdate(): Promise<{ port: number; version: string }> {
  const result = await startDshHost();
  dshHostState = { ready: true, port: result.port, version: result.version };
  return result;
}
