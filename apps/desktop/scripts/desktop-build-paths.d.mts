/** Hand-written declarations for `desktop-build-paths.mjs`. The packaging
 *  scripts are TypeScript while electron-builder loads the config as plain
 *  `.mjs`, and the tsconfig does not read JavaScript — so the `.mjs` siblings
 *  carry their own types (the dsh desktop convention). */

/** Mutable target directories plus the shared immutable download cache. */
export interface DesktopTargetBuildPaths {
  readonly root: string
  readonly artifacts: string
  readonly runtime: string
  readonly backend: string
  readonly app: string
  readonly deploy: string
  readonly nodeExtract: string
  readonly downloads: string
}

export function resolveDesktopBuildTarget(
  env?: NodeJS.ProcessEnv,
  hostPlatform?: NodeJS.Platform,
  hostArch?: string,
): string

export function desktopTargetBuildPaths(target: string): DesktopTargetBuildPaths

export function resolveDesktopTargetBuildPaths(
  env?: NodeJS.ProcessEnv,
  hostPlatform?: NodeJS.Platform,
  hostArch?: string,
): DesktopTargetBuildPaths

/** The staging project dir electron-builder packs (outside the workspace). */
export function electronAppDir(target: string): string

export const BACKEND_RUNTIME_FILES: readonly string[]

/** Resolve one supported target name to its platform and architecture. */
export function desktopTargetPlatform(target: string): {
  readonly platform: 'darwin' | 'linux' | 'win32'
  readonly arch: 'arm64' | 'x64'
}
