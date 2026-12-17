import { errorMessage } from '@lucky/util-core/errors.js'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'fs'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { fileURLToPath } from 'url'
import { getLuckyDir } from '@lucky/home-paths'
import logger from '@lucky/util-core/logger.js'

const log = logger('live2d')

/** The default model seed, carried by this package and resolved through
 *  `import.meta.url` so the path survives the src → lib hop and deploys
 *  with the package. */
const DEFAULT_MODEL_ZIP = fileURLToPath(new URL('../seed/model.zip', import.meta.url))

/** Windows ships bsdtar at System32; it extracts zip without a shell or a
 *  third-party binary, so the unpack needs neither Git Bash nor PATH. */
function unzipFile(src: string, dest: string): void {
  const tar = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe')
  if (!existsSync(tar)) throw new Error('tar.exe not found')
  try {
    execFileSync(tar, ['-xf', src, '-C', dest], { stdio: 'pipe', windowsHide: true })
  } catch (e) {
    // A spawn failure carries the child's stderr, which says more than the
    // Error's own message; anything else falls back to the shared reader.
    const raw = typeof e === 'object' && e !== null && 'stderr' in e ? (e as { stderr?: unknown }).stderr : undefined
    const stderr = typeof raw === 'string'
      ? raw.trim()
      : raw instanceof Uint8Array ? Buffer.from(raw).toString('utf8').trim() : ''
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
