/** Preloaded by the backend Node process (`--import`): when the user applied a
 *  newer dsh agent layer, imports from the backend and from the staged
 *  packages resolve the overlay's copies ahead of the bundled closure. Stale
 *  or incomplete overlays (not newer than the bundled dsh version, or not
 *  matching their ready manifest) are ignored. */
import { existsSync, readFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface ActiveUpdate {
  readonly id?: unknown
  readonly version?: unknown
  readonly path?: unknown
}

interface StagedReady {
  readonly id?: unknown
  readonly version?: unknown
  readonly manifest?: unknown
}

function versionNumbers(value: string): { numbers: [number, number, number]; prerelease?: string } | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(value)
  if (match === null) return undefined
  const groups = match as unknown as readonly (string | undefined)[]
  const prerelease = groups[4]
  return {
    numbers: [Number(groups[1]), Number(groups[2]), Number(groups[3])],
    ...(prerelease === undefined ? {} : { prerelease }),
  }
}

function newer(left: string, right: string): boolean {
  const a = versionNumbers(left)
  const b = versionNumbers(right)
  if (a === undefined) return false
  if (b === undefined) return true
  for (let index = 0; index < 3; index += 1) {
    if (a.numbers[index] !== b.numbers[index]) return (a.numbers[index] ?? 0) > (b.numbers[index] ?? 0)
  }
  if (a.prerelease === undefined || b.prerelease === undefined) return a.prerelease === undefined && b.prerelease !== undefined
  const leftFields = a.prerelease.split('.') as readonly (string | undefined)[]
  const rightFields = b.prerelease.split('.') as readonly (string | undefined)[]
  for (let index = 0; index < Math.max(leftFields.length, rightFields.length); index += 1) {
    const l = leftFields[index]
    const r = rightFields[index]
    if (l === undefined) return false
    if (r === undefined) return true
    if (l === r) continue
    const ln = /^\d+$/u.test(l)
    const rn = /^\d+$/u.test(r)
    if (ln && rn) return Number(l) > Number(r)
    if (ln !== rn) return !ln
    return l > r
  }
  return false
}

/** Resolved manifest of the bundled dsh closure — the anchor every overlay
 *  third-party/non-family import falls back to so shared packages such as
 *  @deepseek-ai/cordis keep one module identity with the lucky backend. */
function bundledDshManifestPath(): string | undefined {
  try {
    return nodeModule.createRequire(import.meta.url).resolve('@deepseek-ai/dsh-base/package.json')
  } catch {
    return undefined
  }
}

function bundledDshVersion(manifestPath: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : undefined
  } catch {
    return undefined
  }
}

/** Validate the staged tree against its ready manifest: every recorded
 *  package must exist at its exact version. A legacy (manifest-less) or
 *  partial staging reads as invalid and never shadows the bundled closure. */
function overlayTreeValid(root: string, version: string): boolean {
  try {
    const ready = JSON.parse(readFileSync(join(dirname(root), 'ready.json'), 'utf8')) as StagedReady
    if (ready.id !== 'dsh' || ready.version !== version) return false
    if (ready.manifest === null || typeof ready.manifest !== 'object' || Array.isArray(ready.manifest)) return false
    const entries = Object.entries(ready.manifest as Record<string, unknown>)
    if (entries.length === 0) return false
    for (const [installPath, expected] of entries) {
      if (typeof expected !== 'string') return false
      const manifest = JSON.parse(readFileSync(join(root, ...installPath.split('/'), 'package.json'), 'utf8')) as { version?: unknown }
      if (manifest.version !== expected) return false
    }
    return true
  } catch {
    return false
  }
}

function activeOverlay(): { version: string; root: string; closureAnchor: string } | undefined {
  try {
    const manifestPath = bundledDshManifestPath()
    if (manifestPath === undefined) return undefined
    const bundled = bundledDshVersion(manifestPath)
    const active = JSON.parse(readFileSync(join(homedir(), '.lucky', 'agent-updates', 'dsh', 'active.json'), 'utf8')) as ActiveUpdate
    if (active.id !== 'dsh' || typeof active.version !== 'string' || typeof active.path !== 'string') return undefined
    if (!existsSync(join(active.path, '@deepseek-ai'))) return undefined
    if (bundled !== undefined && !newer(active.version, bundled)) return undefined
    if (!overlayTreeValid(active.path, active.version)) {
      process.stderr.write(`[lucky] agent overlay ${active.version} ignored: staged tree does not match its ready manifest\n`)
      return undefined
    }
    return { version: active.version, root: active.path, closureAnchor: pathToFileURL(manifestPath).href }
  } catch {
    return undefined
  }
}

interface ResolveContext {
  parentURL?: string
  conditions?: unknown
  [key: string]: unknown
}

type NextResolve = (specifier: string, context?: ResolveContext) => unknown
type RegisterHooks = (hooks: {
  resolve(specifier: string, context: ResolveContext, nextResolve: NextResolve): unknown
}) => void

function isBareSpecifier(specifier: string): boolean {
  return !specifier.startsWith('.')
    && !specifier.startsWith('/')
    && !specifier.startsWith('#')
    && !/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(specifier)
}

function isInsideOverlay(root: string, parentURL: string | undefined): boolean {
  if (typeof parentURL !== 'string' || !parentURL.startsWith('file:')) return false
  try {
    const target = fileURLToPath(parentURL)
    const rel = relative(root.toLowerCase(), target.toLowerCase())
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  } catch {
    return false
  }
}

const registerHooks = (nodeModule as unknown as { registerHooks?: RegisterHooks }).registerHooks
const overlay = activeOverlay()
if (overlay !== undefined && typeof registerHooks === 'function') {
  const anchor = pathToFileURL(join(overlay.root, 'lucky-agent-overlay-anchor.mjs')).href
  const overlayRoot = resolve(overlay.root)
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const inside = isInsideOverlay(overlayRoot, context.parentURL)
      // Backend imports of a staged @deepseek-ai package use the overlay copy
      // so the family (cordis included) stays one module instance.
      if (!inside && specifier.startsWith('@deepseek-ai/')) {
        const packageName = specifier.split('/').slice(0, 2).join('/')
        if (existsSync(join(overlay.root, ...packageName.split('/'), 'package.json'))) {
          return nextResolve(specifier, { ...context, parentURL: anchor })
        }
      }
      try {
        // Imports from an overlay package resolve the overlay's own staged
        // copies first (nested, then top-level node_modules).
        return nextResolve(specifier, context)
      } catch (error) {
        // The overlay stages only what the release needs beyond the bundled
        // closure; everything else resolves from the bundled closure.
        if (inside && isBareSpecifier(specifier)) {
          try {
            return nextResolve(specifier, { ...context, parentURL: overlay.closureAnchor })
          } catch {
            /* report the original resolution failure below */
          }
        }
        throw error
      }
    },
  })
}
