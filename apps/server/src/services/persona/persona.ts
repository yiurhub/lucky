import { mkdir, readFile, writeFile, readdir, stat, access, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { Persona } from '@/config/schemas.js';
import { getLuckyDir, loadConfig, writeConfig, reloadConfig } from '@/config/index.js';

export const DEFAULT_PERSONA: Persona = {
  id: 'lucky',
  name: 'LUCKY',
  live2d_model: 'lucky/model',
  live2d_config: {
    // idleMotionGroups + idleTriggerMs + lipSyncParam are runtime knobs;
    // expressions / emotionVector / clickActions live on the frontend
    // persona config and are appended by the renderer to the system
    // message on every chat call (see buildPersonaPrompt — it deliberately
    // doesn't render them; the system template's `{caller}` slot picks
    // them up).
    expressions: {},
    idleMotionGroups: [],
    clickActions: {},
    idleTriggerMs: 12_000,
    lipSyncParam: 'ParamMouthOpenY',
  },
};
import { getSession } from '../session/sessions.js';
import createLogger from '@/utils/logger.js';

const log = createLogger('persona');
const CHARS_DIR = join(getLuckyDir(), 'characters');
let activeCharId: string | null = null;

/** Ensure the built-in `lucky` persona exists on disk. Lazy: only runs
 *  when something actually asks for it (the first chat turn, or a
 *  persona-switch from a live2d user). The file is written from
 *  `DEFAULT_PERSONA` only when it doesn't already exist; any user-edited
 *  persona survives subsequent restarts. To roll a default change out,
 *  delete `~/.lucky/characters/lucky/persona.json` and let the next
 *  lookup recreate it. Other persona ids are untouched here;
 *  `writePersona` owns their lifecycle. */
export async function ensureDefaultPersona(): Promise<void> {
  const luckyDir = join(CHARS_DIR, 'lucky');
  await mkdir(luckyDir, { recursive: true });
  const p = join(luckyDir, 'persona.json');
  // Strict lazy: only seed when the file genuinely does not exist. Any
  // user-edited persona on disk — even if it's empty, even if it's the
  // same JSON we would write — is left alone. The `id` is the identity
  // ("lucky"); if the file is there it represents the user's choice and
  // we never overwrite it.
  if (await pathExists(p)) return;
  await writeFile(p, JSON.stringify(DEFAULT_PERSONA, null, 2));
  invalidatePersonaCache();
}

/** Persist a Persona to disk. Used by the persona edit tool; the
 *  caller is responsible for building a valid Persona (zod-validated at
 *  the IPC layer). Atomic write via rename so a partial failure can't
 *  corrupt the on-disk persona. */
export async function writePersona(persona: Persona): Promise<void> {
  const dir = join(CHARS_DIR, persona.id);
  await mkdir(dir, { recursive: true });
  const target = join(dir, 'persona.json');
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmp, JSON.stringify(persona, null, 2));
  await rename(tmp, target);
  invalidatePersonaCache();
}

// Cache of every persona.json in CHARS_DIR, keyed on each file's mtime.
// `listPersonas` feeds every LLM turn (getPersona → buildPersonaPrompt and
// the lucky-persona prompt section), so the key must move on an in-place
// edit too — a directory-mtime key misses it (editing a file inside a
// directory does not touch the directory's mtime on Windows). Bounded by
// the number of personas on disk (typically 1-3).
let personasCache: { key: string; entries: Persona[] } | null = null;

export async function listPersonas(): Promise<Persona[]> {
  await ensureDir();
  try {
    const dirs = (await readdir(CHARS_DIR, { withFileTypes: true })).filter((d) => d.isDirectory());
    const stats = await Promise.all(
      dirs.map((d) => stat(join(CHARS_DIR, d.name, 'persona.json')).catch(() => null))
    );
    const present = dirs
      .map((d, i) => ({ id: d.name, path: join(CHARS_DIR, d.name, 'persona.json'), mtimeMs: stats[i]?.mtimeMs }))
      .flatMap((f) => (f.mtimeMs === undefined ? [] : [f]));
    const key = present.map((f) => `${f.id}:${f.mtimeMs}`).join('|');
    if (personasCache && personasCache.key === key) return personasCache.entries;
    const parsed = await Promise.all(
      present.map(async (f): Promise<Persona | null> => {
        try {
          return { ...(JSON.parse(await readFile(f.path, 'utf-8')) as Persona), id: f.id };
        } catch {
          return null;
        }
      })
    );
    const entries = parsed.filter((p): p is Persona => p !== null);
    personasCache = { key, entries };
    return entries;
  } catch {
    return [];
  }
}

function invalidatePersonaCache(): void {
  personasCache = null;
}

export async function getPersona(id: string): Promise<Persona | undefined> {
  // The default "lucky" persona is lazy-seeded the first time anyone asks
  // for it. Without this hook, a fresh install would surface DEFAULT_PERSONA
  // in-memory only (writePersona / setSessionPersona would crash on no
  // directory) and persona switching would silently no-op.
  if (id === 'lucky') await ensureDefaultPersona();
  return (await listPersonas()).find((p) => p.id === id);
}

export async function getActivePersona(): Promise<Persona> {
  if (activeCharId) return (await getPersona(activeCharId)) || DEFAULT_PERSONA;
  return DEFAULT_PERSONA;
}

export async function setActivePersona(id: string): Promise<boolean> {
  const c = await getPersona(id);
  if (!c) {
    log.warn(`Persona "${id}" not found`);
    return false;
  }
  activeCharId = id;
  return true;
}

async function ensureDir(): Promise<void> {
  await mkdir(CHARS_DIR, { recursive: true });
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

export async function setSessionPersona(sid: string, pid: string): Promise<boolean> {
  if (!(await getPersona(pid))) return false;
  // config.json's personas map is the binding's single source of truth (the
  // dsh log cannot carry it, and no twin needs to exist for the binding to
  // apply on the session's next turn). The write alone is the success
  // signal — callers gate the session id themselves.
  const cfg = loadConfig();
  writeConfig({ ...cfg, personas: { ...(cfg.personas ?? {}), [sid]: pid } });
  reloadConfig();
  return true;
}

/** Every session → persona-id binding (config.json's personas map). The
 *  lucky-persona prompt section prewarms from this so a session's own card
 *  is rendered on its first assembly after a restart. */
export async function listPersonaBindings(): Promise<Record<string, string>> {
  return { ...(loadConfig().personas ?? {}) };
}

export async function getSessionPersona(sid: string): Promise<Persona> {
  const bound = loadConfig().personas?.[sid];
  if (bound) return (await getPersona(bound)) || DEFAULT_PERSONA;
  const s = await getSession(sid);
  // Unbound sessions (dsh-native, or lucky sessions never switched) resolve
  // to the on-disk default persona — the same card a session explicitly
  // bound to `lucky` gets, so restarts and new agents stay consistent.
  const id = s?.config?.persona || activeCharId || 'lucky';
  return (await getPersona(id)) || DEFAULT_PERSONA;
}

/** Render one persona as the `<persona>` system-prompt block. */
export async function buildPersonaPrompt(personaId?: string, sessionId?: string): Promise<string> {
  const persona = personaId
    ? (await getPersona(personaId)) || DEFAULT_PERSONA
    : sessionId
      ? await getSessionPersona(sessionId)
      : await getActivePersona();

  if (!persona) return '';

  const nl: string = String.fromCharCode(10);
  const parts = [
    `You are roleplaying as: ${persona.name}`,
    persona.character ? `## Character${nl}${persona.character}` : '',
    persona.traits?.length ? `## Personality Traits${nl}${persona.traits.map((t: string) => `- ${t}`).join(nl)}` : '',
    persona.voice ? `## Voice${nl}${persona.voice}` : '',
    'Always stay in character.',
  ].filter(Boolean);
  return `<persona>${nl}${parts.join(nl)}${nl}</persona>`;
}
