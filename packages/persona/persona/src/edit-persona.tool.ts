// Edit-persona tool — mutate the active persona file in place. Resolves the
// persona from `configurable.sessionId` so unattended invocations (cron /
// task) target the right file. Any of the editable fields can be omitted —
// the tool merges over the on-disk persona and writes the result back. `id`
// is always preserved (the LLM cannot rename files by accident).
import { defineTool, ToolMeta } from '@lucky/tools'
import type { Persona } from '@lucky/settings'
import { DEFAULT_SESSION } from '@lucky/agent/state.js'
import { getPersona, getSessionPersona, writePersona } from '@lucky/persona'

/** The editable card fields, in dsh's parameter DSL: all optional, and a rule
 *  like "at least one" has no form there — the body answers for it. */
const editPersonaParameters = {
  name: { type: 'string', description: 'New display name for the persona.' },
  character: { type: 'string', description: 'The `## Character` block: who the persona is.' },
  traits: { type: 'array', items: { type: 'string' }, description: 'The `## Personality Traits` list.' },
  voice: {
    type: 'string',
    description: 'The `## Voice` block: how the character talks, as prose the model reads. Not an engine voice id.',
  },
  ttsEngine: {
    type: 'string',
    description:
      'The TTS engine this persona speaks through, by id (e.g. "edge"). Pass "" to follow the configured global default again.',
  },
  ttsVoice: {
    type: 'string',
    description:
      'The engine voice id this persona is spoken with (e.g. "zh-CN-XiaoxiaoNeural"). Pass "" to follow the engine\'s own voice again.',
  },
  emotionVector: { type: 'array', items: { type: 'string' }, description: 'The emotion vector labels.' },
} as const

export const editPersonaTool = ToolMeta({ displayKeys: ['name'], mutates: true })(
  defineTool(
    async (patch, config) => {
      // The declaration cannot say "at least one field" (dsh's parameter DSL
      // carries shape, enum and description only), so the rule lives here.
      if (Object.keys(patch).length === 0) {
        return 'Error: nothing to change. Pass at least one of: name, character, traits, voice, ttsEngine, ttsVoice, emotionVector.'
      }
      const sid = (config?.configurable?.sessionId) ?? DEFAULT_SESSION
      // Resolve the active persona's id from the session. If the session
      // has no persona attached, fail — this tool is for editing the
      // *current* persona, not for bootstrapping a missing one. (The
      // persona service initialises a default on first run; if it's
      // missing at this point something's wrong upstream.)
      const personaId = (await getSessionPersona(sid)).id
      if (!personaId) {
        return `Error: no persona is attached to session "${sid}". ` + 'Nothing to edit.'
      }
      const current = await getPersona(personaId)
      if (!current) {
        return (
          `Error: persona "${personaId}" is attached to session "${sid}" ` + 'but has no on-disk file. Nothing to edit.'
        )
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
        backstory: current.backstory,
        traits: patch.traits ?? current.traits,
        voice: patch.voice ?? current.voice,
        ttsEngine: patch.ttsEngine ?? current.ttsEngine,
        ttsVoice: patch.ttsVoice ?? current.ttsVoice,
        emotionVector: patch.emotionVector ?? current.emotionVector,
        live2d_model: current.live2d_model,
        live2d_config: current.live2d_config,
        avatar: current.avatar,
      }
      await writePersona(updated)
      const changed = Object.keys(patch).join(', ')
      return `Persona "${personaId}" updated. Changed: ${changed}.`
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
      parameters: editPersonaParameters,
    },
  ),
)
