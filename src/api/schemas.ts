import { z } from "zod";

export const ChatRequestSchema = z.object({
  sessionId: z.string().default("main"),
  // Resume turns send `message: ""` (the graph continues from its last
  // interrupt point). Normal turns must have a non-empty message. The
  // route-level check below enforces that.
  message: z.string().default(""),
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
}).refine(
  (b) => b.resume !== undefined || b.message.length > 0,
  { message: "message is required unless resume is set", path: ["message"] },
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
