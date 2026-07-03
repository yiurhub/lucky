import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "fs";
import { join } from "path";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import type { Persona } from "@/config/schemas.js";
import { getLuckyDir } from "@/config/index.js";

export const DEFAULT_PERSONA: Persona = {
  id: "lucky",
  name: "LUCKY",
  // Voice / emotion tags the LLM may use inline in replies to express
  // non-verbal cues. Listed in the system prompt so the model knows the
  // vocabulary; the renderer decides how to render them (strip, animate,
  // or hand off to the TTS provider's emotion parameter).
  emotionVector: [
    "(laughs)", "(chuckle)", "(coughs)", "(clear-throat)", "(groans)",
    "(breath)", "(pant)", "(inhale)", "(exhale)", "(gasps)",
    "(sniffs)", "(sighs)", "(snorts)", "(burps)", "(lip-smacking)",
    "(humming)", "(hissing)", "(emm)", "(sneezes)",
  ],
  live2d_model: "lucky/model",
  live2d_config: {
    // The single registry of registerable names. Grouped by category so the
    // model can see what kinds of expressions exist; the renderer unions
    // every value across categories and treats them as one flat registry.
    expressions: {
      emotions:   ["圈圈眼", "爱心眼", "黑化"],
      outfits:    ["jk包", "脱外套", "裙子"],
      hairstyles: ["马尾L隐藏", "马尾R隐藏"],
      accessories: ["戴帽子", "手柄"],
    },

    // Runtime-owned motion groups (rendered when non-empty). Most
    // models have none.
    idleMotionGroups: [],
    // Click → resolved-hit-id → reaction. The renderer walks the hit
    // chain leaf→root and the FIRST configured ancestor wins; a hit
    // with no configured action does nothing. See the schema's own
    // comment for the value shape.
    clickActions: {
      "Part24": { expressions: ["戴帽子"] },
      "ArtMesh161_Skinning": { expressions: ["马尾R隐藏"] },
      "ArtMesh164_Skinning": { expressions: ["马尾L隐藏"] },
      "Part34": { expressions: ["脱外套", "手柄"] },
    },
    idleTriggerMs: 12_000,

    // Mouth-shape param the renderer drives from TTS amplitude.
    lipSyncParam: "ParamMouthOpenY",
  },
};
import { getSession } from "./sessions.js";
import createLogger from "@/utils/logger.js";

const log = createLogger("persona");
const CHARS_DIR = join(getLuckyDir(), "characters");
let activeCharId: string | null = null;

function ensureDir() {
  if (!existsSync(CHARS_DIR)) mkdirSync(CHARS_DIR, { recursive: true });
}

/** initPersona — seed the built-in `lucky` persona on first run only. The
 *  file is written from `DEFAULT_PERSONA` only when it doesn't already
 *  exist on disk; any user-edited persona survives subsequent restarts.
 *  To roll a default change out, delete `~/.lucky/characters/lucky/persona.json`
 *  and restart. Other persona ids are untouched here; `writePersona` owns
 *  their lifecycle. */
export function initPersona(): void {
  const luckyDir = join(CHARS_DIR, "lucky");
  if (!existsSync(luckyDir)) mkdirSync(luckyDir, { recursive: true });
  const p = join(luckyDir, "persona.json");
  if (existsSync(p)) return;
  writeFileSync(p, JSON.stringify(DEFAULT_PERSONA, null, 2));
}

/** Persist a Persona to disk. Used by the persona edit tool; the
 *  caller is responsible for building a valid Persona (zod-validated at
 *  the IPC layer). Overwrites the existing file. */
export function writePersona(persona: Persona): void {
  const dir = join(CHARS_DIR, persona.id);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "persona.json"), JSON.stringify(persona, null, 2));
  invalidatePersonaCache();
}

// Mtime-keyed cache of every persona.json in CHARS_DIR. `listPersonas` is
// called on every LLM turn (via getPersona → buildPersonaPrompt) and was
// walking the directory + re-parsing each file every time. Cache invalidates
// on directory mtime change OR on writePersona. Bounded by the number of
// personas on disk (typically 1-3).
let personasCache: { mtimeMs: number; entries: Persona[] } | null = null;

export function listPersonas(): Persona[] {
  ensureDir();
  try {
    const dirStat = statSync(CHARS_DIR);
    if (personasCache && personasCache.mtimeMs === dirStat.mtimeMs) {
      return personasCache.entries;
    }
    const entries = readdirSync(CHARS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => {
        const p = join(CHARS_DIR, d.name, "persona.json");
        if (existsSync(p)) {
          try { return { ...JSON.parse(readFileSync(p, "utf-8")), id: d.name }; } catch { return null; }
        }
        return null;
      })
      .filter(Boolean) as Persona[];
    personasCache = { mtimeMs: dirStat.mtimeMs, entries };
    return entries;
  } catch { return []; }
}

function invalidatePersonaCache(): void { personasCache = null; }

export function getPersona(id: string): Persona | undefined {
  return listPersonas().find(p => p.id === id);
}

export function getActivePersona(): Persona {
  if (activeCharId) return getPersona(activeCharId) || DEFAULT_PERSONA;
  return DEFAULT_PERSONA;
}

export function setActivePersona(id: string): boolean {
  const c = getPersona(id);
  if (!c) { log.warn(`Persona "${id}" not found`); return false; }
  activeCharId = id; return true;
}

export async function setSessionPersona(sid: string, pid: string): Promise<boolean> {
  if (!getPersona(pid)) return false;
  const s = await getSession(sid);
  if (!s) return false;
  s.config.persona = pid;
  // Persist both the per-session binding (session.json — the source
  // of truth for getSessionPersona) and the top-level personas list
  // in config.json. Without both, the next read can return a stale
  // persona after a restart.
  const { writeFile } = await import("fs/promises");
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
  return id ? (getPersona(id) || DEFAULT_PERSONA) : DEFAULT_PERSONA;
}

const template = SystemMessagePromptTemplate.fromTemplate(
  `<persona>
You are roleplaying as: {name}
{character}
{traits}
{voice}
{expressions}
{emotionVector}
Always stay in character.
</persona>`
);

/** Normalize expressions to map form for prompt rendering. Legacy flat
 *  arrays become a single "expressions" category so the prompt still shows
 *  them in a unified list. */
function normalizeExpressions(e: unknown): Record<string, string[]> {
  if (Array.isArray(e)) return e.length ? { expressions: e } : {};
  if (e && typeof e === "object") return e as Record<string, string[]>;
  return {};
}

export async function buildPersonaPrompt(personaId?: string, sessionId?: string): Promise<string> {
  const persona = personaId
    ? (getPersona(personaId) || DEFAULT_PERSONA)
    : sessionId ? await getSessionPersona(sessionId) : getActivePersona();

  if (!persona) return "";

  const exprMap = normalizeExpressions(persona.live2d_config?.expressions);
  const expressionSection = Object.keys(exprMap).length === 0
    ? ""
    : `## Available Expressions (call live2d_expression with the name)\n${
        Object.entries(exprMap)
          .map(([cat, names]) => `- ${cat}: ${names.join(", ")}`)
          .join("\n")
      }`;

  const emotionVectorSection = persona.emotionVector?.length
    ? `## Emotion Vector Label (use inline in replies when natural)\n${persona.emotionVector.map((t) => `- ${t}`).join("\n")}`
    : "";

  const msg = await template.format({
    name: persona.name,
    character: persona.character ? `## Character\n${persona.character}` : "",
    traits: persona.traits?.length ? `## Personality Traits\n${persona.traits.map((t: string) => `- ${t}`).join("\n")}` : "",
    voice: persona.voice ? `## Voice\n${persona.voice}` : "",
    expressions: expressionSection,
    emotionVector: emotionVectorSection,
  });
  return msg.content as string;
}

export const listPersonaNames = () => listPersonas().map(p => ({ id: p.id, name: p.name }));
export async function getPersonaCharacter(id: string) { return buildPersonaPrompt(id); }
