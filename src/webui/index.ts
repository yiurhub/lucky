/**
 * WebUI service - serves the Assistant-UI React application
 * Provides static file serving and WebSocket communication for real-time chat
 */

import { serveStatic } from "hono/bun";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { getApiPort } from "../config/index.js";

export interface WebUIConfig {
  port?: number;
  staticDir?: string;
}

/**
 * Create and configure the WebUI Hono application
 */
export function createWebUIApp(config?: WebUIConfig): Hono {
  const app = new Hono();

  // CORS for development
  app.use("*", cors({
    origin: "*",
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  }));

  app.use(logger());

  // Health check
  app.get("/health", (c) => c.json({ status: "ok", service: "webui" }));

  // API endpoint for chat
  app.post("/api/chat", async (c) => {
    try {
      const body = await c.req.json();
      const { message, history, sessionId } = body;

      if (!message) {
        return c.json({ error: "Message is required" }, 400);
      }

      // Import the router dynamically to avoid circular deps
      const { handleMessage } = await import("../agents/index.js");
      const result = await handleMessage(message, { sessionId, history });

      return c.json({
        success: true,
        mode: result.mode,
        response: result.response,
      });
    } catch (error: any) {
      console.error("Chat API error:", error);
      return c.json({ error: error.message || "Internal server error" }, 500);
    }
  });

  // Streaming chat endpoint
  app.post("/api/chat/stream", async (c) => {
    try {
      const body = await c.req.json();
      const { message, history, sessionId } = body;

      if (!message) {
        return c.json({ error: "Message is required" }, 400);
      }

      const { routeMessage, streamModeResponse } = await import("../agents/router.js");
      const routing = await routeMessage(message, history);
      const stream = streamModeResponse(message, routing.mode, history);

      const encoder = new TextEncoder();
      let closed = false;

      const readable = new ReadableStream({
        async start(controller: ReadableStreamDefaultController) {
          try {
            for await (const chunk of stream) {
              if (closed) break;
              const data = `data: ${JSON.stringify({ type: "token", content: chunk })}\n\n`;
              controller.enqueue(encoder.encode(data));
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "done" })}\n\n`));
          } catch (error) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message: String(error) })}\n\n`));
          } finally {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "close" })}\n\n`));
            controller.close();
          }
        },
        cancel() { closed = true; },
      });

      return new Response(readable, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Connection": "keep-alive",
        },
      });
    } catch (error: any) {
      console.error("Stream API error:", error);
      return c.json({ error: error.message || "Internal server error" }, 500);
    }
  });

  // Session management
  app.post("/api/session", async (c) => {
    const { createNewSession: createSession } = await import("../hooks/useSession.js");
    const body = await c.req.json().catch(() => ({}));
    const sessionId = createSession(body?.name);
    return c.json({ sessionId });
  });

  app.get("/api/session/:id", async (c) => {
    const { getSession } = await import("../hooks/useSession.js");
    const session = getSession(c.req.param("id"));
    if (!session) {
      return c.json({ error: "Session not found" }, 404);
    }
    return c.json(session);
  });

  return app;
}

/**
 * Start the WebUI server
 */
export async function startWebUI(config?: WebUIConfig): Promise<void> {
  const { createWebUIApp } = await import("./app.js");
  const { initAgent } = await import("../agents/index.js");

  console.log("Initializing agent...");
  await initAgent();

  const app = createWebUIApp();
  const port = config?.port || getApiPort();

  console.log(`\n🟢 WebUI server ready!`);
  console.log(`   HTTP API: http://localhost:${port}`);
  console.log(`   Chat API: POST http://localhost:${port}/api/chat`);
  console.log(`   Streaming: POST http://localhost:${port}/api/chat/stream`);
}

/**
 * WebUI middleware for attaching to existing Hono server
 */
export function webUIMiddleware() {
  return async (c: any, next: any) => {
    // Handle WebUI routes if path matches
    if (c.req.path.startsWith("/api/chat") || c.req.path.startsWith("/api/session")) {
      const { createWebUIApp } = await import("./app.js");
      const app = createWebUIApp();
      return app.fetch(c.req, {} as any);
    }
    await next();
  };
}