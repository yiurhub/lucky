// Edit-persona tool — mutate the active persona file in place. Resolves the
// persona from `configurable.sessionId` so unattended invocations (cron /
// task) target the right file. Any of the editable fields can be omitted —
// the tool merges over the on-disk persona and writes the result back. `id`
// is always preserved (the LLM cannot rename files by accident).
import { z } from 'zod';
import { defineTool, ToolMeta } from '@lucky/tools-core';
import { getPersona, getSessionPersona, writePersona } from '@lucky/services-persona/persona.js';
import type { Persona } from '@lucky/config-core';
import { DEFAULT_SESSION } from '@lucky/agents-core/state.js';

const editPersonaSchema = z
  .object({
    name: z.string().min(1).optional(),
    character: z.string().min(1).optional(),
    traits: z.array(z.string()).optional(),
    voice: z.string().optional(),
    emotionVector: z.array(z.string()).optional(),
  })
  .refine((p) => Object.values(p).some((v) => v !== undefined), { message: 'At least one field must be provided' });

export const editPersonaTool = ToolMeta({ displayKeys: ['name'], mutates: true })(
  defineTool(
    async (patch, config) => {
      const sid = (config?.configurable?.sessionId as string | undefined) ?? DEFAULT_SESSION;
      // Resolve the active persona's id from the session. If the session
      // has no persona attached, fail — this tool is for editing the
      // *current* persona, not for bootstrapping a missing one. (The
      // persona service initialises a default on first run; if it's
      // missing at this point something's wrong upstream.)
      const personaId = (await getSessionPersona(sid))?.id;
      if (!personaId) {
        return `Error: no persona is attached to session "${sid}". ` + `Nothing to edit.`;
      }
      const current = await getPersona(personaId);
      if (!current) {
        return (
          `Error: persona "${personaId}" is attached to session "${sid}" ` + `but has no on-disk file. Nothing to edit.`
        );
      }
      // Build the updated persona explicitly. `id` is always preserved
      // (the LLM cannot move the file to a different directory by passing
      // `id` in the patch — the schema doesn't expose `id` as a writable
      // field). Spread + override would work in plain JS but trips a
      // confusing TypeScript inference around the schema's optional fields.
      const updated: Persona = {
        id: personaId,
        name: patch.name ?? current.name,
        character: patch.character ?? current.character,
        traits: patch.traits ?? current.traits,
        voice: patch.voice ?? current.voice,
        emotionVector: patch.emotionVector ?? current.emotionVector,
        live2d_model: current.live2d_model,
        live2d_config: current.live2d_config,
      };
      await writePersona(updated);
      const changed = Object.keys(patch).join(', ');
      return `Persona "${personaId}" updated. Changed: ${changed}.`;
    },
    {
      name: 'edit_persona',
      description:
        "Edit the current persona's character definition in place. Any " +
        'field you omit is left untouched. Use this when the user asks to ' +
        "change how the persona behaves, talks, or feels — e.g. 'be more " +
        "formal', 'add a new catchphrase', 'remember that I prefer X'. " +
        "Changes are persisted to disk and survive restarts. The persona's " +
        'live2d_config (expressions, click actions) is managed separately ' +
        'and cannot be changed from this tool. Errors out if no persona is ' +
        'attached to the active session — this tool is for editing, not ' +
        'bootstrapping.',
      schema: editPersonaSchema,
    }
  )
);
