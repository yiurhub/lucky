/** Select file-owned release settings without changing the caller's environment. */

/**
 * Load the target dotenv (or the machine preset selected by `LUCKY_PACKAGING_PRESET`
 * under `LUCKY_PACKAGING_CONFIG_DIR`), otherwise keep the caller's environment.
 * @param platform Target platform.
 * @param environment Parent environment, retained for unrelated build tools.
 * @param appRoot Desktop application directory holding the target dotenv.
 * @returns Isolated environment with the selected release settings.
 */
export function loadDesktopPackageEnvironment(
  platform: 'win32' | 'darwin' | 'linux',
  environment?: NodeJS.ProcessEnv,
  appRoot?: string,
): NodeJS.ProcessEnv
