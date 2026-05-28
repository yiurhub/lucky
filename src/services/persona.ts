import { getPersonas, getPersona as getPersonaFromConfig, type Persona } from "../config/index.js";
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
export function buildPersonaPrompt(personaId?: string, sessionId?: string): string {
  const persona = personaId
    ? getPersonaFromConfig(personaId)
    : sessionId
      ? getSessionPersona(sessionId)
      : getActivePersona();

  if (!persona) return "";

  const parts: string[] = [];

  if (persona.character) {
    parts.push(`## Character\n${persona.character}`);
  }
  if (persona.backstory) {
    parts.push(`## Background\n${persona.backstory}`);
  }
  if (persona.traits?.length) {
    parts.push(`## Personality Traits\n${persona.traits.map(t => `- ${t}`).join("\n")}`);
  }
  if (persona.live2d_model) {
    parts.push(`## Appearance\nLive2D model: ${persona.live2d_model}`);
  }
  if (persona.voice) {
    parts.push(`## Voice\n${persona.voice}`);
  }

  return parts.length > 0
    ? `You are roleplaying as: ${persona.name}\n\n${parts.join("\n\n")}\n\nAlways stay in character.`
    : "";
}

/**
 * Get persona character description
 */
export function getPersonaCharacter(personaId: string): string {
  return buildPersonaPrompt(personaId);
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
