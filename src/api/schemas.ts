import { z } from "zod";

/** Active TTS preset sent with every chat turn. The renderer is the
 *  single source of truth for per-user TTS preferences (stored in
 *  ~/.lucky/live2d-config.json). The backend's ~/.lucky/config.json
 *  no longer carries voice / speed / volume — the engine reads from
 *  this request field. `extras` is provider-specific (apiKey, region,
 *  stability, model id, etc.) and is passed through to the matching
 *  TTS engine without schema validation. */
export const TtsPresetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  provider: z.enum(["edge", "elevenlabs", "openai", "azure", "custom"]),
  voice: z.string().min(1),
  speed: z.number().min(0.5).max(2),
  volume: z.number().min(0).max(1),
  pitch: z.number().min(-20).max(20),
  extras: z.record(z.union([z.string(), z.number(), z.boolean()])).default({}),
});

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
  /** Active TTS preset — overrides whatever was in
   *  ~/.lucky/config.json. Optional: when absent, the backend uses
   *  its default engine + voice. */
  tts: TtsPresetSchema.optional(),
}).refine(
  (b) => b.resume !== undefined || b.message.length > 0 || (b.content?.length ?? 0) > 0,
  { message: "message, content, or resume is required", path: ["message"] },
);

// Single source of truth for the /api/v1/tts request body. Imported by
// both the route handler (runtime validation) and the openapi spec
// (documentation) so the contract can't drift between the two.
export const TTSRequestSchema = z.object({
  text:   z.string().min(1).max(5000),
  voice:  z.string().min(1),
  speed:  z.number().min(0.5).max(2.0).optional(),
  volume: z.number().min(0).max(1).optional(),
  pitch:  z.number().min(-20).max(20).optional(),
});
