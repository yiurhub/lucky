// Self-check for the OpenAPI document. Run from apps/server:
//   pnpm selfcheck
//
// The spec is a hand-written contract that must cover EVERY mounted route — a
// missing path is a route nobody can discover, and a stale one is a promise
// the server no longer keeps. This walks the routers the same way the server
// mounts them and fails when the two disagree in either direction.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const ROUTES = join(here, 'routes')

/** `'/'` → `''`, `'/:id'` → `'/{id}'` — the spec's own path syntax. A router
 *  mounted at the root (`'/'`) joins without doubling the slash. */
function toSpecPath(prefix: string, route: string): string {
  const tail = route === '/' ? '' : route
  return `${prefix.replace(/\/$/, '')}${tail}`.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}')
}

/** A router's own path stem is whatever it binds its sub-apps to; a route with
 *  no stem (the reference set) is mounted at the API root. */
function bindings(indexSrc: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of indexSrc.matchAll(/\.route\('([^']+)',\s*(\w+)\)/g)) out.set(m[2], m[1])
  return out
}

/** Routers `server.ts` mounts itself, at a stem only it knows — the openai
 *  surface is the one that does not go through a routes/ index. */
const SERVER_MOUNTED: Record<string, string> = { openai: '' }

/** Every method+path the route files declare, with the prefix its router
 *  mounts it under. */
function mountedRoutes(): Set<string> {
  const found = new Set<string>()
  for (const dir of readdirSync(ROUTES)) {
    let indexSrc: string
    try {
      indexSrc = readFileSync(join(ROUTES, dir, 'index.ts'), 'utf8')
    } catch {
      indexSrc = ''
    }
    // A dir `server.ts` mounts itself needs no index — its files sit at the
    // stem it mounts. Everything else reads its stem from the index.
    if (indexSrc === '' && SERVER_MOUNTED[dir] === undefined) continue
    const stems = bindings(indexSrc)
    for (const file of readdirSync(join(ROUTES, dir))) {
      if (!file.endsWith('.ts')) continue
      const src = readFileSync(join(ROUTES, dir, file), 'utf8')
      // A dir whose index DECLARES its routes (openai) is mounted at the stem
      // server.ts gave it; elsewhere the index only binds sub-apps, and a route
      // lives in the file the index imported under a name the stem map holds.
      const stem = file.replace(/\.ts$/, '')
      const importName = new RegExp('import\\s+(\\w+)\\s+from\\s+\'\\./' + stem + '\\.js\'').exec(indexSrc)?.[1]
      const prefix = file === 'index.ts'
        ? (SERVER_MOUNTED[dir] ?? '')
        : SERVER_MOUNTED[dir] ?? (importName === undefined ? undefined : stems.get(importName))
      for (const m of src.matchAll(/app\.(get|post|put|delete|patch)\('([^']*)'/g)) {
        if (prefix === undefined) continue
        // A wildcard (`/files/*`) is an open surface, and the spec documents it
        // as a prefix — compare it the same way.
        found.add(`${m[1].toUpperCase()} ${toSpecPath(prefix, m[2])}`)
      }
    }
  }
  return found
}

// Relative SOURCE import, not the package specifier: `@lucky/api-server`'s
// exports map resolves to lib/, and a stale lib would make this check pass
// against an old spec — the same trap every node-side read of a lucky
// package has.
const { openapiSpec } = await import('./openapi.ts')

/** `METHOD path` for every operation the spec declares. */
function documentedRoutes(): Set<string> {
  const out = new Set<string>()
  const paths = openapiSpec.paths as Record<string, Record<string, unknown>>
  for (const [path, ops] of Object.entries(paths)) {
    for (const method of ['get', 'post', 'put', 'delete', 'patch']) {
      if (ops[method]) out.add(`${method.toUpperCase()} ${path}`)
    }
  }
  return out
}

void test('every mounted route is documented, and the spec invents none', () => {
  const mounted = mountedRoutes()
  const documented = documentedRoutes()
  const missing = [...mounted].filter(r => !documented.has(r)).sort()
  const extra = [...documented].filter(r => !mounted.has(r)).sort()
  assert.deepEqual(missing, [], 'mounted but absent from openapi.ts')
  assert.deepEqual(extra, [], 'documented in openapi.ts but not mounted')
})

void test('every operation carries a tag, a summary and an operationId', () => {
  const paths = openapiSpec.paths as Record<string, Record<string, Record<string, unknown>>>
  const bare: string[] = []
  for (const [path, ops] of Object.entries(paths)) {
    for (const [method, op] of Object.entries(ops)) {
      const tags = op.tags as unknown[] | undefined
      if (!Array.isArray(tags) || tags.length === 0 || typeof op.summary !== 'string' || typeof op.operationId !== 'string') {
        bare.push(`${method.toUpperCase()} ${path}`)
      }
    }
  }
  assert.deepEqual(bare, [], 'operations missing tag/summary/operationId')
})

void test('every tag an operation names is declared', () => {
  const declared = new Set((openapiSpec.tags as ReadonlyArray<{ name: string }>).map(t => t.name))
  const unknown: string[] = []
  const paths = openapiSpec.paths as Record<string, Record<string, Record<string, unknown>>>
  for (const [path, ops] of Object.entries(paths)) {
    for (const op of Object.values(ops)) {
      for (const tag of (op.tags as string[] | undefined) ?? []) {
        if (!declared.has(tag)) unknown.push(`${tag} (${path})`)
      }
    }
  }
  assert.deepEqual(unknown, [], 'tags used but not declared')
})
