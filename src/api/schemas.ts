import { z } from "zod";

export const ChatRequestSchema = z.object({
  sessionId: z.string().default("main"),
  message: z.string().min(1),
  stream: z.boolean().optional(),
  tools: z.array(z.any()).optional(),
});
