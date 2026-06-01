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
};
import { getSession } from "./session.js";
import createLogger from "@/utils/logger.js";

const log = createLogger("persona");
const CHARS_DIR = join(getLuckyDir(), "characters");
let activeCharId: string | null = null;

function ensureDir() {
  if (!existsSync(CHARS_DIR)) mkdirSync(CHARS_DIR, { recursive: true });
  // Seed default LUCKY character if no characters exist
  const luckyDir = join(CHARS_DIR, "lucky");
  if (!existsSync(luckyDir)) {
    mkdirSync(luckyDir, { recursive: true });
    writeFileSync(join(luckyDir, "persona.json"), JSON.stringify(DEFAULT_PERSONA, null, 2));
  }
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
{appearance}
{voice}
Always stay in character.`
);

export async function buildPersonaPrompt(personaId?: string, sessionId?: string): Promise<string> {
  const persona = personaId
    ? (getPersona(personaId) || DEFAULT_PERSONA)
    : sessionId ? getSessionPersona(sessionId) : getActivePersona();

  if (!persona) return "";

  const msg = await template.format({
    name: persona.name,
    character: persona.character ? `## Character\n${persona.character}` : "",
    backstory: persona.backstory ? `## Background\n${persona.backstory}` : "",
    traits: persona.traits?.length ? `## Personality Traits\n${persona.traits.map((t: string) => `- ${t}`).join("\n")}` : "",
    appearance: persona.live2d_model ? `## Appearance\nLive2D model: ${persona.live2d_model}` : "",
    voice: persona.voice ? `## Voice\n${persona.voice}` : "",
  });
  return msg.content as string;
}

export const listPersonaNames = () => listPersonas().map(p => ({ id: p.id, name: p.name }));
export async function getPersonaCharacter(id: string) { return buildPersonaPrompt(id); }
