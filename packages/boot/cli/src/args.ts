/** Lucky's own launcher arguments: the Claude-Code-parity permission flags map
 *  onto dsh's DSH_PERMISSION_MODE environment switch, and the service tokens
 *  select lucky's provider server. Anything else is dsh's own command head. */

/** The Claude-Code parity bypass flag; takes precedence over `--permission-mode`. */
const DANGER_FLAG = '--dangerously-skip-permissions'

/** The resolved lucky launch: surface, permission preset and head arguments. */
export interface LaunchArgs {
  /** The process surface: lucky's provider server, or dsh's command head. */
  surface: 'serve' | 'web' | 'head'
  /** `--no-open` was present; the web head skips the default-browser handoff. */
  noOpen: boolean
  /** Arguments for the selected surface, with the permission flag pair stripped. */
  argv: string[]
  /** dsh permission preset named by the flags, or null when none was named. */
  permissionMode: string | null
  /** Diagnostic for a flag value dsh has no equivalent permission preset for. */
  warning?: string
}

/** Map the permission flags onto dsh's own preset names. */
function permissionModeFromFlags(args: readonly string[], skipPermissions: boolean): { mode: string | null; warning?: string } {
  if (skipPermissions) return { mode: 'danger-full-access' }
  const i = args.findIndex(a => a === '--permission-mode' || a.startsWith('--permission-mode='))
  if (i === -1) return { mode: null }
  const flag = args[i]
  const raw = flag.startsWith('--permission-mode=') ? flag.slice('--permission-mode='.length) : args.at(i + 1)
  if (raw === undefined) {
    return { mode: null, warning: '--permission-mode needs a value (expected default|plan|acceptEdits|bypassPermissions)' }
  }
  const m = raw.toLowerCase().replace(/[_\s]/g, '-')
  if (!m) return { mode: null }
  if (['bypasspermissions', 'bypass-permissions'].includes(m)) return { mode: 'danger-full-access' }
  if (m === 'default') return { mode: 'workspace-write' }
  // CC's two remaining modes name gates dsh does not have: `acceptEdits` wants
  // edits allowed with commands still asked, and `plan` is dsh's separate plan
  // mode service, not a sandbox/approval preset.
  if (['acceptedits', 'accept-edits', 'plan'].includes(m)) {
    return { mode: 'workspace-write', warning: `--permission-mode ${raw} has no dsh permission preset; using workspace-write` }
  }
  return { mode: null, warning: `Unknown --permission-mode "${raw}" (expected default|plan|acceptEdits|bypassPermissions)` }
}

/** Parse one lucky invocation: permission flags, service token, head args. */
export function parseLaunchArgs(argv: readonly string[]): LaunchArgs {
  const skipPermissions = argv.some(a => a === DANGER_FLAG)
  const { mode, warning } = permissionModeFromFlags(argv, skipPermissions)
  const rest = argv.filter((a, i) => {
    if (a === DANGER_FLAG) return false
    if (a === '--permission-mode' || a.startsWith('--permission-mode=')) return false
    if (argv[i - 1] === '--permission-mode') return false
    return true
  })
  const token = rest.at(0)
  const surface = token === 'web' ? 'web' : token === 'serve' || token === undefined ? 'serve' : 'head'
  return {
    surface,
    noOpen: rest.includes('--no-open'),
    argv: rest,
    permissionMode: mode,
    ...(warning === undefined ? {} : { warning }),
  }
}
