import { errorMessage } from '@lucky/util-core/errors.js'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'fs'
import { join } from 'path'
import { execSync } from 'child_process'
import { fileURLToPath } from 'url'
import { getLuckyDir } from '@lucky/home-paths'
import logger from '@lucky/util-core/logger.js'

const log = logger('live2d')

// Locate Git Bash on Windows. Inlined here from tools.ts (the bash tool
// also needs it); kept in sync manually since both callers are
// Windows-specific. Only honours $SHELL if it points at bash — a
// non-bash binary in $SHELL would let spawn invoke it as the shell
// and reinterpret the command (security: $SHELL poisoning).
function findGitBash(): string | undefined {
  if (process.platform !== 'win32') return undefined
  const envShell = process.env['SHELL']
  if (envShell && /bash\.?exe?$/i.test(envShell) && existsSync(envShell)) return envShell
  const candidates = [
    join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return undefined
}

/** The dev-only default model seed, carried by this package and resolved
 *  through `import.meta.url` so the path survives the src → lib hop. A bundled
 *  install ships no default model (the app installs one on demand). */
const DEFAULT_MODEL_ZIP = fileURLToPath(new URL('../seed/model.zip', import.meta.url))

function unzipFile(src: string, dest: string): void {
  const uSrc = src.replace(/\\/g, '/')
  const uDest = dest.replace(/\\/g, '/')
  const shell = findGitBash()
  if (!shell) throw new Error('Git Bash not found on Windows PATH')
  try {
    execSync(`unzip -o -q "${uSrc}" -d "${uDest}"`, {
      stdio: 'pipe',
      shell,
    })
  } catch (e) {
    // A spawn failure carries the child's stderr, which says more than the
    // Error's own message; anything else falls back to the shared reader.
    const stderr = typeof e === 'object' && e !== null && 'stderr' in e && typeof e.stderr === 'string' ? e.stderr : ''
    throw new Error(stderr || errorMessage(e), { cause: e })
  }
}

/** Seed the bundled Live2D model into ~/.lucky/live2d/lucky. Throws on
 *  failure so the boot phase records it; details go to the process log. */
export function initDefaultLive2DModel(): void {
  const dest = join(getLuckyDir(), 'live2d', 'lucky')
  if (existsSync(dest) && readdirSync(dest).length > 0) return

  const zipPath = DEFAULT_MODEL_ZIP
  if (!existsSync(zipPath)) {
    log.warn({ zipPath }, 'default model zip not found')
    throw new Error('model zip not found')
  }

  const stage = `${dest}.part-${process.pid}-${Date.now()}`
  try {
    mkdirSync(stage, { recursive: true })
    unzipFile(zipPath, stage)
    if (existsSync(dest)) rmSync(dest, { recursive: true, force: true })
    renameSync(stage, dest)
  } catch (e) {
    rmSync(stage, { recursive: true, force: true })
    throw e
  }
}
