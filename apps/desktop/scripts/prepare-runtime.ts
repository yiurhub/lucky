/** Download and verify the upstream Node.js runtime the packaged backend runs
 *  on. Shipping it is what makes the installer self-contained: the main process
 *  spawns this binary instead of whatever `node` the user happens to have, and
 *  the backend needs a Node with `node:zlib`'s zstd support (dsh desktop's
 *  `prepare-runtime`). */

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { chmod, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import extractZip from 'extract-zip'
import { extract } from 'tar'
import { resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'

const NODE_VERSION = '24.22.3'
const BUILD_PATHS = resolveDesktopTargetBuildPaths()
const RUNTIME_ROOT = BUILD_PATHS.runtime
const DOWNLOAD_ROOT = BUILD_PATHS.downloads

type RuntimePlatform = 'darwin' | 'linux' | 'win'

/** The target's platform and architecture, from the same overrides the path
 *  resolver reads — the runtime must be built for the target, never the host. */
function target(): { platform: RuntimePlatform; arch: 'arm64' | 'x64' } {
  const rawPlatform = process.env.LUCKY_DESKTOP_TARGET_PLATFORM ?? process.env.npm_config_platform ?? process.platform
  const rawArch = process.env.LUCKY_DESKTOP_TARGET_ARCH ?? process.env.npm_config_arch ?? process.arch
  const platform = rawPlatform === 'win32' ? 'win' : rawPlatform
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win') {
    throw new Error(`desktop runtime: unsupported platform ${rawPlatform}`)
  }
  if (rawArch !== 'arm64' && rawArch !== 'x64') throw new Error(`desktop runtime: unsupported architecture ${rawArch}`)
  return { platform, arch: rawArch }
}

async function download(url: string, path: string): Promise<void> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`desktop runtime: ${url} returned HTTP ${String(response.status)}`)
  writeFileSync(path, new Uint8Array(await response.arrayBuffer()), { mode: 0o600 })
}

/** Fetch, checksum-verify and extract the pinned Node, leaving exactly one
 *  file behind: the binary the backend is spawned with. */
async function prepareNode(platform: RuntimePlatform, arch: 'arm64' | 'x64'): Promise<void> {
  const extension = platform === 'win' ? 'zip' : 'tar.gz'
  const folder = `node-v${NODE_VERSION}-${platform}-${arch}`
  const archiveName = `${folder}.${extension}`
  const releaseRoot = `https://nodejs.org/download/release/v${NODE_VERSION}`
  const archive = join(DOWNLOAD_ROOT, archiveName)
  const sums = join(DOWNLOAD_ROOT, `node-v${NODE_VERSION}-SHASUMS256.txt`)
  // The download cache is shared across targets and content-stable: the name
  // embeds version, platform and architecture.
  mkdirSync(DOWNLOAD_ROOT, { recursive: true })
  if (!existsSync(archive)) await download(`${releaseRoot}/${archiveName}`, archive)
  if (!existsSync(sums)) await download(`${releaseRoot}/SHASUMS256.txt`, sums)
  const line = (await readFile(sums, 'utf8'))
    .split(/\r?\n/u)
    .find(candidate => candidate.endsWith(`  ${archiveName}`))
  if (line === undefined) throw new Error(`desktop runtime: ${archiveName} is absent from Node.js SHASUMS256.txt`)
  const expected = line.split(/\s+/u)[0]
  const actual = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex')
  if (actual !== expected) throw new Error(`desktop runtime: checksum mismatch for ${archiveName}`)

  const extraction = BUILD_PATHS.nodeExtract
  rmSync(extraction, { recursive: true, force: true })
  mkdirSync(extraction, { recursive: true })
  if (platform === 'win') await extractZip(archive, { dir: extraction })
  else await extract({ cwd: extraction, file: archive })
  const source = join(extraction, folder, platform === 'win' ? 'node.exe' : 'bin/node')
  const destination = join(RUNTIME_ROOT, 'node', platform === 'win' ? 'node.exe' : 'node')
  mkdirSync(join(RUNTIME_ROOT, 'node'), { recursive: true })
  // A fresh write, not a copy: macOS retains invalid code-signature vnode state
  // from a tar-extracted Mach-O clone. The previous binary is removed first so
  // a re-run behaves like the first one.
  rmSync(destination, { force: true })
  await pipeline(createReadStream(source), createWriteStream(destination, { flags: 'wx' }))
  if (platform !== 'win') await chmod(destination, 0o755)

  // Prove the binary runs on this host before it is sealed into an installer —
  // skipped when the target cannot execute here.
  const hostCanExecute = platform === (process.platform === 'win32' ? 'win' : process.platform) && arch === process.arch
  if (hostCanExecute) {
    const result = spawnSync(destination, ['--version'], { encoding: 'utf8' })
    if (result.error !== undefined || result.status !== 0 || result.stdout.trim() !== `v${NODE_VERSION}`) {
      throw new Error(`desktop runtime: the extracted Node did not report v${NODE_VERSION}`)
    }
  }
  rmSync(extraction, { recursive: true, force: true })
}

const { platform, arch } = target()
await prepareNode(platform, arch)
writeFileSync(
  join(RUNTIME_ROOT, 'versions.json'),
  `${JSON.stringify({ schemaVersion: 1, node: NODE_VERSION, platform, arch }, undefined, 2)}\n`,
)
console.log(`desktop runtime staged at ${RUNTIME_ROOT}`)
