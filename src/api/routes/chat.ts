import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { invoke, initAgent, isAgentInitialized } from "@/agents/index.js";
import { ChatRequestSchema } from "@/api/schemas.js";

const app = new Hono();

app.post("/", async (c) => {
  // Validate request body
  const parsed = ChatRequestSchema.safeParse(await c.req.json());
  if (!parsed.success) {
    return c.json({ error: "Invalid request", details: parsed.error.issues }, 400);
  }

  const body = parsed.data;
  if (!isAgentInitialized()) await initAgent();

  // SSE streaming
  if (body.stream) {
    return streamSSE(c, async (sse) => {
      sse.onAbort(() => {});
      try {
        const gen = await invoke(body.message, { sessionId: body.sessionId, streaming: true, tools: body.tools });
        for await (const chunk of gen) {
          if (typeof chunk === "string") {
            await sse.writeSSE({ data: JSON.stringify({ token: chunk }) });
          } else {
            await sse.writeSSE({ data: JSON.stringify(chunk) });
          }
        }
        await sse.writeSSE({ data: "[DONE]" });
      } catch (e: any) {
        await sse.writeSSE({ data: JSON.stringify({ error: e.message }) });
      }
    });
  }

  // Non-streaming
  try {
    const response = await invoke(body.message, { sessionId: body.sessionId, streaming: false, tools: body.tools }) as string;
    return c.json({ response, sessionId: body.sessionId });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

export default app;
