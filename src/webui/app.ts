/**
 * WebUI App - Standalone Hono application serving the Assistant-UI web interface
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { html } from "hono/html";
import { getApiPort } from "../config/index.js";
import { handleMessage, initAgent } from "../agents/index.js";
import { routeMessage, streamModeResponse } from "../agents/router.js";

/**
 * HTML template for the WebUI
 */
const WEBUI_HTML = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Lucky AI - Web Interface</title>
  <style>
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    body {
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      padding: 20px;
    }

    #root {
      max-width: 900px;
      margin: 0 auto;
      height: calc(100vh - 40px);
    }

    .container {
      background: white;
      border-radius: 16px;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 24px;
      text-align: center;
    }

    .header h1 {
      font-size: 24px;
      font-weight: 700;
      margin-bottom: 4px;
    }

    .header p {
      font-size: 14px;
      opacity: 0.9;
    }

    .chat-container {
      flex: 1;
      overflow-y: auto;
      padding: 20px;
      background: #f8f9fa;
    }

    .message {
      margin-bottom: 16px;
      display: flex;
      flex-direction: column;
    }

    .message.user {
      align-items: flex-end;
    }

    .message.assistant {
      align-items: flex-start;
    }

    .message-content {
      max-width: 80%;
      padding: 12px 16px;
      border-radius: 16px;
      word-wrap: break-word;
    }

    .message.user .message-content {
      background: #007bff;
      color: white;
      border-bottom-right-radius: 4px;
    }

    .message.assistant .message-content {
      background: white;
      border: 1px solid #e0e0e0;
      color: #333;
      border-bottom-left-radius: 4px;
    }

    .message-role {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      margin-bottom: 4px;
      color: #666;
    }

    .message.user .message-role {
      text-align: right;
    }

    .empty-state {
      text-align: center;
      color: #999;
      padding: 60px 20px;
    }

    .empty-state h3 {
      font-size: 18px;
      margin-bottom: 8px;
      color: #666;
    }

    .input-container {
      padding: 16px 20px;
      background: white;
      border-top: 1px solid #e0e0e0;
      display: flex;
      gap: 12px;
    }

    .message-input {
      flex: 1;
      padding: 12px 16px;
      border: 1px solid #e0e0e0;
      border-radius: 24px;
      font-size: 14px;
      font-family: inherit;
      resize: none;
      outline: none;
      transition: border-color 0.2s;
    }

    .message-input:focus {
      border-color: #667eea;
    }

    .send-button {
      padding: 12px 24px;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      border: none;
      border-radius: 24px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: opacity 0.2s, transform 0.1s;
    }

    .send-button:hover:not(:disabled) {
      opacity: 0.9;
    }

    .send-button:active:not(:disabled) {
      transform: scale(0.98);
    }

    .send-button:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .typing-indicator {
      display: flex;
      gap: 4px;
      padding: 16px;
    }

    .typing-dot {
      width: 8px;
      height: 8px;
      background: #999;
      border-radius: 50%;
      animation: typing 1.4s infinite;
    }

    .typing-dot:nth-child(2) {
      animation-delay: 0.2s;
    }

    .typing-dot:nth-child(3) {
      animation-delay: 0.4s;
    }

    @keyframes typing {
      0%, 60%, 100% { transform: translateY(0); opacity: 0.6; }
      30% { transform: translateY(-4px); opacity: 1; }
    }

    .error-message {
      background: #fff3f3;
      border: 1px solid #dc3545;
      color: #dc3545;
      padding: 12px 16px;
      border-radius: 8px;
      margin-bottom: 16px;
    }
  </style>
</head>
<body>
  <div id="root">
    <div class="container">
      <div class="header">
        <h1>Lucky AI</h1>
        <p>Multi-Agent AI Assistant with Chat & Task modes</p>
      </div>

      <div class="chat-container" id="chat-container">
        <div class="empty-state" id="empty-state">
          <h3>Welcome to Lucky AI</h3>
          <p>Start a conversation by typing a message below</p>
        </div>
        <div id="messages"></div>
        <div class="typing-indicator" id="typing" style="display: none;">
          <div class="typing-dot"></div>
          <div class="typing-dot"></div>
          <div class="typing-dot"></div>
        </div>
      </div>

      <div class="input-container">
        <textarea
          class="message-input"
          id="message-input"
          placeholder="Type your message... (Enter to send, Shift+Enter for new line)"
          rows="1"
        ></textarea>
        <button class="send-button" id="send-button">Send</button>
      </div>
    </div>
  </div>

  <script>
    const chatContainer = document.getElementById('chat-container');
    const messagesDiv = document.getElementById('messages');
    const emptyState = document.getElementById('empty-state');
    const messageInput = document.getElementById('message-input');
    const sendButton = document.getElementById('send-button');
    const typingIndicator = document.getElementById('typing');

    let messages = [];
    let isLoading = false;

    function scrollToBottom() {
      chatContainer.scrollTop = chatContainer.scrollHeight;
    }

    function createMessageElement(role, content) {
      const div = document.createElement('div');
      div.className = 'message ' + role;
      div.innerHTML = '
        <div class="message-role">' + (role === 'user' ? 'You' : 'Lucky') + '</div>
        <div class="message-content">' + escapeHtml(content) + '</div>
      ';
      return div;
    }

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text;
      return div.innerHTML;
    }

    function renderMessages() {
      messagesDiv.innerHTML = '';
      messages.forEach(msg => {
        messagesDiv.appendChild(createMessageElement(msg.role, msg.content));
      });
      scrollToBottom();
    }

    async function sendMessage() {
      const content = messageInput.value.trim();
      if (!content || isLoading) return;

      // Add user message
      messages.push({ role: 'user', content });
      renderMessages();
      emptyState.style.display = 'none';
      messageInput.value = '';
      isLoading = true;
      sendButton.disabled = true;
      typingIndicator.style.display = 'flex';

      try {
        const response = await fetch('/api/chat/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: content,
            history: messages.slice(0, -1).map(m => ({ role: m.role, content: m.content }))
          })
        });

        if (!response.ok) {
          throw new Error('HTTP error: ' + response.status);
        }

        // Create assistant message placeholder
        messages.push({ role: 'assistant', content: '' });
        const assistantMsgIndex = messages.length - 1;
        renderMessages();

        const reader = response.body.getReader();
        const decoder = new TextDecoder();

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const chunk = decoder.decode(value, { stream: true });
          const lines = chunk.split('\\n');

          for (const line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const data = JSON.parse(line.slice(6));
                if (data.type === 'token' && data.content) {
                  messages[assistantMsgIndex].content += data.content;
                  renderMessages();
                } else if (data.type === 'done' || data.type === 'close') {
                  break;
                }
              } catch (e) {
                // Skip invalid JSON
              }
            }
          }
        }

        if (!messages[assistantMsgIndex].content) {
          messages[assistantMsgIndex].content = 'No response';
        }
      } catch (error) {
        messages.push({ role: 'assistant', content: 'Error: ' + error.message });
      } finally {
        isLoading = false;
        sendButton.disabled = false;
        typingIndicator.style.display = 'none';
        renderMessages();
      }
    }

    sendButton.addEventListener('click', sendMessage);
    messageInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });

    // Focus input on load
    messageInput.focus();
  </script>
</body>
</html>
`;

/**
 * Create the WebUI Hono application with all routes
 */
export function createWebUIApp(): Hono {
  const app = new Hono();

  // CORS
  app.use("*", cors({
    origin: "*",
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  }));

  app.use(logger());

  // Serve the web UI HTML
  app.get("/", (c) => c.html(WEBUI_HTML));

  // Health check
  app.get("/health", (c) => c.json({ status: "ok", service: "webui" }));

  // Chat API endpoint
  app.post("/api/chat", async (c) => {
    try {
      const body = await c.req.json();
      const { message, history } = body;

      if (!message) {
        return c.json({ error: "Message is required" }, 400);
      }

      const result = await handleMessage(message, { history });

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

  // Streaming chat endpoint (SSE)
  app.post("/api/chat/stream", async (c) => {
    try {
      const body = await c.req.json();
      const { message, history } = body;

      if (!message) {
        return c.json({ error: "Message is required" }, 400);
      }

      const routing = await routeMessage(message, history);
      const stream = streamModeResponse(message, routing.mode, history);

      const encoder = new TextEncoder();
      let closed = false;

      const readable = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of stream) {
              if (closed) break;
              const data = `data: ${JSON.stringify({ type: "token", content: chunk })}\n\n`;
              controller.enqueue(encoder.encode(data));
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "done" })}\n\n`));
          } catch (error: any) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "error", message: error.message })}\n\n`));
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

  return app;
}

/**
 * Start the WebUI server
 */
export async function startWebUI(port?: number): Promise<void> {
  const app = createWebUIApp();

  // Initialize agent
  console.log("Initializing agent...");
  await initAgent();

  const listenPort = port || getApiPort();

  console.log(`\n🟢 WebUI server ready!`);
  console.log(`   URL: http://localhost:${listenPort}`);
  console.log(`   Chat API: POST http://localhost:${listenPort}/api/chat`);
  console.log(`   Streaming: POST http://localhost:${listenPort}/api/chat/stream`);

  // Note: In Bun, you can use app.fetch directly with Bun.listen()
  // For Node.js, you'd use a different server adapter
  // This is designed for Bun runtime

  return;
}