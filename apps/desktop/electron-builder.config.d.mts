/** Declarations for the electron-builder configuration module imported by tests. */
export interface ElectronBuilderConfig {
  readonly appId: string
  readonly productName: string
  readonly artifactName: string
  readonly publish: unknown
  readonly files: unknown[]
  readonly extraResources: unknown[]
  readonly extraMetadata: Record<string, unknown>
  readonly win: { target: string[]; icon: string; forceCodeSigning: boolean; [key: string]: unknown }
  readonly nsis: {
    oneClick: boolean
    perMachine: boolean
    allowElevation: boolean
    allowToChangeInstallationDirectory: boolean
    differentialPackage: boolean
    installerLanguages: string[]
    [key: string]: unknown
  }
  readonly directories: { app: string; output: string; [key: string]: unknown }
  [key: string]: unknown
}

export function createElectronBuilderConfig(
  env?: NodeJS.ProcessEnv,
  hostPlatform?: NodeJS.Platform,
  hostArch?: string,
): ElectronBuilderConfig
