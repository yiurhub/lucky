import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))

/** Map every workspace package name to its directory so `@lucky/*` specifiers
 *  resolve to `src/` instead of the built `lib/` copy. */
function workspacePackages(): Map<string, string> {
  const dirs: string[] = []
  for (const entry of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const domain = join(root, 'packages', entry.name)
    const children = readdirSync(domain, { withFileTypes: true }).filter(c => c.isDirectory())
    if (children.length === 0) dirs.push(domain)
    else for (const child of children) dirs.push(join(domain, child.name))
  }
  for (const entry of readdirSync(join(root, 'plugins'), { withFileTypes: true })) {
    if (entry.isDirectory()) dirs.push(join(root, 'plugins', entry.name))
  }
  const packages = new Map<string, string>()
  for (const dir of dirs) {
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) continue
    const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }
    if (name?.startsWith('@lucky/')) packages.set(name, dir)
  }
  return packages
}

function sourceFile(base: string): string | undefined {
  for (const ext of ['.ts', '.tsx']) {
    if (existsSync(base + ext)) return base + ext
  }
  for (const ext of ['.ts', '.tsx']) {
    if (existsSync(join(base, `index${ext}`))) return join(base, `index${ext}`)
  }
  return undefined
}

/**
 * Source-resolution plugin shared by the test and bench configs: `@lucky/*`
 * specifiers resolve to each workspace package's `src` so tests never load a
 * stale built `lib/` (which would fork module singletons).
 */
export function luckySourcePlugin(): Plugin {
  const packages = workspacePackages()
  return {
    name: 'lucky-source',
    enforce: 'pre',
    resolveId(source) {
      if (source.startsWith('lucky/')) {
        const sub = source.slice('lucky/'.length)
        if (sub === 'package.json') return
        return sourceFile(join(root, 'apps', 'cli', 'src', sub.replace(/\.js$/, '')))
      }
      if (!source.startsWith('@lucky/')) return
      const rest = source.slice('@lucky/'.length)
      const slash = rest.indexOf('/')
      const name = slash === -1 ? rest : rest.slice(0, slash)
      const dir = packages.get(`@lucky/${name}`)
      if (dir === undefined) return
      if (slash === -1) return sourceFile(join(dir, 'src'))
      const sub = rest.slice(slash + 1)
      if (sub === 'package.json') return
      return sourceFile(join(dir, 'src', sub.replace(/\.js$/, '')))
    },
  }
}
