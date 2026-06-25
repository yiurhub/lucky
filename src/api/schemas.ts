import { z } from "zod";

// TtsPresetSchema was removed: the renderer ships `tts` as a raw body
// template (free-form JSON object the engine substitutes against),
// no preset wrapper. The chat request and the /api/v1/tts request
// both accept it as `z.record(z.unknown()).optional()` inline — no
// shared schema needed.

export const ChatRequestSchema = z.object({
  sessionId: z.string().default("main"),
  /** Plain-text message body. Use `content` instead for multimodal input
   *  (text + image_url + input_audio + file blocks). The two are mutually
   *  exclusive at runtime — `content` wins when both are supplied. */
  message: z.string().default(""),
  /** Multimodal content blocks following the OpenAI chat-completions shape:
   *  `{ type: "text" | "image_url" | "input_audio" | ... }`. Pass an array
   *  to attach images, audio, or arbitrary files alongside or in place of
   *  the text `message`. Each block is forwarded as-is to the underlying
   *  model — provider support determines which types are actually rendered. */
  content: z.array(z.any()).optional(),
  stream: z.boolean().optional(),
  tools: z.array(z.any()).optional(),
  system: z.string().optional(),
  /** Present → resume an interrupted turn (tool approval / ask tool).
   *  When set, `message` is ignored and the graph continues from its
   *  last interrupt point with this resume payload. */
  resume: z
    .object({
      approved: z.boolean(),
      feedback: z.string().optional(),
      /** ask tool interrupt: index into options. */
      selected: z.number().int().nonnegative().optional(),
      /** ask tool interrupt: free-form answer (when allowCustom). */
      custom: z.string().optional(),
    })
    .optional(),
  /** Active TTS body template — the renderer's active preset's
   *  body. Free-form JSON; backend doesn't validate structure
   *  (just accepts whatever the renderer sends). */
  tts: z.record(z.unknown()).optional(),
}).refine(
  (b) => b.resume !== undefined || b.message.length > 0 || (b.content?.length ?? 0) > 0,
  { message: "message, content, or resume is required", path: ["message"] },
);

// Single source of truth for the /api/v1/tts request body. Imported by
// both the route handler (runtime validation) and the openapi spec
// (documentation) so the contract can't drift between the two.
//
// `tts` is the body template the renderer's active preset ships —
// a JSON object where `:text` / `:voice` / `:speed` / `:volume` /
// `:pitch` are placeholders. Backend substitutes them against the
// request's own text/voice/speed/volume/pitch and forwards the
// result to the configured provider. When omitted, the engine uses
// its built-in body shape for the active provider.
//
// Provider selection is BACKEND config (`defaults.tts.primary`).
// The renderer never names a provider.
export const TTSRequestSchema = z.object({
  text:   z.string().min(1).max(5000),
  voice:  z.string().min(1),
  speed:  z.number().min(0.5).max(2.0).optional(),
  volume: z.number().min(0).max(1).optional(),
  pitch:  z.number().min(-20).max(20).optional(),
  tts:    z.record(z.unknown()).optional(),
});
