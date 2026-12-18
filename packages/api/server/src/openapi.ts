// The OpenAPI document served at /openapi.json and rendered at /docs.
//
// ONE entry per route the API mounts — the whole surface, not a sample. When a
// route is added, renamed or its body changes, this file changes in the same
// commit: the spec is the contract other tools read, and a stale path is worse
// than a missing one. `pnpm --filter lucky selfcheck` checks that every route
// the routers mount has an entry here (see openapi.selfcheck.mts).
//
// Shapes are written by hand rather than derived from the route's Zod schema
// where a route has none (most read endpoints return assembled JSON); the
// request bodies that DO have a schema are derived from it, so a field added
// to the schema reaches the spec with no edit here.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { zodToJsonSchema } from 'zod-to-json-schema'
import { ChatRequestSchema, CreateEngineSchema, TTSRequestSchema, UpdateEngineSchema } from './schemas.js'
import { getApiPort } from '@lucky/settings/store.js'

/** Lucky's version, read from the app package's manifest through node module
 *  resolution — the booted web tree has no repo root, only node_modules/lucky. */
function appVersion(): string {
  const manifest = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('lucky/package.json'), 'utf8')) as { version?: unknown }
  return typeof manifest.version === 'string' ? manifest.version : '0.0.0'
}

const chatRequestJson = zodToJsonSchema(ChatRequestSchema, { target: 'openApi3' })
const ttsRequestJson = zodToJsonSchema(TTSRequestSchema, { target: 'openApi3' })
const createEngineJson = zodToJsonSchema(CreateEngineSchema, { target: 'openApi3' })
const updateEngineJson = zodToJsonSchema(UpdateEngineSchema, { target: 'openApi3' })

/** Error envelope every 4xx/5xx shares. */
const errorResponse = {
  description: 'Request rejected.',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/Error' },
    },
  },
} as const

/** The shapes more than one route returns. Everything else is inline. */
const components = {
  schemas: {
    Error: {
      type: 'object',
      properties: { error: { type: 'string' }, details: {} },
      required: ['error'],
    },
    SessionConfig: {
      type: 'object',
      description:
        'A session as lucky stores it. `id` is the dsh session id — the durable-log key every route addresses. ' +
        '`model` empty means the session follows the global default (dsh `agentDefaultModel`).',
      properties: {
        id: { type: 'string' },
        persona: { type: 'string' },
        model: { type: 'string', description: '"provider/modelId", or "" for the global default.' },
        effort: {
          type: 'string',
          description: 'dsh per-model reasoning effort id, or "auto" for the model default.',
        },
        cwd: { type: 'string' },
        title: { type: 'string' },
        createdAt: { type: 'integer' },
        updatedAt: { type: 'integer' },
      },
      required: ['id', 'persona', 'model', 'effort', 'createdAt', 'updatedAt'],
    },
    SessionListItem: {
      allOf: [
        { $ref: '#/components/schemas/SessionConfig' },
        {
          type: 'object',
          properties: {
            active: { type: 'boolean', description: 'The backend’s active-session flag.' },
            blank: { type: 'boolean', description: 'dsh’s own “no turn yet” projection.' },
            boundPersona: { type: 'string' },
            firstPrompt: { type: 'string' },
            stats: { type: ['object', 'null'], description: 'Null when the dsh host has not answered.' },
            contextPressure: {
              type: ['object', 'null'],
              description: 'dsh’s context-pressure projection; null until a provider reports usage.',
            },
          },
        },
      ],
    },
    Provider: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        displayName: { type: 'string' },
        baseUrl: { type: 'string' },
        api: { type: 'string', description: 'Wire protocol id (openai_chat, anthropic, …).' },
        apiKey: { type: 'string', description: 'Masked by every read.' },
        icon: { type: 'string' },
        iconColor: { type: 'string' },
        category: { type: 'string' },
        websiteUrl: { type: 'string' },
        source: { type: 'string', enum: ['seed', 'local', 'default'] },
        models: { type: 'array', items: { type: 'object' } },
      },
      required: ['id', 'baseUrl', 'api', 'source', 'models'],
    },
    Persona: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        avatar: { type: 'string' },
        character: { type: 'string' },
        voice: { type: 'string' },
        ttsEngine: { type: 'string', description: 'The TTS engine this character speaks through; absent follows the global default.' },
        traits: { type: 'array', items: { type: 'string' } },
      },
      required: ['id', 'name'],
    },
    PermissionRule: {
      type: 'object',
      properties: {
        toolName: { type: 'string' },
        ruleContent: { type: 'string' },
        behavior: { type: 'string', enum: ['allow', 'deny', 'ask'] },
        createdAt: { type: 'integer' },
      },
      required: ['toolName', 'behavior'],
    },
    PermissionPreset: {
      type: 'object',
      description: 'One dsh permission preset: a sandbox mode bundled with an approval policy.',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        sandbox: { type: 'string', enum: ['read-only', 'workspace-write', 'danger-full-access'] },
        approval: { type: 'string', enum: ['ask', 'never'] },
        removable: { type: 'boolean', description: 'True only for a preset the user settings section can remove.' },
      },
      required: ['id', 'sandbox', 'approval', 'removable'],
    },
    PermissionSnapshot: {
      type: 'object',
      properties: {
        dshAvailable: { type: 'boolean' },
        preset: { type: 'string', nullable: true },
        session: { type: 'string' },
        defaultPreset: { type: 'string', nullable: true },
        presets: { type: 'array', items: { $ref: '#/components/schemas/PermissionPreset' } },
        sandboxes: { type: 'array', items: { type: 'string' } },
        approvals: { type: 'array', items: { type: 'string' } },
      },
      required: ['dshAvailable', 'session', 'presets'],
    },
    UsageResult: {
      type: 'object',
      description: 'One provider usage/balance answer. A provider that answered with a failure is still HTTP 200.',
      properties: {
        success: { type: 'boolean' },
        error: { type: 'string' },
        data: {
          type: ['array', 'null'],
          items: {
            type: 'object',
            properties: {
              planName: { type: ['string', 'null'] },
              remaining: { type: ['number', 'null'] },
              total: { type: ['number', 'null'] },
              used: { type: ['number', 'null'] },
              unit: { type: ['string', 'null'] },
              isValid: { type: 'boolean' },
              invalidMessage: { type: ['string', 'null'] },
              extra: {},
            },
          },
        },
      },
      required: ['success'],
    },
    GatewayLogEntry: {
      type: 'object',
      properties: {
        ts: { type: 'integer' },
        scope: { type: 'string' },
        level: { type: 'string', enum: ['debug', 'info', 'warn', 'error'] },
        text: { type: 'string' },
      },
      required: ['ts', 'scope', 'level', 'text'],
    },
    AgentRecord: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        id: { type: 'string' },
        status: { type: 'string' },
        model: { type: 'string' },
        persona: { type: 'string' },
      },
    },
    SkillEntry: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        enabled: { type: 'boolean' },
        source: { type: 'string' },
      },
    },
    McpServer: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        transport: { type: 'string', enum: ['stdio', 'http', 'sse'] },
        enabled: { type: 'boolean' },
        status: { type: 'string' },
      },
    },
  },
} as const

const jsonResponse = (description: string, schema: unknown): Record<string, unknown> => ({
  description,
  content: { 'application/json': { schema } },
})

/** Every path the API mounts, with the tag it publishes under. Written one
 *  entry per route; `openapi.selfcheck.mts` fails when a mounted route has no
 *  entry here. */
export const openapiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'Lucky API',
    version: appVersion(),
    description:
      'The backend API. Lucky runs on dsh: sessions, models, providers, skills, MCP servers and tools are ' +
      'dsh’s own objects, and these routes read and write them. Everything the desktop shell cannot do in the ' +
      'renderer is here.',
  },
  servers: [{ url: `http://127.0.0.1:${getApiPort()}`, description: 'Local' }],
  tags: [
    { name: 'Health', description: 'Readiness.' },
    { name: 'Chat', description: 'Turns and the agent bridge.' },
    { name: 'Sessions', description: 'dsh sessions: list, read, bind, mutate.' },
    { name: 'Agents', description: 'Named subagents.' },
    { name: 'Config', description: 'Gateway settings and the working directory.' },
    { name: 'Models', description: 'The model list and the global default.' },
    { name: 'Providers', description: 'Provider CRUD, catalog and usage.' },
    { name: 'Registries', description: 'Catalog registry sources.' },
    { name: 'Usage', description: 'Aggregated token/cost reporting.' },
    { name: 'Tools', description: 'The tool switchboard.' },
    { name: 'Skills', description: 'Installed skills and the hub.' },
    { name: 'MCP', description: 'MCP servers and their OAuth.' },
    { name: 'TTS', description: 'Speech synthesis and engine config.' },
    { name: 'Live2D', description: 'Model files and stage config.' },
    { name: 'References', description: 'Composer reference candidates.' },
    { name: 'Personas', description: 'Characters.' },
    { name: 'Permissions', description: 'Rule layers and dsh’s permission preset.' },
    { name: 'Memory', description: 'The knowledge graph.' },
    { name: 'Gateway', description: 'Platform bots.' },
    { name: 'OpenAI', description: 'OpenAI-compatible surface.' },
    { name: 'Plugins', description: 'Lucky-agent plugin install, remove, update and search.' },
    { name: 'Client plugins', description: 'Installed browser plugins and their bundles.' },
    { name: 'Agent updates', description: 'The configured agent implementation layer and its updates.' },
  ],
  paths: {
    // ── Health ────────────────────────────────────────────────────────
    '/health': {
      get: {
        tags: ['Health'],
        summary: 'Backend readiness',
        description:
          '`agent` is lucky’s agent registry; `host` is the dsh host’s boot phase. A session read needs ' +
          '`host: ready` — the listener binds before the boot phases run, so a session route reached while ' +
          '`host` is still `pending` finds no log and reports the session missing.',
        operationId: 'health',
        responses: {
          '200': jsonResponse('Current readiness.', {
            type: 'object',
            properties: {
              status: { type: 'string', example: 'ok' },
              agent: { type: 'string', enum: ['ready', 'not_initialized'] },
              host: { type: 'string', enum: ['pending', 'ready', 'failed'] },
            },
            required: ['status', 'agent', 'host'],
          }),
        },
      },
    },

    // ── Chat ──────────────────────────────────────────────────────────
    '/api/v1/chat': {
      post: {
        tags: ['Chat'],
        summary: 'Run one turn',
        description:
          'Non-streaming by default; `stream: true` returns SSE. A `resume` body delivers an approval/ask ' +
          'verdict to a parked turn instead of starting a new one.',
        operationId: 'chat',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: chatRequestJson as Record<string, unknown> } },
        },
        responses: {
          '200': { description: 'JSON `{ response, sessionId }`, or an SSE stream when `stream` was set.' },
          '400': errorResponse,
          '500': errorResponse,
        },
      },
    },
    '/api/v1/chat/attach': {
      get: {
        tags: ['Chat'],
        summary: 'Follow a session’s live wire frames',
        description:
          'SSE stream of the session’s `IResponseMessage` frames without starting a turn — a surface that ' +
          'renders turns dsh itself owns. Each turn is delimited by its own start/finish frames; the stream ' +
          'stays open across them until the client disconnects.',
        operationId: 'chatAttach',
        parameters: [
          { name: 'sessionId', in: 'query', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': { description: 'SSE stream of wire frames.' },
          '400': errorResponse,
        },
      },
    },
    '/api/v1/chat/health': {
      get: {
        tags: ['Chat'],
        summary: 'Agent + default model status',
        operationId: 'chatHealth',
        responses: {
          '200': jsonResponse('Ready.', { type: 'object' }),
          '503': jsonResponse('Agent or default model missing.', { type: 'object' }),
        },
      },
    },

    // ── Sessions ──────────────────────────────────────────────────────
    '/api/v1/sessions': {
      get: {
        tags: ['Sessions'],
        summary: 'List sessions',
        description:
          'Rows are assembled per session (stats, context pressure, persona binding). A blank session is ' +
          'listed only while it is the active one — dsh’s own presentation rule.',
        operationId: 'listSessions',
        responses: {
          '200': jsonResponse('Session rows.', {
            type: 'object',
            properties: {
              object: { type: 'string', const: 'list' },
              data: { type: 'array', items: { $ref: '#/components/schemas/SessionListItem' } },
              sessions: { type: 'array', items: { $ref: '#/components/schemas/SessionListItem' } },
              limit: { type: 'integer' },
              offset: { type: 'integer' },
              has_more: { type: 'boolean' },
            },
          }),
        },
      },
      post: {
        tags: ['Sessions'],
        summary: 'Create a session',
        description:
          'Idempotent on `id`. The row is established in dsh through `sessionController.create`, so it is ' +
          'listed from the first poll rather than after the first turn.',
        operationId: 'createSession',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: 'Omitted → a generated uuid.' },
                  persona: { type: 'string' },
                  model: { type: 'string', description: '"provider/modelId"; omitted → the global default.' },
                  cwd: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '201': jsonResponse('The created session.', { $ref: '#/components/schemas/SessionConfig' }),
          '400': errorResponse,
        },
      },
    },
    '/api/v1/sessions/active': {
      get: {
        tags: ['Sessions'],
        summary: 'Active session id',
        description: 'The process active-session flag; never folds the session logs.',
        operationId: 'getActiveSession',
        responses: { '200': jsonResponse('The active session id, or null.', { type: 'object' }) },
      },
    },
    '/api/v1/sessions/{id}': {
      get: {
        tags: ['Sessions'],
        summary: 'One session',
        operationId: 'getSession',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        responses: {
          '200': jsonResponse('The session.', {
            allOf: [
              { $ref: '#/components/schemas/SessionConfig' },
              {
                type: 'object',
                properties: {
                  active: { type: 'boolean' },
                  boundPersona: { type: 'string' },
                  reasoning: {
                    type: ['object', 'null'],
                    description: 'The bound model’s dsh reasoning vocabulary (efforts + defaultEffort).',
                  },
                },
              },
            ],
          }),
          '404': errorResponse,
        },
      },
      delete: {
        tags: ['Sessions'],
        summary: 'Delete a session',
        description: 'The session’s own notes go with it. `main` cannot be deleted.',
        operationId: 'deleteSession',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        responses: {
          '200': jsonResponse('Deleted.', { type: 'object', properties: { ok: { type: 'boolean' } } }),
          '400': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/api/v1/sessions/{id}/history': {
      get: {
        tags: ['Sessions'],
        summary: 'Full transcript',
        description: 'The archived rows, sliced to the segment after the most recent compaction.',
        operationId: 'sessionHistory',
        parameters: [
          { $ref: '#/components/parameters/SessionId' },
          { name: 'limit', in: 'query', schema: { type: 'integer' }, description: 'Keep the newest N.' },
        ],
        responses: {
          '200': jsonResponse('The transcript.', {
            type: 'object',
            properties: {
              id: { type: 'string' },
              count: { type: 'integer' },
              totalTokens: { type: 'integer' },
              currentTokens: { type: 'integer' },
              messages: { type: 'array', items: { type: 'object' } },
            },
          }),
          '404': errorResponse,
        },
      },
    },
    '/api/v1/sessions/{id}/messages': {
      get: {
        tags: ['Sessions'],
        summary: 'Cursor-paged transcript window',
        operationId: 'sessionMessages',
        parameters: [
          { $ref: '#/components/parameters/SessionId' },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 200 } },
          { name: 'before', in: 'query', schema: { type: 'string' }, description: 'Oldest loaded message id.' },
          { name: 'anchor_message_id', in: 'query', schema: { type: 'string' } },
          { name: 'content_mode', in: 'query', schema: { type: 'string', enum: ['compact', 'full'] } },
        ],
        responses: {
          '200': jsonResponse('One page.', {
            type: 'object',
            properties: {
              items: { type: 'array', items: { type: 'object' } },
              oldest_cursor: { type: ['string', 'null'] },
              newest_cursor: { type: ['string', 'null'] },
              has_more_before: { type: 'boolean' },
              has_more_after: { type: 'boolean' },
            },
          }),
          '404': errorResponse,
        },
      },
    },
    '/api/v1/sessions/{id}/stats': {
      get: {
        tags: ['Sessions'],
        summary: 'Token accounting for one session',
        operationId: 'sessionStats',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        responses: { '200': jsonResponse('The stats.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/sessions/{id}/usage': {
      get: {
        tags: ['Sessions'],
        summary: 'Cost, tokens and context fill',
        operationId: 'sessionUsage',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        responses: {
          '200': jsonResponse('Usage.', {
            type: 'object',
            properties: {
              cost: { type: 'number' },
              tokens: { type: 'object' },
              contextWindowFillPct: { type: 'number' },
              model: { type: 'string' },
            },
          }),
          '404': errorResponse,
        },
      },
    },
    '/api/v1/sessions/{id}/bind': {
      post: {
        tags: ['Sessions'],
        summary: 'Make this the active session',
        description: 'Moves the backend’s active-session flag and announces it on the bus to every window.',
        operationId: 'bindSession',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        responses: {
          '200': jsonResponse('Bound.', {
            type: 'object',
            properties: { ok: { type: 'boolean' }, activeId: { type: 'string' } },
          }),
          '404': errorResponse,
        },
      },
    },
    '/api/v1/sessions/{id}/reset': {
      post: {
        tags: ['Sessions'],
        summary: 'Drop the session’s caches',
        description: 'The dsh log is left intact.',
        operationId: 'resetSession',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        responses: {
          '200': jsonResponse('Reset.', { type: 'object', properties: { ok: { type: 'boolean' } } }),
          '404': errorResponse,
        },
      },
    },
    '/api/v1/sessions/{id}/model': {
      put: {
        tags: ['Sessions'],
        summary: 'Bind a model to the session',
        description: 'Through dsh’s own selection API. Takes effect on the NEXT turn.',
        operationId: 'setSessionModel',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { modelId: { type: 'string', description: '"provider/modelId".' } },
                required: ['modelId'],
              },
            },
          },
        },
        responses: { '200': jsonResponse('Bound.', { type: 'object' }), '400': errorResponse, '404': errorResponse, '500': errorResponse },
      },
    },
    '/api/v1/sessions/{id}/effort': {
      put: {
        tags: ['Sessions'],
        summary: 'Set the session’s reasoning effort',
        description: 'dsh’s own vocabulary; "auto" clears the override so the model default applies.',
        operationId: 'setSessionEffort',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { effort: { type: 'string' } }, required: ['effort'] },
            },
          },
        },
        responses: { '200': jsonResponse('Set.', { type: 'object' }), '400': errorResponse, '404': errorResponse, '500': errorResponse },
      },
    },
    '/api/v1/sessions/{id}/persona': {
      get: {
        tags: ['Sessions'],
        summary: 'Read the bound persona',
        operationId: 'getSessionPersona',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        responses: {
          '200': jsonResponse('The persona.', {
            type: 'object',
            properties: { sessionId: { type: 'string' }, persona: { $ref: '#/components/schemas/Persona' } },
          }),
        },
      },
      post: {
        tags: ['Sessions'],
        summary: 'Rebind the persona without changing the active session',
        operationId: 'bindSessionPersona',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { persona: { type: 'string' } }, required: ['persona'] },
            },
          },
        },
        responses: { '200': jsonResponse('Bound.', { type: 'object' }), '400': errorResponse, '404': errorResponse },
      },
    },
    '/api/v1/sessions/{id}/truncate': {
      post: {
        tags: ['Sessions'],
        summary: 'Truncate at a message',
        description: 'The dsh log is append-only, so this reports `ok: false`.',
        operationId: 'truncateSession',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { fromMessageId: { type: 'string' } }, required: ['fromMessageId'] },
            },
          },
        },
        responses: { '200': jsonResponse('Outcome.', { type: 'object' }), '400': errorResponse, '404': errorResponse },
      },
    },
    '/api/v1/sessions/{id}/messages/{msgId}': {
      delete: {
        tags: ['Sessions'],
        summary: 'Delete one message',
        description: 'The log is append-only, so this reports `ok: false`.',
        operationId: 'deleteSessionMessage',
        parameters: [
          { $ref: '#/components/parameters/SessionId' },
          { $ref: '#/components/parameters/MessageId' },
        ],
        responses: { '200': jsonResponse('Outcome.', { type: 'object' }), '404': errorResponse },
      },
      put: {
        tags: ['Sessions'],
        summary: 'Replace one message’s content',
        description: 'The log is append-only, so this reports `ok: false`.',
        operationId: 'replaceSessionMessage',
        parameters: [
          { $ref: '#/components/parameters/SessionId' },
          { $ref: '#/components/parameters/MessageId' },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
            },
          },
        },
        responses: { '200': jsonResponse('Outcome.', { type: 'object' }), '400': errorResponse, '404': errorResponse },
      },
    },

    // ── Agents ────────────────────────────────────────────────────────
    '/api/v1/agents': {
      get: {
        tags: ['Agents'],
        summary: 'List named agents',
        operationId: 'listAgents',
        responses: {
          '200': jsonResponse('Agents.', { type: 'array', items: { $ref: '#/components/schemas/AgentRecord' } }),
        },
      },
      post: {
        tags: ['Agents'],
        summary: 'Create an agent',
        operationId: 'createAgent',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '201': jsonResponse('Created.', { $ref: '#/components/schemas/AgentRecord' }), '400': errorResponse },
      },
    },
    '/api/v1/agents/{name}': {
      get: {
        tags: ['Agents'],
        summary: 'One agent',
        operationId: 'getAgent',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        responses: { '200': jsonResponse('The agent.', { $ref: '#/components/schemas/AgentRecord' }), '404': errorResponse },
      },
      put: {
        tags: ['Agents'],
        summary: 'Update an agent',
        operationId: 'updateAgent',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Updated.', { $ref: '#/components/schemas/AgentRecord' }), '404': errorResponse },
      },
      delete: {
        tags: ['Agents'],
        summary: 'Delete an agent',
        operationId: 'deleteAgent',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        responses: { '200': jsonResponse('Deleted.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/agents/{name}/cwd': {
      put: {
        tags: ['Agents'],
        summary: 'Set an agent’s working directory',
        operationId: 'setAgentCwd',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Set.', { type: 'object' }), '404': errorResponse },
      },
    },

    // ── Config ────────────────────────────────────────────────────────
    '/api/v1/config/export': {
      get: {
        tags: ['Config'],
        summary: 'Export the whole config file',
        operationId: 'exportConfig',
        responses: { '200': jsonResponse('`config.json` as stored.', { type: 'object' }) },
      },
    },
    '/api/v1/config/cwd': {
      get: {
        tags: ['Config'],
        summary: 'The default working directory and the dsh workspaces',
        operationId: 'getCwdConfig',
        responses: {
          '200': jsonResponse('Configured cwd + known workspaces.', {
            type: 'object',
            properties: {
              cwd: { type: 'string' },
              workspaces: {
                type: ['array', 'null'],
                description: 'Null until the dsh host has registered its workspaces.',
                items: {
                  type: 'object',
                  properties: { path: { type: 'string' }, title: { type: 'string' } },
                },
              },
            },
          }),
        },
      },
      put: {
        tags: ['Config'],
        summary: 'Set the default working directory',
        description: 'The backend refuses a path that is not an existing directory.',
        operationId: 'setDefaultCwd',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { cwd: { type: 'string' } }, required: ['cwd'] },
            },
          },
        },
        responses: { '200': jsonResponse('Stored.', { type: 'object' }), '400': errorResponse },
      },
    },

    // ── Models ────────────────────────────────────────────────────────
    '/api/v1/models': {
      get: {
        tags: ['Models'],
        summary: 'Every configured model',
        description: '`defaultModel` is dsh’s global default, read live.',
        operationId: 'listModels',
        responses: {
          '200': jsonResponse('Models + default.', {
            type: 'object',
            properties: {
              defaultModel: { type: 'string' },
              models: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    provider: { type: 'string' },
                    contextWindow: { type: 'integer' },
                    maxTokens: { type: 'integer' },
                    displayName: { type: 'string' },
                  },
                },
              },
            },
          }),
        },
      },
    },

    // ── Providers ─────────────────────────────────────────────────────
    '/api/v1/providers': {
      get: {
        tags: ['Providers'],
        summary: 'Effective providers + the global default',
        operationId: 'listProviders',
        responses: {
          '200': jsonResponse('Providers + default.', {
            type: 'object',
            properties: {
              providers: { type: 'array', items: { $ref: '#/components/schemas/Provider' } },
              defaultModel: { type: 'string', description: 'dsh’s global default.' },
            },
          }),
        },
      },
      post: {
        tags: ['Providers'],
        summary: 'Add a provider',
        operationId: 'addProvider',
        parameters: [{ $ref: '#/components/parameters/NameQuery' }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Provider' } } } },
        responses: { '201': jsonResponse('Added.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/providers/{name}': {
      put: {
        tags: ['Providers'],
        summary: 'Update a provider',
        operationId: 'updateProvider',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Provider' } } } },
        responses: { '200': jsonResponse('Updated.', { type: 'object' }), '400': errorResponse, '404': errorResponse },
      },
      delete: {
        tags: ['Providers'],
        summary: 'Delete a provider',
        operationId: 'removeProvider',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        responses: { '200': jsonResponse('Deleted.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/providers/{name}/default': {
      post: {
        tags: ['Providers'],
        summary: 'Make a model the global default',
        description: 'Through dsh’s own `agentDefaultModel.saveSelection` — the same call dsh’s picker makes.',
        operationId: 'setDefaultProvider',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { modelId: { type: 'string' } }, required: ['modelId'] },
            },
          },
        },
        responses: {
          '200': jsonResponse('Set.', { type: 'object', properties: { ok: { type: 'boolean' }, primary: { type: 'string' } } }),
          '400': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/api/v1/providers/{name}/usage': {
      get: {
        tags: ['Providers'],
        summary: 'Run the provider’s saved usage query',
        operationId: 'queryProviderUsage',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        responses: { '200': jsonResponse('The answer.', { $ref: '#/components/schemas/UsageResult' }), '502': errorResponse },
      },
      put: {
        tags: ['Providers'],
        summary: 'Save a usage query',
        operationId: 'saveProviderUsage',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Saved.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/providers/{name}/usage/test': {
      post: {
        tags: ['Providers'],
        summary: 'Run a usage query without saving it',
        operationId: 'testProviderUsage',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('The answer.', { $ref: '#/components/schemas/UsageResult' }) },
      },
    },
    '/api/v1/providers/catalog': {
      get: {
        tags: ['Providers'],
        summary: 'Search provider model catalogs (plugin-registered provider sources)',
        operationId: 'providerCatalog',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'source', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer' } },
          { name: 'offset', in: 'query', schema: { type: 'integer' } },
        ],
        responses: { '200': jsonResponse('Matches.', { type: 'object' }) },
      },
    },
    '/api/v1/providers/catalog/detail': {
      get: {
        tags: ['Providers'],
        summary: 'One catalog provider in depth',
        operationId: 'providerCatalogDetail',
        parameters: [
          { name: 'provider', in: 'query', schema: { type: 'string' }, required: true },
          { name: 'model', in: 'query', schema: { type: 'string' } },
          { name: 'source', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': jsonResponse('The preview.', { type: 'object' }) },
      },
    },
    '/api/v1/providers/sources': {
      get: {
        tags: ['Providers'],
        summary: 'Catalog registry sources',
        operationId: 'providerSources',
        responses: { '200': jsonResponse('Sources.', { type: 'object' }) },
      },
    },
    '/api/v1/providers/search': {
      get: {
        tags: ['Providers'],
        summary: 'Search the registry',
        operationId: 'searchProviders',
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Hits.', { type: 'object' }) },
      },
    },
    '/api/v1/providers/discover-models': {
      post: {
        tags: ['Providers'],
        summary: 'Ask a draft provider endpoint which models it serves',
        description:
          'Through the agent engine’s own model-discovery service; the draft base URL, protocol and key are used for this call only and never stored.',
        operationId: 'discoverProviderModels',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  provider: { type: 'string' },
                  baseURL: { type: 'string' },
                  api: { type: 'string' },
                  apiKey: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          '200': jsonResponse('Models the provider advertises.', {
            type: 'object',
            properties: {
              models: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    name: { type: 'string' },
                    contextWindow: { type: 'integer' },
                    maxTokens: { type: 'integer' },
                    inputModalities: { type: 'array', items: { type: 'string' } },
                  },
                },
              },
            },
          }),
          '400': errorResponse,
          '502': errorResponse,
          '503': errorResponse,
        },
      },
    },
    '/api/v1/providers/presets': {
      get: {
        tags: ['Providers'],
        summary: 'Provider presets (aggregated from plugin-registered provider sources)',
        operationId: 'providerPresets',
        responses: { '200': jsonResponse('Presets.', { type: 'object' }) },
      },
    },
    '/api/v1/providers/icons': {
      get: {
        tags: ['Providers'],
        summary: 'Icons offered by provider sources for the icon picker',
        description: 'Local cc-switch extraction supplies the icon catalog; each row carries its source icon URL.',
        operationId: 'providerIcons',
        responses: { '200': jsonResponse('Icons.', { type: 'object' }) },
      },
    },
    '/api/v1/providers/presets/icon/{source}/{slug}': {
      get: {
        tags: ['Providers'],
        summary: 'Preset icon bytes from a plugin provider source',
        operationId: 'providerPresetIcon',
        parameters: [
          { name: 'source', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'slug', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          '200': {
            description: 'Icon bytes.',
            content: {
              'image/svg+xml': { schema: { type: 'string', format: 'binary' } },
              'image/png': { schema: { type: 'string', format: 'binary' } },
            },
          },
          '404': errorResponse,
        },
      },
    },

    // ── Registries ────────────────────────────────────────────────────
    '/api/v1/registries': {
      get: {
        tags: ['Registries'],
        summary: 'Registry sources',
        operationId: 'getRegistries',
        responses: { '200': jsonResponse('Sources.', { type: 'object' }) },
      },
      put: {
        tags: ['Registries'],
        summary: 'Replace the registry sources',
        operationId: 'setRegistries',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Stored.', { type: 'object' }), '400': errorResponse },
      },
    },

    // ── Usage ─────────────────────────────────────────────────────────
    '/api/v1/usage/aggregate': {
      get: {
        tags: ['Usage'],
        summary: 'Bucketed usage totals',
        operationId: 'usageAggregate',
        parameters: [
          { name: 'days', in: 'query', schema: { type: 'integer' } },
          { name: 'session', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': jsonResponse('Aggregate.', { type: 'object' }) },
      },
    },
    '/api/v1/usage/session/{id}': {
      get: {
        tags: ['Usage'],
        summary: 'Usage for one session',
        operationId: 'usageBySession',
        parameters: [{ $ref: '#/components/parameters/SessionId' }],
        responses: { '200': jsonResponse('Usage.', { type: 'object' }) },
      },
    },
    '/api/v1/usage/request-logs': {
      get: {
        tags: ['Usage'],
        summary: 'The per-request ledger',
        operationId: 'usageRequestLogs',
        parameters: [
          { name: 'days', in: 'query', schema: { type: 'integer' } },
          { name: 'session', in: 'query', schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer' } },
          { name: 'offset', in: 'query', schema: { type: 'integer' } },
        ],
        responses: { '200': jsonResponse('Rows.', { type: 'object' }) },
      },
    },
    '/api/v1/usage/provider-stats': {
      get: {
        tags: ['Usage'],
        summary: 'Per-provider usage',
        operationId: 'usageProviderStats',
        responses: { '200': jsonResponse('Stats.', { type: 'object' }) },
      },
    },
    '/api/v1/usage/model-stats': {
      get: {
        tags: ['Usage'],
        summary: 'Per-model usage',
        operationId: 'usageModelStats',
        responses: { '200': jsonResponse('Stats.', { type: 'object' }) },
      },
    },
    '/api/v1/usage/trends': {
      get: {
        tags: ['Usage'],
        summary: 'Daily series',
        operationId: 'usageTrends',
        responses: { '200': jsonResponse('Series.', { type: 'object' }) },
      },
    },

    // ── Tools ─────────────────────────────────────────────────────────
    '/api/v1/tools': {
      get: {
        tags: ['Tools'],
        summary: 'The tool catalog with per-tool switches',
        operationId: 'listTools',
        responses: { '200': jsonResponse('Tools.', { type: 'object' }) },
      },
    },
    '/api/v1/tools/toggle': {
      post: {
        tags: ['Tools'],
        summary: 'Enable or disable a tool',
        operationId: 'toggleTool',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Toggled.', { type: 'object' }), '400': errorResponse },
      },
    },

    // ── Skills ────────────────────────────────────────────────────────
    '/api/v1/skills': {
      get: {
        tags: ['Skills'],
        summary: 'Installed skills',
        operationId: 'listSkills',
        responses: {
          '200': jsonResponse('Skills.', { type: 'array', items: { $ref: '#/components/schemas/SkillEntry' } }),
        },
      },
    },
    '/api/v1/skills/{name}': {
      get: {
        tags: ['Skills'],
        summary: 'One skill’s content',
        operationId: 'getSkill',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        responses: { '200': jsonResponse('The skill.', { type: 'object' }), '404': errorResponse },
      },
      delete: {
        tags: ['Skills'],
        summary: 'Uninstall a skill',
        operationId: 'deleteSkill',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        responses: { '200': jsonResponse('Deleted.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/skills/{name}/toggle': {
      post: {
        tags: ['Skills'],
        summary: 'Enable or disable a skill',
        operationId: 'toggleSkill',
        parameters: [{ $ref: '#/components/parameters/Name' }],
        responses: { '200': jsonResponse('Toggled.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/skills/install': {
      post: {
        tags: ['Skills'],
        summary: 'Install from the hub',
        operationId: 'installSkill',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '201': jsonResponse('Installed.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/skills/search': {
      get: {
        tags: ['Skills'],
        summary: 'Search the hub',
        operationId: 'searchSkills',
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Hits.', { type: 'object' }) },
      },
    },
    '/api/v1/skills/local-search': {
      get: {
        tags: ['Skills'],
        summary: 'Search installed skills',
        operationId: 'searchLocalSkills',
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Hits.', { type: 'object' }) },
      },
    },
    '/api/v1/skills/sources': {
      get: {
        tags: ['Skills'],
        summary: 'Hub sources',
        operationId: 'skillSources',
        responses: { '200': jsonResponse('Sources.', { type: 'object' }) },
      },
    },
    '/api/v1/skills/preview': {
      get: {
        tags: ['Skills'],
        summary: 'Preview a hub skill',
        operationId: 'previewSkill',
        parameters: [{ name: 'name', in: 'query', schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Preview.', { type: 'object' }) },
      },
    },

    // ── MCP ───────────────────────────────────────────────────────────
    '/api/v1/mcp': {
      get: {
        tags: ['MCP'],
        summary: 'Configured MCP servers',
        operationId: 'listMcp',
        responses: {
          '200': jsonResponse('Servers.', { type: 'array', items: { $ref: '#/components/schemas/McpServer' } }),
        },
      },
      post: {
        tags: ['MCP'],
        summary: 'Add an MCP server',
        operationId: 'addMcp',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '201': jsonResponse('Added.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/mcp/{id}': {
      put: {
        tags: ['MCP'],
        summary: 'Update an MCP server',
        operationId: 'updateMcp',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Updated.', { type: 'object' }), '404': errorResponse },
      },
      delete: {
        tags: ['MCP'],
        summary: 'Remove an MCP server',
        operationId: 'deleteMcp',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        responses: { '200': jsonResponse('Removed.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/mcp/{id}/toggle': {
      post: {
        tags: ['MCP'],
        summary: 'Enable or disable an MCP server',
        operationId: 'toggleMcp',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        responses: { '200': jsonResponse('Toggled.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/mcp/{id}/auth': {
      post: {
        tags: ['MCP'],
        summary: 'Start an OAuth authorization; the host opens the browser once the attempt publishes its URL',
        operationId: 'authMcp',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        responses: { '200': jsonResponse('Authorization URL or status.', { type: 'object' }) },
      },
    },
    '/api/v1/mcp/refresh': {
      get: {
        tags: ['MCP'],
        summary: 'Re-read every server',
        operationId: 'refreshMcp',
        responses: { '200': jsonResponse('Servers.', { type: 'object' }) },
      },
    },
    '/api/v1/mcp/search': {
      get: {
        tags: ['MCP'],
        summary: 'Search the MCP registry',
        operationId: 'searchMcp',
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Hits.', { type: 'object' }) },
      },
    },
    '/api/v1/mcp/sources': {
      get: {
        tags: ['MCP'],
        summary: 'Registry sources',
        operationId: 'mcpSources',
        responses: { '200': jsonResponse('Sources.', { type: 'object' }) },
      },
    },
    '/api/v1/mcp/preview': {
      get: {
        tags: ['MCP'],
        summary: 'Preview a registry entry',
        operationId: 'previewMcp',
        parameters: [{ name: 'id', in: 'query', schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Preview.', { type: 'object' }) },
      },
    },
    // ── TTS ───────────────────────────────────────────────────────────
    '/api/v1/tts': {
      post: {
        tags: ['TTS'],
        summary: 'Synthesize speech',
        description:
          'Returns audio bytes. The engine AND the voice are selected server-side: from the `sessionId` session’s ' +
          'persona card (`ttsEngine`, `voice`) when the body names one, else the active engine’s own voice, else ' +
          'that engine’s provider’s first built-in voice. An explicit `voice` in the body overrides the resolution. ' +
          'The API key is re-read from the provider store on every call (hot rotation).',
        operationId: 'tts',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: ttsRequestJson as Record<string, unknown> } },
        },
        responses: {
          '200': {
            description:
              'Synthesized audio bytes. An engine whose row names a `stream` mode answers PCM — `audio/pcm` with ' +
              'the rate and channel count in the content type — and every other engine answers its own container ' +
              '(`audio/mpeg`), whole-decode on the client. A `transcode` engine whose decoder cannot run here ' +
              'serves its own bytes and content type instead (the bundled wasm decoder always can; see ' +
              '`/api/v1/tts/decoders`).',
            content: {
              'audio/pcm': { schema: { type: 'string', format: 'binary' } },
              'audio/mpeg': { schema: { type: 'string', format: 'binary' } },
            },
          },
          '400': errorResponse,
          '500': errorResponse,
        },
      },
    },
    '/api/v1/tts/engines': {
      get: {
        tags: ['TTS'],
        summary: 'Available engines',
        operationId: 'listTtsEngines',
        responses: { '200': jsonResponse('Engines.', { type: 'object' }) },
      },
      post: {
        tags: ['TTS'],
        summary: 'Register an engine',
        description:
          'Registers one TTS engine. `stream` names how its audio arrives — `pcm` when the provider already ' +
          'answers raw PCM, `transcode` when it answers a compressed container the selected decoder turns into ' +
          'PCM — with the `rate` (default 24000) and `channels` (default 1) its bytes are decoded to.',
        operationId: 'addTtsEngine',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: createEngineJson as Record<string, unknown> } },
        },
        responses: { '201': jsonResponse('Added.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/tts/engines/{providerId}/{modelId}': {
      put: {
        tags: ['TTS'],
        summary: 'Update an engine binding',
        description:
          'Rewrites the engine’s row. A `stream` / `rate` / `channels` field is written when the body names a ' +
          'value; an absent one leaves the row’s own value alone. `stream: ""` clears the streaming mode and the ' +
          'format it declared, the way `voice: ""` clears the voice — the engine goes back to whole-file playback.',
        operationId: 'updateTtsEngine',
        parameters: [
          { name: 'providerId', in: 'path', schema: { type: 'string' }, required: true },
          { name: 'modelId', in: 'path', schema: { type: 'string' }, required: true },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: updateEngineJson as Record<string, unknown> } },
        },
        responses: { '200': jsonResponse('Updated.', { type: 'object' }), '404': errorResponse },
      },
      delete: {
        tags: ['TTS'],
        summary: 'Remove an engine binding',
        operationId: 'deleteTtsEngine',
        parameters: [
          { name: 'providerId', in: 'path', schema: { type: 'string' }, required: true },
          { name: 'modelId', in: 'path', schema: { type: 'string' }, required: true },
        ],
        responses: { '200': jsonResponse('Removed.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/tts/decoders': {
      get: {
        tags: ['TTS'],
        summary: 'Which decoder streaming engines decode with',
        description:
          'The selected decoder, whether an ffmpeg install is in flight, and every decoder this machine can run. ' +
          '`available: false` is a decoder the UI must not offer; `detail` is the row’s second line.',
        operationId: 'listTtsDecoders',
        responses: { '200': jsonResponse('Decoders.', { type: 'object' }) },
      },
      put: {
        tags: ['TTS'],
        summary: 'Select the decoder',
        description:
          'Writes `defaults.tts.decoder`. A decoder this machine cannot run is refused with 400 rather than ' +
          'selected, so a streaming engine never answers in a format the server cannot produce.',
        operationId: 'selectTtsDecoder',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { selected: { type: 'string', enum: ['wasm', 'ffmpeg'] } },
                required: ['selected'],
              },
            },
          },
        },
        responses: { '200': jsonResponse('Selected.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/tts/decoders/ffmpeg/install': {
      post: {
        tags: ['TTS'],
        summary: 'Install ffmpeg',
        description:
          'Starts the download of the ffmpeg build the ffmpeg decoder runs. `{ started: true }` once a download is ' +
          'in flight — which the decoders GET then reports as `installing` — and `{ ok: true }` when one already is.',
        operationId: 'installTtsFfmpeg',
        responses: { '200': jsonResponse('Started, or already in flight.', { type: 'object' }) },
      },
    },
    '/api/v1/tts/voices': {
      get: {
        tags: ['TTS'],
        summary: 'Voices a provider offers',
        description:
          'The voices for one provider — the user’s own list while they have one, the built-in table otherwise. ' +
          'Naming no provider answers every provider’s list at once, keyed by provider id.',
        operationId: 'listTtsVoices',
        parameters: [{ name: 'providerId', in: 'query', schema: { type: 'string' }, required: false }],
        responses: { '200': jsonResponse('Voices.', { type: 'object' }) },
      },
      post: {
        tags: ['TTS'],
        summary: 'Add a voice to a provider',
        description: 'Adds one voice to the provider’s list. An id the list already carries is refused.',
        operationId: 'addTtsVoice',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '201': jsonResponse('Added.', { type: 'object' }), '400': errorResponse, '409': errorResponse },
      },
    },
    '/api/v1/tts/voices/{providerId}/{voiceId}': {
      put: {
        tags: ['TTS'],
        summary: 'Edit a voice',
        description: 'Relabels one voice of a provider and rewrites its description. The id itself is the identity.',
        operationId: 'updateTtsVoice',
        parameters: [
          { name: 'providerId', in: 'path', schema: { type: 'string' }, required: true },
          { name: 'voiceId', in: 'path', schema: { type: 'string' }, required: true },
        ],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Edited.', { type: 'object' }), '400': errorResponse, '404': errorResponse },
      },
      delete: {
        tags: ['TTS'],
        summary: 'Remove a voice from a provider',
        description:
          'Removes one voice from the provider’s list. The written list is the resolved one, so removing a ' +
          'built-in shadows the built-in table from then on.',
        operationId: 'deleteTtsVoice',
        parameters: [
          { name: 'providerId', in: 'path', schema: { type: 'string' }, required: true },
          { name: 'voiceId', in: 'path', schema: { type: 'string' }, required: true },
        ],
        responses: { '200': jsonResponse('Removed.', { type: 'object' }), '404': errorResponse },
      },
    },

    // ── Live2D ────────────────────────────────────────────────────────
    '/api/v1/live2d/models': {
      get: {
        tags: ['Live2D'],
        summary: 'Installed models',
        operationId: 'listLive2dModels',
        responses: { '200': jsonResponse('Models.', { type: 'object' }) },
      },
    },
    '/api/v1/live2d/model': {
      get: {
        tags: ['Live2D'],
        summary: 'The default model',
        operationId: 'getLive2dModel',
        responses: { '200': jsonResponse('The model.', { type: 'object' }) },
      },
    },
    '/api/v1/live2d/files/*': {
      get: {
        tags: ['Live2D'],
        summary: 'Serve a model file',
        description:
          'One resolver, so the stage loads the same URL wherever it runs. The wildcard is the path under ' +
          '`~/.lucky/live2d/` — model json, textures, motion files.',
        operationId: 'live2dFile',
        responses: { '200': { description: 'The file.' }, '404': errorResponse },
      },
    },
    '/api/v1/live2d/dispatch': {
      post: {
        tags: ['Live2D'],
        summary: 'Dispatch a stage motion or expression',
        description: 'Publishes the intent on the backend bus; the pet window is the only executor.',
        operationId: 'dispatchLive2d',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Dispatched.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/live2d/prompt': {
      get: {
        tags: ['Live2D'],
        summary: 'The live2d stage system prompt',
        description: 'The text of dsh’s own user-global instructions file, `$DSH_HOME/AGENTS.md`.',
        operationId: 'getLive2dPrompt',
        responses: { '200': jsonResponse('The prompt.', { type: 'object' }) },
      },
      put: {
        tags: ['Live2D'],
        summary: 'Set the stage system prompt',
        description:
          'Rewrites that file atomically; dsh loads and injects it. An empty string clears it.',
        operationId: 'setLive2dPrompt',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Stored.', { type: 'object' }), '400': errorResponse },
      },
    },

    // ── References ────────────────────────────────────────────────────
    '/api/v1/file-references': {
      get: {
        tags: ['References'],
        summary: 'File-reference candidates for the composer',
        operationId: 'fileReferences',
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Candidates.', { type: 'array', items: { type: 'object' } }) },
      },
    },
    '/api/v1/session-references': {
      get: {
        tags: ['References'],
        summary: 'Session-reference candidates',
        operationId: 'sessionReferences',
        parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Candidates.', { type: 'array', items: { type: 'object' } }) },
      },
    },
    '/api/v1/commands': {
      get: {
        tags: ['References'],
        summary: 'Slash commands the dsh registry resolves',
        operationId: 'commandList',
        responses: { '200': jsonResponse('Commands.', { type: 'array', items: { type: 'object' } }) },
      },
    },

    // ── Personas ──────────────────────────────────────────────────────
    '/api/v1/personas': {
      get: {
        tags: ['Personas'],
        summary: 'Every persona',
        operationId: 'listPersonas',
        responses: {
          '200': jsonResponse('Every persona, each row carrying `hasAvatar`.', {
            type: 'object',
            properties: {
              personas: {
                type: 'array',
                items: {
                  allOf: [
                    { $ref: '#/components/schemas/Persona' },
                    { type: 'object', properties: { hasAvatar: { type: 'boolean' } } },
                  ],
                },
              },
            },
          }),
        },
      },
      post: {
        tags: ['Personas'],
        summary: 'Create a persona',
        operationId: 'createPersona',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: {
          '201': jsonResponse('Created.', {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              id: { type: 'string' },
              persona: { $ref: '#/components/schemas/Persona' },
            },
          }),
          '400': errorResponse,
          '409': errorResponse,
        },
      },
    },
    '/api/v1/personas/{id}': {
      put: {
        tags: ['Personas'],
        summary: 'Update a persona',
        operationId: 'updatePersona',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: {
          '200': jsonResponse('Updated.', {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              id: { type: 'string' },
              persona: { $ref: '#/components/schemas/Persona' },
            },
          }),
          '404': errorResponse,
        },
      },
      delete: {
        tags: ['Personas'],
        summary: 'Delete a persona',
        operationId: 'deletePersona',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        responses: { '200': jsonResponse('Deleted.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/personas/{id}/avatar': {
      get: {
        tags: ['Personas'],
        summary: 'The persona’s avatar bytes',
        operationId: 'getPersonaAvatar',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        responses: { '200': { description: 'Image bytes.' }, '404': errorResponse },
      },
      put: {
        tags: ['Personas'],
        summary: 'Set the persona’s avatar',
        operationId: 'setPersonaAvatar',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: {
          '200': jsonResponse('Stored.', {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              id: { type: 'string' },
              persona: { $ref: '#/components/schemas/Persona' },
            },
          }),
          '400': errorResponse,
        },
      },
    },

    // ── Permissions ───────────────────────────────────────────────────
    '/api/v1/permissions': {
      get: {
        tags: ['Permissions'],
        summary: 'Rules by layer',
        operationId: 'listPermissionRules',
        responses: { '200': jsonResponse('Rules.', { type: 'object' }) },
      },
      post: {
        tags: ['Permissions'],
        summary: 'Add a rule',
        operationId: 'addPermissionRule',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '201': jsonResponse('Added.', { $ref: '#/components/schemas/PermissionRule' }), '400': errorResponse },
      },
      delete: {
        tags: ['Permissions'],
        summary: 'Delete a rule',
        operationId: 'deletePermissionRule',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Deleted.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/permissions/match': {
      post: {
        tags: ['Permissions'],
        summary: 'Which rule a call would match',
        operationId: 'matchPermission',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('The match, if any.', { type: 'object' }) },
      },
    },
    '/api/v1/permissions/mode': {
      get: {
        tags: ['Permissions'],
        summary: 'dsh’s permission preset, as dsh advertises it',
        description: 'The options and their copy come from dsh’s own preset table — never a lucky-side list.',
        operationId: 'getPermissionMode',
        responses: {
          '200': jsonResponse('The snapshot.', { $ref: '#/components/schemas/PermissionSnapshot' }),
        },
      },
      put: {
        tags: ['Permissions'],
        summary: 'Switch dsh’s permission preset',
        description: 'Through the engine’s `ctx.permissions.set` seam — dsh’s own preset service behind it, the same call its picker makes.',
        operationId: 'setPermissionMode',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { preset: { type: 'string' } }, required: ['preset'] },
            },
          },
        },
        responses: { '200': jsonResponse('Switched.', { $ref: '#/components/schemas/PermissionSnapshot' }), '400': errorResponse },
      },
    },

    // ── Memory ────────────────────────────────────────────────────────
    '/api/v1/memory/graph': {
      get: {
        tags: ['Memory'],
        summary: 'The knowledge graph',
        operationId: 'memoryGraph',
        parameters: [{ name: 'session', in: 'query', schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Nodes and edges.', { type: 'object' }) },
      },
    },

    '/api/v1/memory/search': {
      get: {
        tags: ['Memory'],
        summary: 'Search L1/L2/L3 memory',
        description: 'Same projection the memory_search tool reads; hits carry layer, scene and source.',
        operationId: 'searchMemoryLayers',
        parameters: [
          { name: 'session', in: 'query', schema: { type: 'string' } },
          { name: 'q', in: 'query', schema: { type: 'string' }, required: true },
          { name: 'scope', in: 'query', schema: { type: 'string', enum: ['all', 'memory', 'user', 'knowledge'] } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 20 } },
        ],
        responses: { '200': jsonResponse('Ranked hits.', { type: 'object' }) },
      },
    },

    '/api/v1/memory/distill': {
      post: {
        tags: ['Memory'],
        summary: 'Consolidate L1 memory into L2 scenes and an L3 profile',
        description: 'One explicit LLM call over the session atoms; the source notes stay untouched and the result is stored beside them.',
        operationId: 'distillMemory',
        requestBody: {
          content: { 'application/json': { schema: { type: 'object', properties: { sessionId: { type: 'string' } } } } },
        },
        responses: { '200': jsonResponse('Stored distilled scenes and profile.', { type: 'object' }) },
      },
    },

    // ── Gateway ───────────────────────────────────────────────────────
    '/api/v1/gateway/status': {
      get: {
        tags: ['Gateway'],
        summary: 'Instance status, counters and the log ring',
        description: '503 with `available: false` while the dsh host boots.',
        operationId: 'gatewayStatus',
        responses: {
          '200': jsonResponse('Status.', { type: 'object' }),
          '503': jsonResponse('Host not up yet.', { type: 'object' }),
        },
      },
    },
    '/api/v1/gateway/logs': {
      get: {
        tags: ['Gateway'],
        summary: 'The in-memory log ring',
        operationId: 'gatewayLogs',
        responses: {
          '200': jsonResponse('Entries.', {
            type: 'object',
            properties: { logs: { type: 'array', items: { $ref: '#/components/schemas/GatewayLogEntry' } } },
          }),
        },
      },
    },
    '/api/v1/gateway/config': {
      get: {
        tags: ['Gateway'],
        summary: 'The gateway config, in the wire dialect',
        operationId: 'gatewayConfig',
        responses: { '200': jsonResponse('Config.', { type: 'object' }) },
      },
      put: {
        tags: ['Gateway'],
        summary: 'Replace the config and reconnect every instance',
        operationId: 'saveGatewayConfig',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Saved + fresh status.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/gateway/platforms/{id}/reconnect': {
      post: {
        tags: ['Gateway'],
        summary: 'Reconnect one instance',
        operationId: 'reconnectGatewayInstance',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        responses: { '200': jsonResponse('Reconnecting.', { type: 'object' }) },
      },
    },
    '/api/v1/gateway/platforms/{id}/session': {
      put: {
        tags: ['Gateway'],
        summary: 'Bind a session to one instance',
        operationId: 'setGatewaySession',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Bound.', { type: 'object' }), '404': errorResponse },
      },
    },
    '/api/v1/gateway/platforms/{id}/send': {
      post: {
        tags: ['Gateway'],
        summary: 'Send a message as one instance (text, plus its media references)',
        operationId: 'sendGatewayMessage',
        parameters: [{ name: 'id', in: 'path', schema: { type: 'string' }, required: true }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  text: { type: 'string', description: "The message text; media references in it (`MEDIA:<path>`, markdown, or a bare path/URL) ride the platform's media API." },
                  chatId: { type: 'string' },
                },
              },
            },
          },
        },
        responses: { '200': jsonResponse('Sent.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/gateway/platforms/{id}/credentials/{slot}': {
      get: {
        tags: ['Gateway'],
        summary: 'Whether a secret resolves (never the value)',
        operationId: 'getGatewayCredential',
        parameters: [
          { name: 'id', in: 'path', schema: { type: 'string' }, required: true },
          { name: 'slot', in: 'path', schema: { type: 'string' }, required: true },
        ],
        responses: { '200': jsonResponse('The reference’s state.', { type: 'object' }) },
      },
      put: {
        tags: ['Gateway'],
        summary: 'Store a secret in the dsh credential store',
        operationId: 'setGatewayCredential',
        parameters: [
          { name: 'id', in: 'path', schema: { type: 'string' }, required: true },
          { name: 'slot', in: 'path', schema: { type: 'string' }, required: true },
        ],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Stored.', { type: 'object' }), '400': errorResponse },
      },
    },
    '/api/v1/gateway/sessions/reset': {
      post: {
        tags: ['Gateway'],
        summary: 'Reset every instance’s session',
        operationId: 'resetGatewaySessions',
        responses: { '200': jsonResponse('Reset.', { type: 'object' }) },
      },
    },
    '/api/v1/feishu/webhook': {
      post: {
        tags: ['Gateway'],
        summary: 'Feishu event callback',
        description: 'Authenticated by the platform’s own signature — no session applies.',
        operationId: 'feishuWebhook',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Acknowledged.', { type: 'object' }), '401': errorResponse },
      },
    },
    '/api/v1/feishu/{instance}/webhook': {
      post: {
        tags: ['Gateway'],
        summary: 'Feishu event callback for one named instance',
        operationId: 'feishuInstanceWebhook',
        parameters: [{ name: 'instance', in: 'path', schema: { type: 'string' }, required: true }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: { '200': jsonResponse('Acknowledged.', { type: 'object' }), '401': errorResponse },
      },
    },

    // ── dsh host ──────────────────────────────────────────────────────
    '/api/v1/dsh/info': {
      get: {
        tags: ['Config'],
        summary: 'The dsh host’s own URL and token',
        operationId: 'dshInfo',
        responses: {
          '200': jsonResponse('Host info.', {
            type: 'object',
            properties: { authUrl: { type: 'string' }, port: { type: 'integer' } },
          }),
        },
      },
    },
    '/api/v1/dsh/model-catalog': {
      get: {
        tags: ['Models'],
        summary: 'dsh’s model catalog',
        description: 'Provider groups, each model’s reasoning vocabulary, and the deployment default.',
        operationId: 'dshModelCatalog',
        responses: { '200': jsonResponse('The catalog.', { type: 'object' }) },
      },
    },
    '/api/v1/dsh/restart': {
      post: {
        tags: ['Config'],
        summary: 'Restart the dsh host tree',
        operationId: 'restartDshHost',
        responses: { '200': jsonResponse('Restarting.', { type: 'object' }) },
      },
    },

    // ── Theme ─────────────────────────────────────────────────────────
    '/api/v1/theme': {
      get: {
        tags: ['Config'],
        summary: 'Shared theme preference',
        description:
          'The durable light/dark/system preference lucky windows apply and dsh’s `ui-theme` namespace mirrors. ' +
          '`null` until either host has picked one.',
        operationId: 'getThemePreference',
        responses: {
          '200': jsonResponse('The current preference.', {
            type: 'object',
            properties: { mode: { type: ['string', 'null'], enum: ['light', 'dark', 'system', null] } },
            required: ['mode'],
          }),
        },
      },
      put: {
        tags: ['Config'],
        summary: 'Set the shared theme preference',
        description: 'Persists locally and writes dsh’s `ui-theme` namespace when its host is up.',
        operationId: 'setThemePreference',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { mode: { type: 'string', enum: ['light', 'dark', 'system'] } },
                required: ['mode'],
              },
            },
          },
        },
        responses: {
          '200': jsonResponse('The stored preference and whether dsh accepted it.', {
            type: 'object',
            properties: { mode: { type: 'string' }, synced: { type: 'boolean' } },
            required: ['mode', 'synced'],
          }),
          '400': errorResponse,
        },
      },
    },

    // ── Agent layer updates ──────────────────────────────────────────
    '/api/v1/agent-update': {
      get: {
        tags: ['Agent updates'],
        summary: 'Configured agent layer identity',
        description: 'The configured agent adapter\u2019s update provider identity and installed layer version; no network check.',
        operationId: 'getAgentUpdate',
        responses: { '200': jsonResponse('Agent identity and availability.', { type: 'object' }) },
      },
    },
    '/api/v1/agent-update/check': {
      post: {
        tags: ['Agent updates'],
        summary: 'Check the agent implementation layer for a newer version',
        description: 'Asks the configured agent adapter\u2019s update provider whether its own implementation layer has a newer release.',
        operationId: 'checkAgentUpdate',
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { channel: { type: 'string' } } },
            },
          },
        },
        responses: { '200': jsonResponse('The check result.', { type: 'object' }), '500': errorResponse, '503': errorResponse },
      },
    },
    '/api/v1/agent-update/prepare': {
      post: {
        tags: ['Agent updates'],
        summary: 'Stage one agent layer version',
        description: 'Asks the agent update provider to stage the exact checked version for activation.',
        operationId: 'prepareAgentUpdate',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { version: { type: 'string' } }, required: ['version'] },
            },
          },
        },
        responses: { '200': jsonResponse('The preparation result.', { type: 'object' }), '400': errorResponse, '500': errorResponse, '503': errorResponse },
      },
    },
    '/api/v1/agent-update/apply': {
      post: {
        tags: ['Agent updates'],
        summary: 'Activate a staged agent layer version',
        description: 'Asks the agent update provider to activate the staged version; the agent runtime restart applies it.',
        operationId: 'applyAgentUpdate',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { version: { type: 'string' } }, required: ['version'] },
            },
          },
        },
        responses: { '200': jsonResponse('The application result.', { type: 'object' }), '400': errorResponse, '500': errorResponse, '503': errorResponse },
      },
    },
    // ── Lucky-agent plugins ───────────────────────────────────────────
    '/api/v1/plugins': {
      get: {
        tags: ['Plugins'],
        summary: 'Installed and built-in lucky plugins',
        description: 'Lucky-agent plugins installed in the active dsh profile (`$DSH_HOME/profiles/web` or `$DSH_HOME/profiles/desktop`) plus the built-in lucky plugins; dsh bundles and lucky dsh-side plugin rows are never listed.',
        operationId: 'listPlugins',
        responses: { '200': jsonResponse('The installed plugins and the profile root.', { type: 'object' }) },
      },
    },
    '/api/v1/plugins/inspect': {
      get: {
        tags: ['Plugins'],
        summary: 'Inspect one install spec before installing',
        description: 'dsh’s `inspect` shape: reads a local manifest, or a registry name through `pnpm view` in the profile, and answers the package facts and any refusal.',
        operationId: 'inspectPlugin',
        parameters: [{ name: 'spec', in: 'query', schema: { type: 'string' }, required: true }],
        responses: { '200': jsonResponse('The inspection.', { type: 'object' }), '400': errorResponse, '500': errorResponse },
      },
    },
    '/api/v1/plugins/select': {
      post: {
        tags: ['Plugins'],
        summary: 'Select or deselect one installed bundle',
        description: 'Updates the active profile’s `dsh.profile.bundles` selection through dsh’s PluginManager without touching the package.',
        operationId: 'selectPluginBundle',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { id: { type: 'string' }, enabled: { type: 'boolean' } },
                required: ['id', 'enabled'],
              },
            },
          },
        },
        responses: { '200': jsonResponse('The resulting selection.', { type: 'object' }), '400': errorResponse, '500': errorResponse },
      },
    },
    '/api/v1/tray/menu': {
      get: {
        tags: ['Plugins'],
        summary: 'Desktop tray menu contributions',
        description: 'Rows host plugins registered on the lucky Cordis tree; read on every tray open.',
        operationId: 'listTrayMenu',
        responses: { '200': jsonResponse('Tray rows in menu order.', { type: 'object' }) },
      },
    },
    '/api/v1/tray/click': {
      post: {
        tags: ['Plugins'],
        summary: 'Invoke a tray menu row',
        operationId: 'invokeTrayItem',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
            },
          },
        },
        responses: {
          '200': jsonResponse('The owning plugin ran.', { type: 'object' }),
          '400': errorResponse,
          '404': errorResponse,
        },
      },
    },
    '/api/v1/plugins/builds': {
      get: {
        tags: ['Plugins'],
        summary: 'Pending dependency build approvals',
        description: 'The build-script names of the last install dsh reported as pending approval.',
        operationId: 'listPendingBuilds',
        responses: { '200': jsonResponse('Pending build script names.', { type: 'object' }) },
      },
    },
    '/api/v1/plugins/allow-builds': {
      post: {
        tags: ['Plugins'],
        summary: 'Allow dependency build scripts',
        description: 'Retries the pending install with dsh’s `approvedBuilds` set to the named packages.',
        operationId: 'approvePendingBuilds',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { names: { type: 'array', items: { type: 'string' } } },
                required: ['names'],
              },
            },
          },
        },
        responses: {
          '200': jsonResponse('pnpm output and the remaining pending builds.', { type: 'object' }),
          '400': errorResponse,
          '500': errorResponse,
        },
      },
    },
    '/api/v1/plugins/search': {
      get: {
        tags: ['Plugins'],
        summary: 'Search the npm registry for lucky-agent plugins',
        description: 'Registry search restricted to the `lucky-agent` keyword.',
        operationId: 'searchPlugins',
        parameters: [{ name: 'q', in: 'query', required: false, schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Search hits.', { type: 'object' }), '500': errorResponse },
      },
    },
    '/api/v1/plugins/install': {
      post: {
        tags: ['Plugins'],
        summary: 'Install a lucky-agent plugin',
        description: 'Accepts a registry name, absolute directory, git URL, or tarball URL; installs and selects the bundle through dsh’s PluginManager.',
        operationId: 'installPlugin',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { spec: { type: 'string' } }, required: ['spec'] },
            },
          },
        },
        responses: {
          '200': jsonResponse('pnpm output and the installed row.', { type: 'object' }),
          '400': errorResponse,
          '500': errorResponse,
        },
      },
    },
    '/api/v1/plugins/remove': {
      post: {
        tags: ['Plugins'],
        summary: 'Remove a lucky-agent plugin',
        operationId: 'removePlugin',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
            },
          },
        },
        responses: { '200': jsonResponse('pnpm output.', { type: 'object' }), '500': errorResponse },
      },
    },
    '/api/v1/plugins/update': {
      post: {
        tags: ['Plugins'],
        summary: 'Update lucky-agent plugins',
        description: 'Updates one plugin to the newest compatible bundle version through dsh’s PluginManager.',
        operationId: 'updatePlugin',
        requestBody: {
          required: false,
          content: {
            'application/json': { schema: { type: 'object', properties: { id: { type: 'string' } } } },
          },
        },
        responses: { '200': jsonResponse('pnpm output.', { type: 'object' }), '500': errorResponse },
      },
    },
    '/api/v1/plugins/versions': {
      get: {
        tags: ['Plugins'],
        summary: 'Installed and available plugin versions',
        operationId: 'pluginVersions',
        parameters: [{ name: 'id', in: 'query', required: true, schema: { type: 'string' } }],
        responses: { '200': jsonResponse('Version inventory.', { type: 'object' }), '500': errorResponse },
      },
    },

    // ── Client plugins ────────────────────────────────────────────────
    '/api/v1/client-plugins': {
      get: {
        tags: ['Client plugins'],
        summary: 'Installed client-plugin manifest',
        description:
          'One row per package declaring `lucky.client.platform = "web"` under the repo plugins tree or ' +
          'the active dsh profile (`$DSH_HOME/profiles/web/` or `$DSH_HOME/profiles/desktop/`), with the same-origin bundle path and any OS windows it declares.',
        operationId: 'listClientPlugins',
        responses: {
          '200': jsonResponse('The manifest.', {
            type: 'object',
            properties: {
              plugins: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string', description: 'The package name.' },
                    url: { type: 'string' },
                    windows: { type: 'array', items: { type: 'object' } },
                  },
                  required: ['id', 'url'],
                },
              },
            },
            required: ['plugins'],
          }),
        },
      },
    },
    '/client-plugins/{id}/client.js': {
      get: {
        tags: ['Client plugins'],
        summary: 'One client plugin bundle',
        description: 'The package’s `exports["./client"]` file. Ids are discovered package names; anything else 404s.',
        operationId: 'getClientPluginBundle',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          '200': { description: 'The bundle as `text/javascript`.' },
          '404': errorResponse,
        },
      },
    },

    // ── OpenAI-compatible ─────────────────────────────────────────────
    '/v1/chat/completions': {
      post: {
        tags: ['OpenAI'],
        summary: 'OpenAI-shaped chat completion',
        description:
          'Runs a turn on the dsh agent and answers in the OpenAI chat-completion shape, streaming or not. ' +
          'The model the request names is advisory — a session’s bound model wins.',
        operationId: 'openaiChatCompletions',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: {
          '200': { description: 'A completion object, or an SSE stream of chunks.' },
          '400': errorResponse,
          '500': errorResponse,
        },
      },
    },
    '/v1/responses': {
      post: {
        tags: ['OpenAI'],
        summary: 'OpenAI Responses API',
        description: 'The newer request shape over the same turn path.',
        operationId: 'openaiResponses',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } },
        responses: {
          '200': { description: 'A response object, or an event stream.' },
          '400': errorResponse,
          '500': errorResponse,
        },
      },
    },
    '/v1/models': {
      get: {
        tags: ['OpenAI'],
        summary: 'OpenAI-shaped model list',
        operationId: 'openaiModels',
        responses: {
          '200': jsonResponse('The list.', {
            type: 'object',
            properties: {
              object: { type: 'string', const: 'list' },
              data: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    object: { type: 'string' },
                    created: { type: 'integer' },
                    owned_by: { type: 'string' },
                  },
                },
              },
            },
          }),
        },
      },
    },
  },
  components: {
    ...components,
    parameters: {
      SessionId: {
        name: 'id',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'The dsh session id.',
      },
      MessageId: {
        name: 'msgId',
        in: 'path',
        required: true,
        schema: { type: 'string' },
        description: 'The session log’s message id.',
      },
      Name: { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
      NameQuery: { name: 'name', in: 'query', required: true, schema: { type: 'string' } },
    },
  },
} as const
