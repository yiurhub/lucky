export const openapiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Lucky API",
    version: "0.1.0",
    description: "AI assistant API — chat with the agent.",
  },
  servers: [{ url: "http://localhost:14521", description: "Local" }],
  tags: [
    { name: "Health" },
    { name: "Chat" },
  ],
  paths: {
    "/health": {
      get: {
        tags: ["Health"],
        summary: "Server health check",
        operationId: "health",
        responses: {
          "200": {
            description: "Server status",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", example: "ok" },
                    agent: { type: "string", example: "ready" },
                    connections: { type: "integer", example: 0 },
                    sessions: { type: "integer", example: 2 },
                  },
                },
              },
            },
          },
        },
      },
    },

    "/api/v1/chat": {
      post: {
        tags: ["Chat"],
        summary: "Send a message to the AI agent",
        description: "Non-streaming by default. Set `stream: true` for SSE streaming.",
        operationId: "chat",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["message"],
                properties: {
                  sessionId: {
                    type: "string", default: "main",
                    description: "Session ID for conversation context",
                    example: "main",
                  },
                  message: {
                    type: "string",
                    description: "User message to the agent",
                    example: "Hello, how are you?",
                  },
                  stream: {
                    type: "boolean", default: false,
                    description: "Enable SSE streaming response",
                    example: false,
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Non-streaming: JSON with response. Streaming: SSE event stream.",
          },
          "400": {
            description: "Invalid request",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { error: { type: "string" } },
                },
              },
            },
          },
          "500": {
            description: "Agent error",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { error: { type: "string" } },
                },
              },
            },
          },
        },
      },
    },
  },
} as const;
