import { mkdir, readFile, writeFile, readdir, stat, access, rename } from "node:fs/promises";
import { join } from "node:path";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import type { Persona } from "@/config/schemas.js";
import { getLuckyDir } from "@/config/index.js";

export const DEFAULT_PERSONA: Persona = {
  id: "lucky",
  name: "LUCKY",
  live2d_model: "lucky/model",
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
    lipSyncParam: "ParamMouthOpenY",
  },
};
import { getSession } from "../session/sessions.js";
import createLogger from "@/utils/logger.js";

const log = createLogger("persona");
const CHARS_DIR = join(getLuckyDir(), "characters");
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
  const luckyDir = join(CHARS_DIR, "lucky");
  await mkdir(luckyDir, { recursive: true });
  const p = join(luckyDir, "persona.json");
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
  const target = join(dir, "persona.json");
  const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmp, JSON.stringify(persona, null, 2));
  await rename(tmp, target);
  invalidatePersonaCache();
}

// Mtime-keyed cache of every persona.json in CHARS_DIR. `listPersonas` is
// called on every LLM turn (via getPersona → buildPersonaPrompt) and was
// walking the directory + re-parsing each file every time. Cache invalidates
// on directory mtime change OR on writePersona. Bounded by the number of
// personas on disk (typically 1-3).
let personasCache: { mtimeMs: number; entries: Persona[] } | null = null;

export async function listPersonas(): Promise<Persona[]> {
  await ensureDir();
  try {
    const dirStat = await stat(CHARS_DIR);
    if (personasCache && personasCache.mtimeMs === dirStat.mtimeMs) {
      return personasCache.entries;
    }
    const dirs = await readdir(CHARS_DIR, { withFileTypes: true });
    const out: Persona[] = [];
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const p = join(CHARS_DIR, d.name, "persona.json");
      if (!(await pathExists(p))) continue;
      try { out.push({ ...JSON.parse(await readFile(p, "utf-8")), id: d.name }); } catch {}
    }
    personasCache = { mtimeMs: dirStat.mtimeMs, entries: out };
    return out;
  } catch { return []; }
}

function invalidatePersonaCache(): void { personasCache = null; }

export async function getPersona(id: string): Promise<Persona | undefined> {
  // The default "lucky" persona is lazy-seeded the first time anyone asks
  // for it. Without this hook, a fresh install would surface DEFAULT_PERSONA
  // in-memory only (writePersona / setSessionPersona would crash on no
  // directory) and persona switching would silently no-op.
  if (id === "lucky") await ensureDefaultPersona();
  return (await listPersonas()).find(p => p.id === id);
}

export async function getActivePersona(): Promise<Persona> {
  if (activeCharId) return (await getPersona(activeCharId)) || DEFAULT_PERSONA;
  return DEFAULT_PERSONA;
}

export async function setActivePersona(id: string): Promise<boolean> {
  const c = await getPersona(id);
  if (!c) { log.warn(`Persona "${id}" not found`); return false; }
  activeCharId = id; return true;
}

async function ensureDir(): Promise<void> {
  await mkdir(CHARS_DIR, { recursive: true });
}

async function pathExists(p: string): Promise<boolean> {
  try { await access(p); return true; } catch { return false; }
}

export async function setSessionPersona(sid: string, pid: string): Promise<boolean> {
  if (!(await getPersona(pid))) return false;
  const s = await getSession(sid);
  if (!s) return false;
  s.config.persona = pid;
  // Persist both the per-session binding (session.json — the source
  // of truth for getSessionPersona) and the top-level personas list
  // in config.json. Without both, the next read can return a stale
  // persona after a restart.
  try {
    await writeFile(
      join(getLuckyDir(), "sessions", sid, "session.json"),
      JSON.stringify(s.config, null, 2),
    );
  } catch (e) {
    log.warn(`setSessionPersona: session.json write failed for ${sid}: ${(e as Error).message}`);
    return false;
  }
  const { loadConfig, writeConfig, reloadConfig } = await import("@/config/index.js");
  const cfg = loadConfig();
  const list = cfg.personas?.filter((p) => p.sessionId !== sid) ?? [];
  list.push({ sessionId: sid, name: pid });
  cfg.personas = list;
  writeConfig(cfg);
  reloadConfig();
  return true;
}

export async function getSessionPersona(sid: string): Promise<Persona> {
  const s = await getSession(sid);
  const id = s?.config?.persona || activeCharId;
  return id ? ((await getPersona(id)) || DEFAULT_PERSONA) : DEFAULT_PERSONA;
}

const template = SystemMessagePromptTemplate.fromTemplate(
  `<persona>
You are roleplaying as: {name}
{character}
{traits}
{voice}
Always stay in character.
</persona>`
);

export async function buildPersonaPrompt(personaId?: string, sessionId?: string): Promise<string> {
  const persona = personaId
    ? (await getPersona(personaId)) || DEFAULT_PERSONA
    : sessionId ? await getSessionPersona(sessionId) : await getActivePersona();

  if (!persona) return "";

  const msg = await template.format({
    name: persona.name,
    character: persona.character ? `## Character\n${persona.character}` : "",
    traits: persona.traits?.length ? `## Personality Traits\n${persona.traits.map((t: string) => `- ${t}`).join("\n")}` : "",
    voice: persona.voice ? `## Voice\n${persona.voice}` : "",
  });
  return msg.content as string;
}
