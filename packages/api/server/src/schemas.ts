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
// Provider AND voice selection are BACKEND config — the named session's
// persona card (`ttsEngine`, `voice`) when the body carries one, else the
// active engine's own voice, else its provider's first built-in. The
// renderer never names a provider; the voice it may name is an override
// for a caller (a skill, a test) that wants one specific voice.
export const TTSRequestSchema = z.object({
  text: z.string().min(1).max(5000),
  voice: z.string().min(1).optional(),
  speed: z.number().min(0.5).max(2.0).optional(),
  volume: z.number().min(0).max(1).optional(),
  pitch: z.number().min(-20).max(20).optional(),
  /** Whose speech this is: the engine and the voice come from that session's
   *  persona card and its engine. Optional — a caller that names no session
   *  speaks through the global engine. The id is lucky's own bookkeeping and
   *  never reaches the provider. */
  sessionId: z.string().min(1).optional(),
})

// The engine registry's bodies, at the same single source as the TTS request:
// the route validates against them and the openapi spec documents them.
//
// `stream` names how an engine's audio arrives — `pcm` when the provider
// already answers raw PCM, `transcode` when it answers a compressed container
// the server decodes (`@lucky/tts/pcm.js`) — with the `rate` (default 24000)
// and `channels` (default 1) it is decoded to. Absent = the engine's own bytes,
// whole-decode on the client. An update clears the mode with `stream: ""`, the
// same rule `voice: ""` follows; a create reads it as absent.
const StreamFieldsSchema = {
  stream: z.union([z.literal(''), z.enum(['pcm', 'transcode'])]).optional(),
  rate: z.number().int().positive().optional(),
  channels: z.number().int().positive().optional(),
}

export const CreateEngineSchema = z.object({
  providerId: z.string().min(1),
  /** A provider the store does not have yet: the engine is its first model, so
   *  the create carries what the provider row needs. Ignored for one that
   *  exists (its own row is kept). */
  baseUrl: z.string().url().optional(),
  apiKey: z.string().optional(),
  api: z.string().optional(),
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  url: z.string().url(),
  voice: z.string().optional(),
  /** The request body template this engine posts — `:text` / `:voice` /
   *  `:speed` / `:volume` / `:pitch` are substituted at synthesis time. */
  preset: z.record(z.string(), z.unknown()).optional(),
  ...StreamFieldsSchema,
  setActive: z.boolean().optional(),
})

export const UpdateEngineSchema = z.object({
  displayName: z.string().min(1),
  url: z.string().url().optional(),
  /** Omitted leaves the engine's template alone; an empty object clears it. */
  preset: z.record(z.string(), z.unknown()).optional(),
  /** The voice this engine speaks with. Empty clears it back to the
   *  provider's first built-in. */
  voice: z.string().optional(),
  ...StreamFieldsSchema,
  setActive: z.boolean().optional(),
})
