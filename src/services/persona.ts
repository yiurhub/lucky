import { getPersonas, getPersona as getPersonaFromConfig, type Persona } from "../config/index.js";
import { SystemMessagePromptTemplate } from "@langchain/core/prompts";
import createLogger from "../utils/logger.js";

const log = createLogger("persona");

let activePersonaId: string | null = null;
// Multi-persona support with role state per session
const sessionPersonas: Record<string, string> = {};

/**
 * Get a persona by ID
 */
export function getPersona(id: string): Persona | undefined {
  return getPersonaFromConfig(id);
}

/**
 * List all available personas
 */
export function listPersonas(): Persona[] {
  return getPersonas();
}

/**
 * Get the default persona (first in list)
 */
export function getDefaultPersona(): Persona | undefined {
  const personas = getPersonas();
  return personas[0];
}

/**
 * Get the active persona (global)
 */
export function getActivePersona(): Persona | undefined {
  if (!activePersonaId) {
    const def = getDefaultPersona();
    if (def) activePersonaId = def.id;
    return def;
  }
  return getPersonaFromConfig(activePersonaId);
}

/**
 * Set the active persona globally
 */
export function setActivePersona(id: string): boolean {
  const persona = getPersonaFromConfig(id);
  if (!persona) {
    log.warn(`Persona ${id} not found`);
    return false;
  }
  activePersonaId = id;
  log.info(`Active persona set to: ${persona.name}`);
  return true;
}

/**
 * Set persona for a specific session
 */
export function setSessionPersona(sessionId: string, personaId: string): boolean {
  const persona = getPersonaFromConfig(personaId);
  if (!persona) return false;
  sessionPersonas[sessionId] = personaId;
  return true;
}

/**
 * Get persona for a session (falls back to global)
 */
export function getSessionPersona(sessionId: string): Persona | undefined {
  const id = sessionPersonas[sessionId] || activePersonaId;
  if (!id) return getDefaultPersona();
  return getPersonaFromConfig(id);
}

/**
 * Build full system prompt from persona for LLM context
 */
const personaTemplate = SystemMessagePromptTemplate.fromTemplate(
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
    ? getPersonaFromConfig(personaId)
    : sessionId
      ? getSessionPersona(sessionId)
      : getActivePersona();

  if (!persona) return "";

  const msg = await personaTemplate.format({
    name: persona.name,
    character: persona.character ? `## Character\n${persona.character}` : "",
    backstory: persona.backstory ? `## Background\n${persona.backstory}` : "",
    traits: persona.traits?.length ? `## Personality Traits\n${persona.traits.map(t => `- ${t}`).join("\n")}` : "",
    appearance: persona.live2d_model ? `## Appearance\nLive2D model: ${persona.live2d_model}` : "",
    voice: persona.voice ? `## Voice\n${persona.voice}` : "",
  });
  return msg.content as string;
}

/**
 * Get persona character description
 */
export async function getPersonaCharacter(personaId: string): Promise<string> {
  return await buildPersonaPrompt(personaId);
}

/**
 * List available persona names for UI
 */
export function listPersonaNames(): Array<{ id: string; name: string }> {
  return getPersonas().map(p => ({ id: p.id, name: p.name }));
}

/**
 * Create a persona from config (for programmatic creation)
 */
export function createPersonaFromDefinition(def: {
  id: string; name: string; character: string;
  backstory?: string; traits?: string[]; live2d_model?: string; voice?: string;
}): Persona {
  return {
    id: def.id,
    name: def.name,
    character: def.character,
    backstory: def.backstory || "",
    traits: def.traits || [],
    live2d_model: def.live2d_model,
    voice: def.voice,
  };
}
