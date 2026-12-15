---
description: "The lucky backend's HTTP surface: one Hono app on port 14521 with four middlewares, six resource routers, an OpenAI-compatible face, and the WebSocket event bridge."
kind: "package-reference"
---

# @lucky/api-server

English | [中文](README.zh.md)

## Summary

Use this package to serve lucky's HTTP API. `serve()` builds one Hono app, wires the four process-wide middlewares, mounts the six resource routers plus the OpenAI-compatible router, attaches the event WebSocket to the same HTTP server, prints the ready sentinels on stdout, answers the desktop shell's lifecycle channel when it was spawned with one (dsh's desktop-host protocol: readiness, shutdown, the update-task lock), and warms the hot read caches. It is the backend's only listener: the web application's windows, the gateway's inbound webhooks, any OpenAI-compatible client and the embedded dsh web host's own port all reach the process through different doors, and this is the one lucky owns. It includes no route logic beyond mounting — each route dir owns its handlers, and the capability they expose lives in the packages those handlers call.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

One call: `import { serve } from '@lucky/api-server/server.js'; await serve()`. The process entry calls `initCoreServices()` first and then this; `serve()` keeps a guarded fallback so a direct call still initialises when nothing else has. `serve({ web: true })` is the web head: the same app bound to the configured port *and* to the web application's own (`WEB_PORT`, 5173), with the built `@lucky/web` document mounted last on the second listener so every API router keeps its path. The configured port serves the backend only — no document — and the web port serves the app and `/api` on one origin.

### When to choose it

Use it when you are the backend entry point, or when you need one of the wire contracts it declares (the request schemas, the OpenAPI spec, the router set) rather than a running listener. A client or a client library should import the types it needs from `@lucky/api-types` or from a route module and talk to a running server over HTTP — mounting this package in another process gives you a second listener over the same `~/.lucky`, not a shortcut.

### What api-server gives you

- **`serve(): Promise<void>`** — the whole listener lifecycle, including the port sentinel lines, the desktop lifecycle channel and the one shutdown path (a signal, or the shell's IPC request answered with `shutdown-complete`).
- **The middleware chain**, applied in this order and re-exported individually from `./middleware/index.js`: `corsMiddleware`, `compressMiddleware`, `slowLogMiddleware`, `withSlotMiddleware`.
- **The routers**, one per resource dir, each of which declares its own mount paths:
  | Router | Mounts |
  |---|---|
  | `coreRouter` | `/health`, `/api/v1/config`, `/api/v1/registries`, `/api/v1/models`, `/api/v1/providers`, `/api/v1/usage`, `/api/v1/dsh`, `/api/v1/client-plugins`, `/client-plugins/*` |
  | `chatRouter` | `/api/v1/chat`, `/api/v1/agents` |
  | `sessionRouter` | `/api/v1/sessions` |
  | `capabilityRouter` | `/api/v1/tools`, `/api/v1/skills`, `/api/v1/mcp`, `/api/v1/tts`, `/api/v1/live2d`, `/api/v1/references` |
  | `orgRouter` | `/api/v1/personas`, `/api/v1/permissions`, `/api/v1/memory`, `/api/v1/gateway`, the webhook and feishu callback paths |
  | `openaiRouter` | `/v1/chat/completions`, `/v1/responses`, `/v1/models` |
- **The documentation surface.** `openapiSpec` (OpenAPI 3.1, served at `/openapi.json`, rendered by Scalar at `/docs`, theme `purple`) with the chat and TTS request bodies generated from the same Zod objects the handlers validate against. It carries one entry per route the API mounts — the whole surface, not a sample — and `openapi.selfcheck.mts` fails the `selfcheck` run when a mounted route and the spec disagree in either direction.
- **The request schemas.** `ChatRequestSchema` (message / content / stream / system / continue / resume, with the `resume` verdict vocabulary and the "one of message, content, resume, continue" refinement) and `TTSRequestSchema` (text, optional voice, speed, volume, pitch) — the engine and the voice are resolved server-side, so a caller names neither.
- **The event bridge.** `attachEventsWebSocket(httpServer)` serves `/api/v1/chat/events`.
- **Type-only contracts other trees import.** The client tree imports `DshPresetSpec` / `PermissionModeState` from `./routes/org/permissions.js` (`@lucky/client-runtime/apis/permissions.js`) and `MemoryGraphBody` / `MemoryTarget` from `./routes/org/memory.js` (`@lucky/ui-settings`), so the wire shapes are declared once.
- **The session helpers**, re-exported for entry points that used to import them: `createSession`, `getSession`, `listSessions`, `setActiveSession`, `getActiveSession`.

### Observable success and failures

The socket binds before any background phase settles, and only then does the process print its ready lines: `[Lucky:prot] <port>`, `[Lucky:listening] http://127.0.0.1:<port>`, and — on the web head — `[Lucky:web] <url>`, which is the address the default browser is handed unless `--no-open` suppressed it. Those lines are for a human or a launcher; a client learns the address from its own settings and polls `/health`. An `EADDRINUSE` on either port is fatal and prints the `netstat` / `taskkill` recipe rather than retrying, because the other holder is probably another `lucky serve`.

Slot overflow answers `503 { error: "Server busy, retry shortly" }`; the chat path is exempt so a long stream can never 503 a read-only poll. Any request that takes more than 50 ms or returns ≥ 400 logs one `slow/err` warning. `SIGINT` / `SIGTERM` remove Node's own handlers first (so the exit code stays 0), drain up to 500 ms racing the server close, and stop the dsh host (which owns the MCP connections).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The server is an assembly: routers are Hono sub-apps that declare their own paths, and `server.ts` mounts every one of them at `/` because the paths are already absolute. That indirection is what lets a route dir be read on its own — its `index.ts` is the complete map of what it serves — without the entry point holding a route table.

Performance rules are structural rather than per-handler: the process-wide semaphore is middleware, so no route adds its own limit; the favicon is read once at boot so a poll never touches disk; the read-heavy routes wrap their loaders in `@lucky/bootstrap`'s mtime cache; and the OpenAI face streams through the same `invoke()` seam as the private chat route.

### Source map

| File | Role |
|---|---|
| [`src/server.ts`](src/server.ts) | `serve()`: middleware, the six router mounts, favicon, docs, the WebSocket attach, the ready lines, cache prewarm and shutdown |
| [`src/concurrency.ts`](src/concurrency.ts) | The process-wide in-flight counter, `withSlot()` and the desktop update handoff's admission lock |
| [`src/desktop-channel.ts`](src/desktop-channel.ts) | The shell's IPC lifecycle channel (dsh's desktop-host protocol): readiness from the boot state, shutdown routing, the update-task lock — on this app's semaphore and the dsh host's own server — and quit inspection |
| [`src/middleware/index.ts`](src/middleware/index.ts) | The middleware barrel |
| [`src/middleware/cors.ts`](src/middleware/cors.ts) | `cors()` with defaults — the API is loopback-only |
| [`src/middleware/compress.ts`](src/middleware/compress.ts) | `compress()`; Hono's own exclusion keeps `text/event-stream` intact |
| [`src/middleware/slow-log.ts`](src/middleware/slow-log.ts) | The `slow/err` warning (>50 ms or ≥400) |
| [`src/middleware/with-slot.ts`](src/middleware/with-slot.ts) | The semaphore middleware, the `/api/v1/chat` exemption and the 503 mapping |
| [`src/openapi.ts`](src/openapi.ts) | The OpenAPI 3.1 document, with the two request schemas converted from Zod |
| [`src/schemas.ts`](src/schemas.ts) | `ChatRequestSchema` and `TTSRequestSchema` — the runtime and documentation contract in one place |
| [`src/ws-events.ts`](src/ws-events.ts) | The `/api/v1/chat/events` bridge: the gateway envelope, the `gateway.ready` greeting and the per-client session filter |
| [`src/routes/core/index.ts`](src/routes/core/index.ts) | Health and the admin surface: config, registries, models, providers, usage, dsh host info |
| [`src/routes/core/health.ts`](src/routes/core/health.ts) | `/health` — `status`, lucky's `agent` state, and the dsh `host` phase (`pending` / `ready` / `failed`) a session read must wait for — plus the fire-and-forget agent warm-up on the first probe |
| [`src/routes/core/config.ts`](src/routes/core/config.ts) | Read and targeted write of `~/.lucky/config.json` for the settings UI |
| [`src/routes/core/registry.ts`](src/routes/core/registry.ts) | Install sources, unified across skills and MCP |
| [`src/routes/core/model.ts`](src/routes/core/model.ts) | Configured models with context window and max output tokens |
| [`src/routes/core/provider.ts`](src/routes/core/provider.ts) | Provider CRUD over the dsh settings store, plus the cc-switch preset/catalog routes |
| [`src/routes/core/usage.ts`](src/routes/core/usage.ts) | The usage aggregate over `~/.lucky/usage.db`, and the dashboard's wire shapes |
| [`src/routes/core/dsh.ts`](src/routes/core/dsh.ts) | Host info (port, version, `generation`, the tokened URL) and `POST /restart` |
| [`src/routes/core/client-plugins.ts`](src/routes/core/client-plugins.ts) | Lucky-plugin discovery under `~/.lucky/plugins/` (browser extensions of Lucky's own windows; not dsh plugin packages), plus each package's `exports["./client"]` bundle |
| [`src/routes/core/web.ts`](src/routes/core/web.ts) | The built `@lucky/web` document, mounted last and only on the web head: SPA fallback, the extension→MIME table, and the default-browser handoff |
| [`src/routes/chat/index.ts`](src/routes/chat/index.ts) | The chat and per-agent mounts |
| [`src/routes/chat/chat.ts`](src/routes/chat/chat.ts) | `POST /api/v1/chat` — one route for a normal turn, a streaming turn and a resume |
| [`src/routes/chat/agents.ts`](src/routes/chat/agents.ts) | The agent registry as HTTP: list, create, update, delete |
| [`src/routes/session/index.ts`](src/routes/session/index.ts) | The session mount |
| [`src/routes/session/sessions.ts`](src/routes/session/sessions.ts) | Session lifecycle, history and stats over the dsh session log |
| [`src/routes/capability/index.ts`](src/routes/capability/index.ts) | The capability mounts |
| [`src/routes/capability/tools.ts`](src/routes/capability/tools.ts) | The embedded host's root tool registry, with per-tool enable toggles |
| [`src/routes/capability/skills.ts`](src/routes/capability/skills.ts) | Installed skills: list, install, uninstall, search |
| [`src/routes/capability/mcp.ts`](src/routes/capability/mcp.ts) | MCP servers: list, add, edit, remove, toggle, test, auth — over the agent's MCP layer |
| [`src/routes/capability/tts.ts`](src/routes/capability/tts.ts) | Synthesis with the JSON envelope decoded to raw audio, plus the engine and voice registries it writes: `GET/POST /api/v1/tts/engines`, `PUT/DELETE /api/v1/tts/engines/:providerId/:modelId`, `GET/POST /api/v1/tts/voices`, `PUT/DELETE /api/v1/tts/voices/:providerId/:voiceId` |
| [`src/routes/capability/live2d.ts`](src/routes/capability/live2d.ts) | The Live2D model tree the persona modal (`@lucky/ui-settings`) populates from |
| [`src/routes/capability/references.ts`](src/routes/capability/references.ts) | The `@` file / session and `/` command candidates for the input trigger |
| [`src/routes/org/index.ts`](src/routes/org/index.ts) | The org-of-self mounts |
| [`src/routes/org/persona.ts`](src/routes/org/persona.ts) | Persona lifecycle over the characters directory |
| [`src/routes/org/permissions.ts`](src/routes/org/permissions.ts) | The permission store and the dsh preset/mode snapshot |
| [`src/routes/org/gateway.ts`](src/routes/org/gateway.ts) | The gateway's HTTP half — every handler delegates to the plugin's `luckyGateway` ctx service |
| [`src/routes/org/memory.ts`](src/routes/org/memory.ts) | The memory graph: curated notes, the knowledge section, persona cards |
| [`src/routes/openai/index.ts`](src/routes/openai/index.ts) | The OpenAI-compatible face: chat completions, responses, models |

### The two doors to the same turn

`POST /api/v1/chat` and `POST /v1/chat/completions` both end in `invoke()` from `@lucky/dsh-core`. They differ in auth and framing, not in behaviour: the OpenAI route takes an optional `LUCKY_API_KEY` bearer (no key configured means open) and a session from `x-session-id` or `extra_body.session` defaulting to `openai`, then maps the frame stream onto OpenAI delta chunks or the Responses event sequence. Both honour the client's disconnect by aborting the underlying turn.

The event bridge is the third door and the only push one: it subscribes to the shared bus, wraps each event in the gateway's `{ method: "event", payload: { type, … } }` envelope with the event name dotted (`cron:triggered` → `cron.triggered`), and filters per client on the `sessionId` query parameter — an event carrying another session's `sessionId` (or `parentSessionId`) is dropped, and a payload with neither reaches every client.

### Cache prewarm

After the socket binds, `prewarmHotCaches()` loads personas, skills, and per-session stats and messages, yielding between sessions so the warm-up never blocks the loop. The result is that the first poll from the console hits a warm cache instead of paying the fold.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [api/ domain README](../README.md) — the family, including the shared usage wire shapes.
- [@lucky/api-types](../types/README.md) — the usage shapes the console parses.
- [@lucky/bootstrap](../../boot/bootstrap/README.md) — the init this server falls back to, and the cache its routes wrap loaders in.
- [@lucky/dsh-core](../../dsh/core/README.md) — the host, turns and session reads behind the routes.
- [@lucky/dsh-gateway](../../../plugins/lucky-gateway/src/index.ts) — the plugin behind the gateway and webhook routes.

-----

<a id="model-experience"></a>
## Model Experience

None as a package — it serves the model's input and output but declares no prompt section or tool. A turn's model-visible surface is assembled by the dsh plugin rows the embedded host boots.

#### KV Cache effect

No direct effect. The routes forward whole prompts; what a provider caches is decided by the session log the turn appends to.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The favicon is read once at boot** — replacing the brand asset requires a restart, and a missing file silently drops the route rather than failing boot.
- **The semaphore is process-wide and not a timeout** — a slow handler keeps its slot; the 65th concurrent request is rejected, which bounds pressure but cannot interrupt anything.
- **The chat exemption is path-based** — `withSlotMiddleware` exempts everything under `/api/v1/chat`, including a non-streaming call, so the exemption is broader than the stream it exists for.
- **CORS is `*`** — accepted because the API is loopback-only and the routes carry no credentials; a deployment that binds a routable interface would need to revisit it.
- **The OpenAI face reports zero usage** — the completion objects carry `prompt_tokens` / `completion_tokens` / `total_tokens` all `0`; the real per-call numbers land in the global usage store instead.
- **No barrel module exists** — the manifest declares subpath patterns (`./*.js`, `./**/*.js`) and no `.` entry, and the package has no `src/index.ts`; consumers import subpaths (`@lucky/api-server/server.js`, `…/routes/org/permissions.js`).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

New endpoints have a checklist rather than a gate: sub-second, `fs/promises` only, wrapped in the bootstrap cache when the loader reads files, `AbortSignal` plumbed through anything long-running, and no per-route concurrency limit. The middleware order is the other thing to keep in mind — `withSlot` runs last so a rejection never skips the slow-request log.

</details>
