/** Type face for `@deepseek-ai/dsh/lib/bin.js`, which ships without a
 *  declaration beside it. The host programs include this file explicitly
 *  (apps/server's tsconfigs and tsconfig.host.json). dsh's `runCli` forwards
 *  every option except `manageDesktopProfile` to `runProfile`, which is how
 *  lucky supplies the application-owned profile its install anchor resolves. */
declare module '@deepseek-ai/dsh/lib/bin.js' {
  import type { ResolvedProfileRuntime, RunProfileOptions } from '@deepseek-ai/dsh/profile-boot'

  export interface RunCliOptions extends Partial<Pick<RunProfileOptions, 'packageManager' | 'resolvedProfile'>> {
    /** Permit plugin commands for Desktop's reserved profile. */
    manageDesktopProfile?: boolean
  }

  export function runCli(options?: RunCliOptions): Promise<void>
}

