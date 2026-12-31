import { copyFile, mkdir, readFile, readdir, stat, access } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Persona } from '@lucky/settings'
import { getLuckyDir } from '@lucky/home-paths'
import { loadConfig, writeConfig, reloadConfig } from '@lucky/settings/store.js'
import { atomicWriteJson } from '@lucky/settings/engine.js'
import { dispatch, EVENTS } from '@lucky/events'
import { getAgentContext } from '@lucky/agent-runtime'
import { startPersonaWatch } from './watch.js'

const CHARS_DIR = join(getLuckyDir(), 'characters')
const DEFAULT_AVATAR_FILE = 'avatar.png'
/** Resolves from both `src/index.ts` and the built `lib/index.js`. */
const DEFAULT_AVATAR_ASSET = fileURLToPath(new URL('../assets/default-avatar.png', import.meta.url))
/** Model id the old bundled seed bound the default persona to. */
const LEGACY_DEFAULT_MODEL_ID = 'lucky/model'

export const DEFAULT_PERSONA: Persona = {
  id: 'lucky',
  name: 'LUCKY',
  // Which engine voice this character is spoken with (`voice` above is the
  // `## Voice` style block the model reads, not an engine id — filling it with
  // one would have the character describe itself as a speech-synthesis model).
  // A card with no `ttsVoice` is spoken in its engine's own default.
  ttsVoice: 'zh-CN-XiaoxiaoNeural',
  avatar: DEFAULT_AVATAR_FILE,
  live2d_config: {
    // expressions / emotionVector / clickActions belong to the frontend
    // persona config — the renderer owns them at runtime and the
    // lucky-persona prompt section carries the character card.
    expressions: {},
    idleMotionGroups: [],
    clickActions: {},
    idleTriggerMs: 12_000,
    lipSyncParam: 'ParamMouthOpenY',
  },
}

/** The persona field of one session record, through the engine's console
 *  seam. Undefined while the engine is down — the disk default answers then. */
async function sessionPersonaId(sid: string): Promise<string | undefined> {
  try {
    const record = await (await getAgentContext()).sessionConsole.get(sid) as { config?: { persona?: string } } | null
    return record?.config?.persona
  } catch {
    return undefined
  }
}

/** Copy the bundled pixel avatar into a character directory. */
async function seedDefaultAvatar(dir: string): Promise<void> {
  await copyFile(DEFAULT_AVATAR_ASSET, join(dir, DEFAULT_AVATAR_FILE))
}

/** Ensure the built-in `lucky` persona exists on disk with its seeded pixel
 *  avatar. Lazy: only runs when something actually asks for it (the first chat
 *  turn, or the persona panel). The file is written from `DEFAULT_PERSONA`
 *  only when it doesn't already exist; an existing persona keeps user edits,
 *  gets the bundled pixel avatar when no avatar was explicitly set (or the
 *  avatar file is missing), and drops the removed bundled `live2d_model`
 *  binding. To roll a default change out, delete
 *  `~/.lucky/characters/lucky/persona.json` and let the next lookup recreate
 *  it. Other persona ids are untouched here; `writePersona` owns their
 *  lifecycle. */
let defaultPersonaInFlight: Promise<void> | null = null

export async function ensureDefaultPersona(): Promise<void> {
  if (defaultPersonaInFlight !== null) return defaultPersonaInFlight
  const work = (async () => {
    const dir = join(CHARS_DIR, 'lucky')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'persona.json')
    const avatarPath = join(dir, DEFAULT_AVATAR_FILE)
    // Strict lazy: only seed when the file genuinely does not exist. Any
    // user-edited persona on disk — even if it's empty, even if it's the
    // same JSON we would write — is left alone. The `id` is the identity
    // ("lucky"); if the file is there it represents the user's choice and
    // we never overwrite it.
    if (!(await pathExists(file))) {
      atomicWriteJson(file, DEFAULT_PERSONA)
      await seedDefaultAvatar(dir)
      invalidatePersonaCache()
      return
    }
    let existing: Persona
    try {
      const parsed = JSON.parse(await readFile(file, 'utf-8')) as unknown
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
      existing = parsed as Persona
    } catch {
      return
    }
    let changed = false
    // No avatar field means the legacy default (its avatar.png, if any, was an
    // automatic frame grab): install the bundled pixel avatar and record it.
    // An explicit avatar field (for example 'avatar.png' saved through the
    // editor) owns the image and is never overwritten.
    if (!existing.avatar) {
      await seedDefaultAvatar(dir)
      existing.avatar = DEFAULT_AVATAR_FILE
      changed = true
    } else if (existing.avatar === DEFAULT_AVATAR_FILE && !(await pathExists(avatarPath))) {
      await seedDefaultAvatar(dir)
    }
    if (existing.live2d_model === LEGACY_DEFAULT_MODEL_ID) {
      delete existing.live2d_model
      changed = true
    }
    if (changed) {
      atomicWriteJson(file, existing)
      invalidatePersonaCache()
    }
  })()
  defaultPersonaInFlight = work
  try {
    await work
  } finally {
    if (defaultPersonaInFlight === work) defaultPersonaInFlight = null
  }
}

/** Persist a Persona to disk. Used by the persona edit tool; the caller is
 *  responsible for building a valid Persona (zod-validated at the IPC layer).
 *  The write rides the shared atomic writer, whose rename retry is what
 *  survives the transient Windows lock a bare rename dies on. */
export async function writePersona(persona: Persona): Promise<void> {
  if (!persona.id || persona.id === '.' || persona.id === '..' || /[\\/:\x00-\x1f]/.test(persona.id)
    || persona.id !== persona.id.trim() || persona.id.endsWith('.')) {
    throw new Error(`invalid persona id "${persona.id}"`)
  }
  const dir = join(CHARS_DIR, persona.id)
  await mkdir(dir, { recursive: true })
  atomicWriteJson(join(dir, 'persona.json'), persona)
  invalidatePersonaCache()
  dispatch(EVENTS.PERSONAS_CHANGED)
}

// Cache of every persona.json in CHARS_DIR, keyed on each file's mtime.
// `listPersonas` feeds every LLM turn (the lucky-persona prompt section
// resolves its card through it), so the key must move on an in-place
// edit too — a directory-mtime key misses it (editing a file inside a
// directory does not touch the directory's mtime on Windows). Bounded by
// the number of personas on disk (typically 1-3).
let personasCache: { key: string; entries: Persona[] } | null = null

let personasInFlight: Promise<Persona[]> | null = null

async function loadPersonas(): Promise<Persona[]> {
  await ensureDir()
  try {
    const dirs = (await readdir(CHARS_DIR, { withFileTypes: true })).filter(d => d.isDirectory())
    const stats = await Promise.all(dirs.map(d => stat(join(CHARS_DIR, d.name, 'persona.json')).catch(() => null)))
    const present = dirs
      .map((d, i) => ({ id: d.name, path: join(CHARS_DIR, d.name, 'persona.json'), mtimeMs: stats[i]?.mtimeMs }))
      .flatMap(f => (f.mtimeMs === undefined ? [] : [f]))
    const key = present.map(f => `${f.id}:${f.mtimeMs}`).join('|')
    if (personasCache && personasCache.key === key) return personasCache.entries
    const parsed = await Promise.all(
      present.map(async (f): Promise<Persona | null> => {
        try {
          return { ...(JSON.parse(await readFile(f.path, 'utf-8')) as Persona), id: f.id }
        } catch {
          return null
        }
      }),
    )
    const entries = parsed.filter((p): p is Persona => p !== null)
    personasCache = { key, entries }
    return entries
  } catch {
    return []
  }
}

export async function listPersonas(): Promise<Persona[]> {
  if (personasInFlight !== null) return personasInFlight
  const work = loadPersonas()
  personasInFlight = work
  try {
    return await work
  } finally {
    if (personasInFlight === work) personasInFlight = null
  }
}

/** Drop the cached persona list. The watcher calls this for an edit that never
 *  went through `writePersona` — a hand edit, or an agent's tool call landing
 *  from the dsh side. */
export function invalidatePersonaCache(): void {
  personasCache = null
}

export async function getPersona(id: string): Promise<Persona | undefined> {
  // The default "lucky" persona is lazy-seeded the first time anyone asks
  // for it. Without this hook, a fresh install would surface DEFAULT_PERSONA
  // in-memory only (writePersona / setSessionPersona would crash on no
  // directory) and persona switching would silently no-op.
  if (id === 'lucky') await ensureDefaultPersona()
  return (await listPersonas()).find(p => p.id === id)
}

async function ensureDir(): Promise<void> {
  await mkdir(CHARS_DIR, { recursive: true })
  // The watcher needs the directory to exist, and the boot path deliberately
  // writes nothing before a persona is asked for — so it comes up here.
  startPersonaWatch()
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

export async function setSessionPersona(sid: string, pid: string): Promise<boolean> {
  if (!(await getPersona(pid))) return false
  // config.json's personas map is the binding's single source of truth (the
  // dsh log cannot carry it, and no twin needs to exist for the binding to
  // apply on the session's next turn). The write alone is the success
  // signal — callers gate the session id themselves.
  const cfg = loadConfig()
  writeConfig({ ...cfg, personas: { ...(cfg.personas ?? {}), [sid]: pid } })
  reloadConfig()
  // The binding is lucky's own store, so the session-list redraw rides lucky's
  // own bus event — the same one every dsh-side session change uses.
  dispatch(EVENTS.SESSION_META_CHANGED, { sessionId: sid })
  // The binding lives in config.json; the file watcher would announce it a
  // couple of seconds later. Announce it now so every window switches the
  // character on the same beat as the click.
  dispatch(EVENTS.CONFIG_CHANGED)
  return true
}

/** Every session → persona-id binding (config.json's personas map). The
 *  lucky-persona prompt section prewarms from this so a session's own card
 *  is rendered on its first assembly after a restart. */
export function listPersonaBindings(): Promise<Record<string, string>> {
  return Promise.resolve({ ...(loadConfig().personas ?? {}) })
}

export async function getSessionPersona(sid: string): Promise<Persona> {
  const bound = loadConfig().personas?.[sid]
  if (bound) return (await getPersona(bound)) || DEFAULT_PERSONA
  // Unbound sessions (dsh-native, or lucky sessions never switched) resolve
  // to the on-disk default persona — the same card a session explicitly
  // bound to `lucky` gets, so restarts and new agents stay consistent.
  const id = (await sessionPersonaId(sid)) || 'lucky'
  return (await getPersona(id)) || DEFAULT_PERSONA
}

/** The `.id` of {@link getSessionPersona} for a whole session list: one
 *  config read, one concurrent session-record read, one persona scan. */
export async function getSessionPersonaIds(
  ids: readonly string[],
  bindings: Readonly<Record<string, string | undefined>> = loadConfig().personas ?? {},
): Promise<string[]> {
  if (ids.length === 0) return []
  let recordPersonas: Array<string | undefined> | undefined
  if (ids.some(sid => !bindings[sid])) {
    try {
      const svc = (await getAgentContext()).sessionConsole
      recordPersonas = await Promise.all(ids.map(async (sid) => {
        if (bindings[sid]) return undefined
        try {
          const record = await svc.get(sid) as { config?: { persona?: string } } | null
          return record?.config?.persona
        } catch {
          return undefined
        }
      }))
    } catch {
      recordPersonas = undefined
    }
  }
  const requested = ids.map((sid, i) => {
    const bound = bindings[sid]
    if (bound) return bound
    return recordPersonas?.[i] || 'lucky'
  })
  if (requested.some(id => id === 'lucky')) await ensureDefaultPersona()
  const present = new Set((await listPersonas()).map(p => p.id))
  return requested.map(id => (present.has(id) ? id : DEFAULT_PERSONA.id))
}
