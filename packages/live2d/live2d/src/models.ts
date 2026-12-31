/** Live2D model resolution — the on-disk model tree under `~/.lucky/live2d/`.
 *
 *  One resolver for both hosts: a model is a directory holding a Cubism
 *  manifest, `live2d_model` on the persona names it, and the files are served
 *  over HTTP so the stage loads the same URL wherever it runs. */
import { mkdirSync, watch, type FSWatcher } from 'node:fs'
import { readFile, readdir, access, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'
import { MODEL_GLOBS, MODEL_SKIP_DIRS } from '@lucky/contracts/app-config.js'
import type { Live2DModelResources } from '@lucky/contracts/types.js'

export { personaHasLive2dModel, personaModelId } from './persona-model.js'

const LIVE2D_DIR = join(getLuckyDir(), 'live2d')

const MODEL3_RE = new RegExp(
  '^' + MODEL_GLOBS[0].replace(/\./gu, '\\.').replace(/\*/gu, '[^/]+') + '$',
  'i',
)

/** The manifest's path relative to `rootDir`, or null when the tree holds none.
 *  Depth-first, so a model's own manifest wins over a nested one. */
async function findModelInRoot(rootDir: string): Promise<string | null> {
  try {
    await access(rootDir)
  } catch {
    return null
  }
  return walk(rootDir, rootDir)
}

async function walk(rootDir: string, currentDir: string): Promise<string | null> {
  let entries
  try {
    entries = await readdir(currentDir, { withFileTypes: true })
  } catch {
    return null
  }
  for (const e of entries) {
    if (e.isFile() && MODEL3_RE.test(e.name)) {
      return relative(rootDir, join(currentDir, e.name)).split(sep).join('/')
    }
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue
    if (MODEL_SKIP_DIRS.includes(e.name) || e.name.startsWith('.')) continue
    const found = await walk(rootDir, join(currentDir, e.name))
    if (found) return found
  }
  return null
}

/** The directory a `live2d_model` value names, resolved inside the model root.
 *  Rejects anything that escapes it — the value comes from a persona file. */
function modelRoot(value: string): string | null {
  const root = join(LIVE2D_DIR, value)
  // `join` already collapses `..`, so containment is the root plus a separator —
  // a bare prefix would let a sibling sharing it (`live2d-backup`) through.
  return root === LIVE2D_DIR || root.startsWith(LIVE2D_DIR + sep) ? root : null
}

/** The manifest a `live2d_model` value resolves to, relative to the model root. */
const manifestMemo = new Map<string, { mtimeMs: number; manifest: string | null }>()

export async function resolveModel(id: string): Promise<string | null> {
  if (!id) return null
  const root = modelRoot(id)
  if (root === null) return null
  // Every asset request resolves the model id; walking the tree each time is
  // pure waste. The directory mtime is the cheap invalidation signal.
  const mtimeMs = await stat(root).then(s => s.mtimeMs).catch(() => null)
  if (mtimeMs === null) return null
  const hit = manifestMemo.get(id)
  if (hit && hit.mtimeMs === mtimeMs) return hit.manifest
  const manifest = await findModelInRoot(root)
  manifestMemo.set(id, { mtimeMs, manifest })
  return manifest
}

/** Every installed model — a directory holding a manifest, named relative to
 *  the model root with forward slashes (the form `live2d_model` stores).
 *  Cached by the root directory's mtime: a full recursive walk of a model
 *  tree takes seconds and the tree only changes when a model dir is added. */
let listCache: { key: string; value: Array<{ id: string; name: string }> } | undefined
export async function listModels(): Promise<Array<{ id: string; name: string }>> {
  const key = await stat(LIVE2D_DIR).then(s => `${s.mtimeMs}:${s.ctimeMs}`).catch(() => null)
  if (key !== null && listCache?.key === key) return listCache.value
  const out: Array<{ id: string; name: string }> = []
  const walkDirs = async (dir: string, rel: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    // An empty `rel` is the model root itself — not a binding; a persona with
    // no `live2d_model` resolves against its own id instead.
    if (rel && entries.some(e => e.isFile() && MODEL3_RE.test(e.name))) out.push({ id: rel, name: rel })
    for (const e of entries) {
      if (!e.isDirectory() || MODEL_SKIP_DIRS.includes(e.name) || e.name.startsWith('.')) continue
      await walkDirs(join(dir, e.name), rel ? `${rel}/${e.name}` : e.name)
    }
  }
  await walkDirs(LIVE2D_DIR, '')
  if (key !== null) listCache = { key, value: out }
  return out
}

/** Drop the cached listing so the next `listModels` walks the tree again — a
 *  manifest removed inside a nested model directory leaves the root's mtime
 *  (the cache key) untouched. */
export function invalidateModelList(): void {
  listCache = undefined
}

/** Watch the model tree for installed-model changes and invoke `onChange`
 *  once a burst of filesystem events settles. The tree is created if absent so
 *  a model landing later is still observed. Returns the stop function, or null
 *  when the tree cannot be watched. */
export function watchModelTree(onChange: () => void): (() => void) | null {
  let watcher: FSWatcher
  let timer: NodeJS.Timeout | null = null
  try {
    mkdirSync(LIVE2D_DIR, { recursive: true })
    watcher = watch(LIVE2D_DIR, { recursive: true, persistent: false }, () => {
      invalidateModelList()
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        onChange()
      }, 200)
      timer.unref()
    })
  } catch {
    return null
  }
  watcher.on('error', () => { watcher.close() })
  return () => {
    if (timer !== null) clearTimeout(timer)
    watcher.close()
  }
}

/** Read one file out of a model directory. `rel` is relative to the model root
 *  and may not escape it. */
export async function readModelFile(id: string, rel: string): Promise<Buffer | null> {
  const root = modelRoot(id)
  if (root === null) return null
  const target = join(root, rel)
  if (!target.startsWith(root + sep) && target !== root) return null
  return readFile(target).catch(() => null)
}

interface Model3Json {
  FileReferences?: {
    DisplayInfo?: string
    Expressions?: Array<{ Name?: string; File?: string }>
    Motions?: Record<string, Array<{ File?: string }>>
  }
}

/** Loose `*.exp3.json` / `*.motion3.json` files dropped beside the manifest.
 *  The FileReferences keys are optional, so a model packaged without them would
 *  otherwise look empty to the action panel — scan the folder as a fallback. */
async function listLooseFiles(modelDir: string, suffix: string): Promise<string[]> {
  try {
    const entries = await readdir(modelDir, { withFileTypes: true })
    const re = new RegExp(suffix.replace(/\./gu, '\\.') + '$', 'i')
    return entries
      .filter(e => e.isFile() && re.test(e.name))
      .map(e => e.name)
      .sort()
  } catch {
    return []
  }
}

/** Cached vocabulary per model id, keyed by its directory's mtime. */
const resourcesMemo = new Map<string, { key: string; value: Live2DModelResources }>()

/** The motions, expressions and parts a model exposes — the action panel's and
 *  the flyout's vocabulary. */
export async function modelResources(id: string): Promise<Live2DModelResources> {
  const empty: Live2DModelResources = { motions: [], expressions: [], parts: [] }
  const manifest = await resolveModel(id)
  if (manifest === null) return empty
  const modelDir = dirname(join(LIVE2D_DIR, id, manifest))
  const key = await stat(modelDir).then(s => `${manifest}:${s.mtimeMs}`).catch(() => manifest)
  const cached = resourcesMemo.get(id)
  if (cached?.key === key) return cached.value
  let json: Model3Json
  try {
    json = JSON.parse(await readFile(join(LIVE2D_DIR, id, manifest), 'utf-8')) as Model3Json
  } catch {
    return empty
  }
  const refs = json.FileReferences
  let motions = Object.entries(refs?.Motions ?? {}).flatMap(([group, items]) =>
    items.map((motion, index) => ({
      group,
      index,
      label: group || motion.File?.replace(/\.motion3\.json$/iu, '') || `motion ${String(index + 1)}`,
    })),
  )
  let expressions = (refs?.Expressions ?? [])
    .map(expression => ({
      name: expression.Name || expression.File?.replace(/\.exp3\.json$/iu, '') || '',
      file: expression.File || '',
    }))
    .filter(expression => expression.name.length > 0 && expression.file.length > 0)
  if (motions.length === 0) {
    const files = await listLooseFiles(modelDir, '.motion3.json')
    motions = files.map((file, index) => ({ group: '', index, label: file.replace(/\.motion3\.json$/iu, '') }))
  }
  if (expressions.length === 0) {
    const files = await listLooseFiles(modelDir, '.exp3.json')
    expressions = files.map(file => ({ name: file.replace(/\.exp3\.json$/iu, ''), file }))
  }
  let parts: Array<{ id: string; name?: string }> = []
  if (refs?.DisplayInfo) {
    try {
      const displayDir = resolve(modelDir)
      const displayPath = resolve(displayDir, refs.DisplayInfo)
      if (displayPath !== displayDir && !displayPath.startsWith(displayDir + sep)) throw new Error('display info escapes model dir')
      const display = JSON.parse(await readFile(displayPath, 'utf-8')) as {
        Parts?: Array<{ Id?: string; Name?: string }>
      }
      parts = (display.Parts ?? [])
        .filter((part): part is { Id: string; Name?: string } => typeof part.Id === 'string' && part.Id.length > 0)
        .map(part => ({ id: part.Id, ...(part.Name ? { name: part.Name } : {}) }))
    } catch {
      /* optional display info */
    }
  }
  const value = { motions, expressions, parts }
  resourcesMemo.set(id, { key, value })
  return value
}
