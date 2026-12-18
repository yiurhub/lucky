/** Preloaded by the backend Node process (`--import`): when the user applied a
 *  newer dsh agent layer, `@deepseek-ai/*` imports resolve from that staged
 *  overlay before the bundled backend closure. Stale overlays (not newer than
 *  the bundled dsh version) are ignored. */
import { existsSync, readFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface ActiveUpdate {
  readonly id?: unknown
  readonly version?: unknown
  readonly path?: unknown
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

function bundledDshVersion(): string | undefined {
  try {
    const nodeModules = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
    const manifest = JSON.parse(readFileSync(join(nodeModules, '@deepseek-ai', 'dsh-base', 'package.json'), 'utf8')) as { version?: unknown }
    return typeof manifest.version === 'string' ? manifest.version : undefined
  } catch {
    return undefined
  }
}

function activeOverlay(): { version: string; root: string } | undefined {
  try {
    const active = JSON.parse(readFileSync(join(homedir(), '.lucky', 'agent-updates', 'dsh', 'active.json'), 'utf8')) as ActiveUpdate
    if (active.id !== 'dsh' || typeof active.version !== 'string' || typeof active.path !== 'string') return undefined
    if (!existsSync(join(active.path, '@deepseek-ai'))) return undefined
    const bundled = bundledDshVersion()
    if (bundled !== undefined && !newer(active.version, bundled)) return undefined
    return { version: active.version, root: active.path }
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

const registerHooks = (nodeModule as unknown as { registerHooks?: RegisterHooks }).registerHooks
const overlay = activeOverlay()
if (overlay !== undefined && typeof registerHooks === 'function') {
  const anchor = pathToFileURL(join(overlay.root, 'lucky-agent-overlay-anchor.mjs')).href
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('@deepseek-ai/')) {
        const packageName = specifier.split('/').slice(0, 2).join('/')
        if (existsSync(join(overlay.root, ...packageName.split('/'), 'package.json'))) {
          return nextResolve(specifier, { ...context, parentURL: anchor })
        }
      }
      return nextResolve(specifier, context)
    },
  })
}
