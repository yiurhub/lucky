import { z } from 'zod'

export const ChatRequestSchema = z
  .object({
    sessionId: z.string().default('main'),
    /** Optional working-directory pin (Hermes `_set_session_cwd` parity).
     *  When present, the session is anchored to this directory before the
     *  turn — every file/shell tool + the system-prompt `Working directory:`
     *  line then resolve to it. */
    cwd: z.string().optional(),
    /** Plain-text message body. Use `content` instead for multimodal input
     *  (text + image_url + input_audio + file blocks). The two are mutually
     *  exclusive at runtime — `content` wins when both are supplied. */
    message: z.string().default(''),
    /** Multimodal content blocks following the OpenAI chat-completions shape:
     *  `{ type: "text" | "image_url" | "input_audio" | ... }`. Pass an array
     *  to attach images, audio, or arbitrary files alongside or in place of
     *  the text `message`. Each block is forwarded as-is to the underlying
     *  model — provider support determines which types are actually rendered. */
    content: z.array(z.any()).optional(),
    stream: z.boolean().optional(),
    system: z.string().optional(),
    /** Continue generating the last assistant message instead of starting a new
     *  turn: no new HumanMessage is appended, the loop re-enters with the
     *  existing checkpoint state. `message`/`content` ignored. */
    continue: z.boolean().optional(),
    /** Present → resume an interrupted turn (tool approval / ask tool).
     *  When set, `message` is ignored and the graph continues from its
     *  last interrupt point with this resume payload. */
    resume: z
      .object({
        /** CC-parity approval decision: 'allow' proceeds, 'deny' rejects with feedback. */
        behavior: z.enum(['allow', 'deny']).optional(),
        /** allowed-once proceeds without persisting; allowed-always writes a CC-parity
         *  allow rule (command prefix for bash, whole-tool otherwise). 'rejected' = deny. */
        option: z.enum(['allowed-once', 'allowed-always', 'rejected']).optional(),
        /** Where allowed-always persists the rule (CC PermissionUpdateDestination).
         *  Defaults to localSettings — CC's "don't ask again" default. */
        destination: z.enum(['userSettings', 'projectSettings', 'localSettings', 'session']).optional(),
        feedback: z.string().optional(),
        /** ask tool interrupt: index into options. */
        selected: z.number().int().nonnegative().optional(),
        /** ask tool interrupt: free-form answer (when allowCustom). */
        custom: z.string().optional(),
        /** ask tool interrupt (dsh user-questions shape, one entry per
         *  question). When present, `selected`/`custom` are ignored. Empty
         *  array means the user cancelled without picking — the ask tool
         *  surfaces "(no answer)" markers per question so the model can react. */
        answers: z
          .array(
            z.object({
              id: z.string(),
              selected: z.array(z.string()),
              custom: z.string().optional(),
            }),
          )
          .optional(),
      })
      .optional(),
  })
  .refine(
    b => b.resume !== undefined || b.continue === true || b.message.length > 0 || (b.content?.length ?? 0) > 0,
    { message: 'message, content, resume, or continue is required', path: ['message'] },
  )

// Single source of truth for the /api/v1/tts request body. Imported by
// both the route handler (runtime validation) and the openapi spec
// (documentation) so the contract can't drift between the two.
//
// Provider selection is BACKEND config — the named session's persona card
// (`ttsEngine`) when the body carries one, else `defaults.tts.primary`.
// The renderer never names a provider.
//
// `.passthrough()` keeps the renderer's preset extras (`voice_setting`,
// `audio_setting`, `pronunciation_dict`, `stream`, `subtitle_enable`,
// …) — the engine spreads the whole body to the provider, only adding
// the config-driven `model`. Without passthrough Zod strips them and
// the provider falls back to its own defaults (or errors out when a
// required provider field is missing).
export const TTSRequestSchema = z
  .object({
    text: z.string().min(1).max(5000),
    voice: z.string().min(1),
    speed: z.number().min(0.5).max(2.0).optional(),
    volume: z.number().min(0).max(1).optional(),
    pitch: z.number().min(-20).max(20).optional(),
    /** Whose speech this is: the engine comes from that session's persona
     *  card (`ttsEngine`), else `defaults.tts.primary`. Optional — a caller
     *  that names no session speaks through the global engine. The id is
     *  lucky's own bookkeeping and never reaches the provider. */
    sessionId: z.string().min(1).optional(),
  })
  .passthrough()
