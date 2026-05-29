import { Hono } from "hono";
import { getApiPort } from "@/config/index.js";
import {
  createSession,
  getSession,
  addMessage,
  getSessionHistory,
  getOrCreateSession as recoverSession,
  setActiveSession,
  listSessions,

} from "./session.js";
import { invoke, getChatAgent, getToolNames } from "@/agents/index.js";

// WebSocket message types
export type WSMessageType = "message" | "token" | "tool_call" | "tool_result" | "done" | "error" | "session_info";

export interface WSIncomingMessage {
  type: "message";
  content: string;
  session_id?: string;
  stream?: boolean;
}

export interface WSOutgoingMessage {
  type: WSMessageType;
  content?: string;
  session_id?: string;
  tool_call?: {
    name: string;
    input: Record<string, unknown>;
  };
  tool_result?: {
    name: string;
    result: string;
  };
  error?: string;
  summary?: string;
}

// WebSocket connection storage
interface WSConnection {
  id: string;
  sessionId: string;
  socket: any;
  createdAt: number;
}

const connections = new Map<string, WSConnection>();

// Initialize Hono app for WebSocket
const app = new Hono();

// Health check endpoint
app.get("/health", (c) => c.json({ status: "ok", service: "websocket" }));

// WebSocket endpoint handler
app.use("/v1/chat", async (c) => {
  // Upgrade to WebSocket using hono/ws or native
  const upgradeHeader = c.req.header("Upgrade");

  if (!upgradeHeader || upgradeHeader !== "websocket") {
    return c.json({ error: "Expected WebSocket upgrade" }, 426);
  }

  // Get session_id from query params for session recovery
  const url = new URL(c.req.url);
  const sessionIdParam = url.searchParams.get("session_id");

  // Handle WebSocket upgrade
  const res = await (c.env as any).handleWebSocket(c.req.raw);

  if (!res) {
    return c.json({ error: "WebSocket not supported" }, 500);
  }

  return res;
});

// Process incoming message and stream response
async function processMessage(
  content: string,
  sessionId: string,
  sendFn: (msg: WSOutgoingMessage) => Promise<void>
): Promise<void> {
  try {
    // Add user message to session
    addMessage(sessionId, {
      role: "user",
      content,
    });

    // Send session info
    const session = getSession(sessionId);
    if (session) {
      await sendFn({
        type: "session_info",
        session_id: sessionId,
        content: `Session: ${session.config.id}`,
      });
    }

    // Get conversation history for context
    const history = getSessionHistory(sessionId, 50);
    const historyText = history
      .map(m => `${m.id[2] === "HumanMessage" ? "user" : "assistant"}: ${m.kwargs?.content || ""}`)
      .join("\n");

    // Build prompt with history
    const prompt = history.length > 0
      ? `Previous conversation:\n${historyText}\n\nUser: ${content}`
      : content;

    // Stream tokens from agent
    let fullResponse = "";

    try {
      // Use streaming if available
      const stream = await invoke(prompt, { sessionId, streaming: true });

      for await (const token of stream) {
        if (typeof token === "string") {
          fullResponse += token;
          await sendFn({ type: "token", content: token, session_id: sessionId });
        } else {
          await sendFn({ type: (token as any).type, content: JSON.stringify(token), session_id: sessionId });
        }
      }
    } catch {
      // Fallback to non-streaming
      const response = await invoke(prompt, { sessionId });
      fullResponse = response;

      await sendFn({
        type: "token",
        content: response,
        session_id: sessionId,
      });
    }

    // Add assistant message to session
    addMessage(sessionId, {
      role: "assistant",
      content: fullResponse,
    });

    // Send done
    await sendFn({
      type: "done",
      session_id: sessionId,
      summary: `Response complete (${fullResponse.length} chars)`,
    });

  } catch (error) {
    await sendFn({
      type: "error",
      error: error instanceof Error ? error.message : String(error),
      session_id: sessionId,
    });
  }
}

// Start WebSocket server
export async function startWebSocketServer(port?: number): Promise<void> {
  const wsPort = port || getApiPort();

  console.log(`WebSocket server would run on ws://localhost:${wsPort}/v1/chat`);
  console.log("Note: WebSocket requires Bun or a compatible runtime with WS support");
}

// Handle WebSocket message
export function handleWSMessage(
  connectionId: string,
  rawMessage: string | object
): void {
  const conn = connections.get(connectionId);
  if (!conn) return;

  let message: WSIncomingMessage;

  if (typeof rawMessage === "string") {
    try {
      message = JSON.parse(rawMessage);
    } catch {
      // Send error back
      return;
    }
  } else {
    message = rawMessage as WSIncomingMessage;
  }

  if (message.type === "message") {
    const sessionId = message.session_id || conn.sessionId;

    // Process message asynchronously (don't await, let it stream)
    processMessage(
      message.content,
      sessionId,
      async (outMsg) => {
        // Send message to WebSocket client
        const ws = getWSByConnectionId(connectionId);
        if (ws) {
          ws.send(JSON.stringify(outMsg));
        }
      }
    ).catch(console.error);
  }
}

// Get WebSocket by connection ID
function getWSByConnectionId(connectionId: string): any {
  const conn = connections.get(connectionId);
  return conn?.socket;
}

// Register a new WebSocket connection
export function registerConnection(socket: any, sessionId?: string): string {
  const connectionId = crypto.randomUUID();
  const finalSessionId = sessionId || createSession(crypto.randomUUID()).id;

  connections.set(connectionId, {
    id: connectionId,
    sessionId: finalSessionId,
    socket,
    createdAt: Date.now(),
  });

  return connectionId;
}

// Unregister a WebSocket connection
export function unregisterConnection(connectionId: string): void {
  connections.delete(connectionId);
}

// Get connection count
export function getConnectionCount(): number {
  return connections.size;
}

// Get all connections
export function getConnections(): Array<{ id: string; sessionId: string; createdAt: number }> {
  return Array.from(connections.values()).map(c => ({
    id: c.id,
    sessionId: c.sessionId,
    createdAt: c.createdAt,
  }));
}

// List active sessions via WebSocket
export function listActiveSessions(): Array<{ connectionId: string; sessionId: string }> {
  return Array.from(connections.entries()).map(([connId, conn]) => ({
    connectionId: connId,
    sessionId: conn.sessionId,
  }));
}

// Broadcast message to all connections in a session
export async function broadcastToSession(
  sessionId: string,
  message: WSOutgoingMessage
): Promise<number> {
  let count = 0;

  for (const conn of connections.values()) {
    if (conn.sessionId === sessionId) {
      conn.socket.send(JSON.stringify(message));
      count++;
    }
  }

  return count;
}

// Send to specific connection
export function sendToConnection(connectionId: string, message: WSOutgoingMessage): boolean {
  const conn = connections.get(connectionId);
  if (!conn) return false;

  conn.socket.send(JSON.stringify(message));
  return true;
}

// Export Hono app for integration with server
export function getWebSocketApp(): Hono {
  return app;
}

// Export connection management
export { connections };