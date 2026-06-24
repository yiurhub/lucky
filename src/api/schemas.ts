import { z } from "zod";

export const ChatRequestSchema = z.object({
  sessionId: z.string().default("main"),
  message: z.string().min(1),
  stream: z.boolean().optional(),
  tools: z.array(z.any()).optional(),
  /**
   * Optional system prompt supplied by the caller. When present, it
   * REPLACES the persona-derived prompt (so a frontend like the desktop
   * pet can pass a project-shaped system prompt instead of the generic
   * one). The agent does NOT auto-append the persona on top — callers
   * that want both should concatenate before sending. */
  system: z.string().optional(),
});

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
