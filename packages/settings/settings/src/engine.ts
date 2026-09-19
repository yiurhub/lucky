/** Pure config-engine helpers — architecture port of `hermes_cli/config.py`.
 *  No filesystem-state coupling, no I/O except the atomic-write / corrupt-backup
 *  primitives at the bottom. Everything else is a pure transformation so the
 *  loader (`index.ts`) composes them and stays readable. Paths are encoded as
 *  control-char-joined strings (SEP) so they can live in a `Set` — array
 *  identity would break membership checks. */
import {
  writeFileSync,
  renameSync,
  openSync,
  fsyncSync,
  closeSync,
  existsSync,
  statSync,
  copyFileSync,
  rmSync,
  readdirSync,
} from 'fs'
import { dirname, join, basename } from 'path'

type Plain = Record<string, unknown>

const ENV_REF_RE = /\$\{([^}]+)\}/g
const ENV_REF_TEST = /\$\{[^}]+\}/
/** Path separator for the strip/preserve sets — SOH (\x01), a control char that
 *  can't appear in a JSON object key, so ["a","b"] never collides with ["ab"].
 *  Built via fromCharCode to keep the source free of invisible bytes. */
const SEP = String.fromCharCode(1)
const joinPath = (p: readonly string[]): string => p.join(SEP)

/** Deep clone for JSON-shaped values (config carries no Dates/functions). */
function clone<T>(v: T): T {
  return v === undefined ? (undefined as T) : (JSON.parse(JSON.stringify(v)) as T)
}

/** Value equality over JSON-shaped data — the Python `==` analogue used by the
 *  default-strip pass. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b
  const aArr = Array.isArray(a),
    bArr = Array.isArray(b)
  if (aArr || bArr) {
    return (
      aArr &&
      bArr &&
      (a as unknown[]).length === (b as unknown[]).length &&
      (a as unknown[]).every((v, i) => deepEqual(v, (b as unknown[])[i]))
    )
  }
  const ak = Object.keys(a),
    bk = Object.keys(b)
  return ak.length === bk.length && ak.every(k => deepEqual((a as Plain)[k], (b as Plain)[k]))
}

/** Recursive deep merge — port of hermes `_deep_merge` (config.py:6264).
 *  `overlay` wins; both-object recurses (so overriding `tts.primary` keeps
 *  the default `model.primary` intact); a `null` overlay of an object base is
 *  ignored (an empty JSON section parses to null — don't let it clobber the
 *  default object); `undefined` keys are skipped. */
export function deepMerge<T extends Plain>(base: T, overlay: Partial<T>): T {
  const out: Plain = { ...base }
  for (const key of Object.keys(overlay)) {
    const ov = (overlay as Plain)[key]
    if (ov === undefined) continue
    const bv = out[key]
    const ovObj = ov !== null && typeof ov === 'object' && !Array.isArray(ov)
    const bvObj = bv !== null && typeof bv === 'object' && !Array.isArray(bv)
    if (ovObj && bvObj) out[key] = deepMerge(bv as Plain, ov as Plain)
    else if (ov === null && bvObj) continue
    else out[key] = ov
  }
  return out as T
}

/** Recursively expand `${VAR}` in string values against `env` (config.py:6315).
 *  Unresolved references are kept verbatim so callers can detect them. */
export function expandEnvVars<T>(obj: T, env: Record<string, string | undefined> = process.env): T {
  if (typeof obj === 'string') {
    return obj.replace(ENV_REF_RE, (m, name: string) => {
      const v = env[name]
      return v === undefined ? m : v
    }) as unknown as T
  }
  if (Array.isArray(obj)) return (obj as unknown[]).map(x => expandEnvVars(x, env)) as unknown as T
  if (obj !== null && typeof obj === 'object') {
    const out: Plain = {}
    for (const k of Object.keys(obj)) out[k] = expandEnvVars((obj as Plain)[k], env)
    return out as unknown as T
  }
  return obj
}

/** Map every `${VAR}` referenced in the tree to its current process.env value
 *  (config.py:6335). Stored with the cached config so a cache hit can detect
 *  that the expansion was made against a *different* environment (late `.env`
 *  load, in-process key rotation) — mtime/size alone can't see either. */
export function envRefSnapshot(
  obj: unknown,
  snap: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  if (typeof obj === 'string') {
    for (const m of obj.matchAll(ENV_REF_RE)) snap[m[1]] = process.env[m[1]]
  } else if (Array.isArray(obj)) {
    for (const x of obj) envRefSnapshot(x, snap)
  } else if (obj !== null && typeof obj === 'object') {
    for (const k of Object.keys(obj)) envRefSnapshot((obj as Plain)[k], snap)
  }
  return snap
}

/** Leaves explicitly present in a raw (un-normalised, un-expanded) config
 *  (config.py:6439). Used by `writeConfig` to build the preserve set so only
 *  user-authored keys survive the default-strip pass. */
export function explicitConfigPaths(
  config: unknown,
  acc = new Set<string>(),
  prefix: readonly string[] = [],
): Set<string> {
  if (config !== null && typeof config === 'object' && !Array.isArray(config)) {
    for (const k of Object.keys(config)) explicitConfigPaths((config as Plain)[k], acc, [...prefix, k])
  } else if (prefix.length) {
    acc.add(joinPath(prefix))
  }
  return acc
}

/** Strip keys whose values equal `defaults` (config.py:6464). Paths in
 *  `preserve` are always kept (user-authored even when they equal a default).
 *  Nested dicts that collapse entirely are removed so default-only subtrees
 *  never bloat the file. The caller must seed `preserve` with `configVersion`. */
export function stripDefaultValues(config: Plain, defaults: Plain, preserve: Set<string>): Plain {
  const strip = (value: unknown, def: unknown, path: readonly string[]): unknown => {
    if (preserve.has(joinPath(path))) return clone(value)
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) {
      const defObj = def !== null && typeof def === 'object' && !Array.isArray(def) ? (def as Plain) : {}
      const out: Plain = {}
      for (const k of Object.keys(value)) {
        const s = strip((value as Plain)[k], defObj[k], [...path, k])
        if (s !== undefined) out[k] = s
      }
      return Object.keys(out).length ? out : undefined
    }
    return deepEqual(value, def) ? undefined : clone(value)
  }
  const result: Plain = {}
  for (const k of Object.keys(config)) {
    const s = strip(config[k], defaults[k], [k])
    if (s !== undefined) result[k] = s
  }
  return result
}

/** Restore raw `${VAR}` templates where the value is still equivalent
 *  (config.py:6375). `loadConfig` expands refs for runtime use; when a caller
 *  later persists after editing an unrelated setting, this swaps the value
 *  back to the on-disk template so an expanded plaintext secret is never
 *  written. Lists match positionally (lucky has no name-keyed env-ref lists). */
export function preserveEnvRefTemplates(current: unknown, raw: unknown, loadedExpanded?: unknown): unknown {
  if (typeof current === 'string') {
    if (typeof raw === 'string' && ENV_REF_TEST.test(raw)) {
      if (current === raw) return raw
      if (loadedExpanded !== undefined && current === loadedExpanded) return raw
      if (expandEnvVars(raw) === current) return raw
    }
    return current
  }
  if (Array.isArray(current)) {
    if (!Array.isArray(raw)) return current
    const exp = Array.isArray(loadedExpanded) ? (loadedExpanded as unknown[]) : []
    return (current as unknown[]).map((v, i) => preserveEnvRefTemplates(v, (raw as unknown[])[i], exp[i]))
  }
  if (current !== null && typeof current === 'object') {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return current
    const cur = current as Plain,
      rw = raw as Plain,
      exp = loadedExpanded !== null && typeof loadedExpanded === 'object' && !Array.isArray(loadedExpanded) ? (loadedExpanded as Plain) : {}
    const out: Plain = {}
    for (const k of Object.keys(cur)) {
      out[k] = preserveEnvRefTemplates(cur[k], rw[k], exp[k])
    }
    return out
  }
  return current
}

/** Safe nested-key traversal — port of hermes `cfg_get` (config.py:6627).
 *  Returns `undefined` on a missing key or a non-object intermediate; explicit
 *  `null` is preserved (matches `dict.get` semantics). */
export function cfgGet(cfg: unknown, ...keys: string[]): unknown {
  let node: unknown = cfg
  for (const k of keys) {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) return undefined
    if (!(k in node)) return undefined
    node = (node as Plain)[k]
  }
  return node
}

/** Coerce a stored `configVersion` to a non-negative int (config.py:5181).
 *  bool→0, NaN/garbage/missing→0. */
export function coerceConfigVersion(v: unknown): number {
  if (typeof v === 'boolean') return 0
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0
}

/** Sync sleep — blocks the thread via `Atomics.wait` (no busy spin); a spinning
 *  `Date.now` loop stands in where waiting is disallowed. */
function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const end = Date.now() + ms
    while (Date.now() < end) Date.now()
  }
}

/** Atomic JSON write: write a temp file, fsync, rename over the target
 *  (config.py:6736). Windows intermittently EPERMs the rename while the dest is
 *  transiently held open (watcher/AV/indexer), so the rename retries with
 *  backoff on transient codes and falls back to copy-over, which never unlinks
 *  a locked dest. */
export function atomicWriteJson(path: string, data: unknown): void {
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
  let fd: number | undefined
  try {
    fd = openSync(tmp, 'r')
    fsyncSync(fd)
  } catch {
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {}
    }
  }
  const transient = new Set(['EPERM', 'EBUSY', 'EACCES', 'EAGAIN'])
  let err: unknown
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      renameSync(tmp, path)
      return
    } catch (e) {
      err = e
      if (attempt === 4 || !transient.has((e as NodeJS.ErrnoException | null)?.code ?? '')) break
      sleepSync(25 << attempt)
    }
  }
  try {
    copyFileSync(tmp, path)
  } catch {
    try {
      rmSync(tmp, { force: true })
    } catch {}
    throw err
  }
  try {
    rmSync(tmp, { force: true })
  } catch {}
}

/** Snapshot a corrupt config file to `<path>.corrupt.<YYYYMMDDHHMMSS>.bak`
 *  (config.py:42). Dedups by byte size so a process restart that clears the
 *  in-memory warn cache doesn't pile up duplicates. Returns the backup path,
 *  or `null` when nothing was written (absent/empty/already-backed-up/any
 *  error). Best-effort — config loading is never blocked by backup problems. */
export function backupCorruptConfig(path: string, now: number): string | null {
  try {
    if (!existsSync(path)) return null
    const st = statSync(path)
    if (st.size === 0) return null
    const dir = dirname(path)
    const base = basename(path)
    const prefix = `${base}.corrupt.`
    for (const f of readdirSync(dir)) {
      if (f.startsWith(prefix) && f.endsWith('.bak')) {
        try {
          if (statSync(join(dir, f)).size === st.size) return null
        } catch {}
      }
    }
    const ts = new Date(now)
      .toISOString()
      .replace(/[-:TZ.]/g, '')
      .slice(0, 14)
    const bak = join(dir, `${prefix}${ts}.bak`)
    copyFileSync(path, bak)
    return bak
  } catch {
    return null
  }
}
