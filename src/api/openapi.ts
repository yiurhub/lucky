import { zodToJsonSchema } from "zod-to-json-schema";
import { ChatRequestSchema, TTSRequestSchema } from "@/api/schemas.js";
import { getApiPort } from "@/config/index.js";

// Derive JSON Schemas from the same Zod schemas the route handlers
// validate against at runtime. This keeps the documentation contract
// in lock-step with the request handler — adding a field to the schema
// automatically updates the spec.
const chatRequestJson = zodToJsonSchema(ChatRequestSchema, { target: "openApi3" });
const ttsRequestJson = zodToJsonSchema(TTSRequestSchema, { target: "openApi3" });

export const openapiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Lucky API",
    version: "0.1.0",
    description: "AI assistant API — chat with the agent, text-to-speech synthesis.",
  },
  servers: [{ url: `http://localhost:${getApiPort()}`, description: "Local" }],
  tags: [
    { name: "Health" },
    { name: "Chat" },
    { name: "TTS" },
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
        description:
          "Non-streaming by default. Set `stream: true` for SSE streaming. " +
          "The `tools` array accepts OpenAI function-calling shapes for client-side " +
          "tools (e.g. live2d_expression) — when the LLM emits a matching tool call, " +
          "the server forwards it as a `tool_start` SSE chunk for the renderer to dispatch.",
        operationId: "chat",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: chatRequestJson as Record<string, unknown>,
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

    "/api/v1/tts": {
      post: {
        tags: ["TTS"],
        summary: "Synthesize speech from text",
        description:
          "Returns an `audio/mpeg` stream for the given text. The TTS engine is " +
          "selected server-side from `defaults.tts.primary` in `~/.lucky/config.json` " +
          "— clients do not pick the engine at request time. Supported engines include " +
          "Microsoft Edge (no credentials), OpenAI-compatible HTTP TTS, and any provider " +
          "with a TTS model whose request body shape is declared in the model config " +
          "(placeholders `:text` `:voice` `:speed` `:volume` `:pitch` get substituted from " +
          "this request). Audio responses are returned raw for `audio/*` content types; " +
          "JSON-wrapped providers (e.g. MiniMax T2A v2) have their hex audio extracted " +
          "automatically.",
        operationId: "tts",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: ttsRequestJson as Record<string, unknown>,
            },
          },
        },
        responses: {
          "200": {
            description: "Synthesized audio bytes.",
            content: {
              "audio/mpeg": {
                schema: { type: "string", format: "binary" },
              },
            },
            headers: {
              "Content-Length": {
                schema: { type: "integer" },
                description: "Audio payload size in bytes.",
              },
              "Cache-Control": {
                schema: { type: "string" },
                description: "Always `no-store` — TTS responses are not cached.",
              },
            },
          },
          "400": {
            description: "Invalid request or unknown TTS engine",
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
            description: "TTS provider error",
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