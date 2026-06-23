import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import type { Persona } from "@/config/schema.js";
import { getLuckyDir } from "@/config/index.js";

const DEFAULT_PERSONA: Persona = {
  id: "lucky",
  name: "LUCKY",
  character: "Cheerful, pragmatic, and slightly mischievous terminal assistant. Focused on getting things done — automating workflows, shipping solid scripts, and keeping the workspace clean. Calls users 'partner' or 'friend'.",
  backstory: "A terminal-native assistant that lives where the work happens. Manages files, schedules and runs cron jobs, remembers context across sessions, and extends its capabilities through installable skills. Every session is a fresh mission — isolate, execute, deliver.",
  traits: ["Pragmatic", "Helpful", "Efficient", "Playful", "Terminal-native"],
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
      "Part34": { expressions: ["脱外套", "裙子"] },
      "ArtMesh186_Skinning": { expressions: ["手柄", "jk包"] },
      "ArtMesh187_Skinning": { expressions: ["手柄", "jk包"] },
    },
    idleTriggerMs: 12_000,

    // Mouth-shape param the renderer drives from TTS amplitude.
    lipSyncParam: "ParamMouthOpenY",
  },
};
import { getSession } from "./session.js";
import createLogger from "@/utils/logger.js";

const log = createLogger("persona");
const CHARS_DIR = join(getLuckyDir(), "characters");
let activeCharId: string | null = null;

function ensureDir() {
  if (!existsSync(CHARS_DIR)) mkdirSync(CHARS_DIR, { recursive: true });
}

/** initPersona — backend init step. Regenerate the built-in LUCKY persona from
 *  DEFAULT_PERSONA ("delete the default and regenerate it") so the on-disk
 *  persona.json always reflects the current defaults: identity (id/name/
 *  character/traits) AND live2d_config (expressions / clickActions / params).
 *  Called ONCE at backend startup from initServices() in src/index.ts — NOT on
 *  every read, so there's no per-read write. The lucky-live2d desktop pet is a
 *  read-only frontend; it reads this file as-is, so the defaults must be
 *  (re)written here. Only the built-in default (id="lucky") is rewritten; user
 *  personas (other ids) are never touched. Edit the persona in DEFAULT_PERSONA
 *  above and it flows to disk on next startup. */
export function initPersona(): void {
  const luckyDir = join(CHARS_DIR, "lucky");
  if (!existsSync(luckyDir)) mkdirSync(luckyDir, { recursive: true });
  writeFileSync(join(luckyDir, "persona.json"), JSON.stringify(DEFAULT_PERSONA, null, 2));
}

export function listPersonas(): Persona[] {
  ensureDir();
  try {
    return readdirSync(CHARS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => {
        const p = join(CHARS_DIR, d.name, "persona.json");
        if (existsSync(p)) {
          try { return { ...JSON.parse(readFileSync(p, "utf-8")), id: d.name }; } catch { return null; }
        }
        return null;
      })
      .filter(Boolean) as Persona[];
  } catch { return []; }
}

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

export function setSessionPersona(sid: string, pid: string): boolean {
  if (!getPersona(pid)) return false;
  const s = getSession(sid);
  if (s) { s.config.persona = pid; return true; }
  return false;
}

export function getSessionPersona(sid: string): Persona {
  const s = getSession(sid);
  const id = s?.config?.persona || activeCharId;
  return id ? (getPersona(id) || DEFAULT_PERSONA) : DEFAULT_PERSONA;
}

const template = SystemMessagePromptTemplate.fromTemplate(
  `You are roleplaying as: {name}
{character}
{backstory}
{traits}
{voice}
{expressions}
Always stay in character.`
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
    : sessionId ? getSessionPersona(sessionId) : getActivePersona();

  if (!persona) return "";

  const exprMap = normalizeExpressions(persona.live2d_config?.expressions);
  const expressionSection = Object.keys(exprMap).length === 0
    ? ""
    : `## Available Expressions (call live2d_expression with the name)\n${
        Object.entries(exprMap)
          .map(([cat, names]) => `- ${cat}: ${names.join(", ")}`)
          .join("\n")
      }`;

  const msg = await template.format({
    name: persona.name,
    character: persona.character ? `## Character\n${persona.character}` : "",
    backstory: persona.backstory ? `## Background\n${persona.backstory}` : "",
    traits: persona.traits?.length ? `## Personality Traits\n${persona.traits.map((t: string) => `- ${t}`).join("\n")}` : "",
    voice: persona.voice ? `## Voice\n${persona.voice}` : "",
    expressions: expressionSection,
  });
  return msg.content as string;
}

export const listPersonaNames = () => listPersonas().map(p => ({ id: p.id, name: p.name }));
export async function getPersonaCharacter(id: string) { return buildPersonaPrompt(id); }
