---
description: "The lucky backend's HTTP server: a plain node:http listener on port 14521 with the provider-layer method RPC surface (POST /api/:namespace/:method), the remaining static/media/webhook/health routes and the /ws WebSocket bridge."
kind: "package-reference"
---

# @lucky/api-server

English | [中文](README.zh.md)

## Summary

Use this package to serve lucky's HTTP API. `serve()` binds plain `node:http` listeners on port 14521 (and the web application's own port on the web head), runs one request pipeline — CORS headers, web-head browser auth, the `withSlot` admission semaphore and slow-request logging — and dispatches two surfaces: the provider-layer method RPC (`POST /api/:namespace/:method`, dsh's Typert wire envelope, handlers under `src/rpc/`) and the remaining transport routes that stay HTTP (health, media bytes, client-plugin bundles, inbound webhooks, and the built web document). It attaches the event WebSocket at `/ws` to the same server, prints the ready sentinels, answers the desktop shell's lifecycle channel when spawned with one (dsh's desktop-host protocol: readiness, shutdown, the update-task lock) and owns the one shutdown path. There is no OpenAPI document, no REST resource router and no OpenAI-compatible face: business JSON dispatch goes to the provider layer, whose handlers delegate to `@lucky/agent-contract` services or lucky's own packages — the connected agent engine (dsh by default) is the implementation layer behind the contract and is never addressed by clients.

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

One call: `import { serve } from '@lucky/api-server/server.js'; await serve()`. The process entry calls `initCoreServices()` first and then this; `serve()` keeps a guarded fallback so a direct call still initialises when nothing else has. `serve({ web: true })` is the web head: the same server bound to the configured port *and* to the web application's own (`WEB_PORT`, 5173), with the built `@lucky/web` document mounted last through the authenticated web listener. The configured port serves the backend only — no document, no browser auth — and the web port serves the app and `/api` on one origin.

### When to choose it

Use it when you are the backend entry point, or when you need one of the wire contracts it declares (the request schemas, the RPC transport contract, the HTTP route table) rather than a running listener. A client should import what it needs from `@lucky/agent-contract/remote.js` or `@lucky/api-types` and talk to a running server — mounting this package in another process gives you a second listener over the same `~/.lucky`, not a shortcut.

### What api-server gives you

- **`serve(): Promise<void>`** — the whole listener lifecycle, including the port sentinel lines, the desktop lifecycle channel and the one shutdown path (a signal, or the shell's IPC request answered with `shutdown-complete`).
- **The request pipeline**, applied in order in `server.ts`: CORS headers (`Access-Control-Allow-Origin: *`) and `OPTIONS` preflight, web-head browser auth (on the web port only: documents and `/api/*` require the session cookie, while static/media assets pass anonymously; `?token=` is exchanged by the connected agent's `ctx.remoteUrl`), `withSlot` admission (process-wide in-flight cap of 64, 503 on overflow, and `lockAdmission()` refusing every request during the desktop update handoff), then the slow-request logger (>50 ms or ≥ 400).
- **The provider-layer RPC surface** — `POST /api/:namespace/:method`, mounted by `rpc/index.ts`. The request carries dsh's Typert wire envelope `{ rpcId, payload: { args: { input } } }` and the answer is `{ type: 'server-response', rpcId, result: { ok: true, value } }`, or `{ ok: false, error: { code: 'gateway/internal', message, details: {} } }` when the handler throws; an endpoint not declared in `@lucky/agent-contract`'s `REMOTE_NAMESPACES` answers 404. Namespaces and their methods:
  | Namespace | Methods |
  |---|---|
  | `skillStore` | `listSkills`, `localSearch`, `search`, `sources`, `preview`, `installSkill`, `uninstallSkill`, `skillDetail`, `toggleSkill` |
  | `mcp` | `listServers`, `refresh`, `search`, `sources`, `preview`, `addServer`, `removeServer`, `updateServer`, `toggleServer`, `authorizeServer` |
  | `toolCatalog` | `listTools`, `toggleTool` |
  | `providers` | `listProviders`, `providerCatalog`, `catalogDetail`, `providerSources`, `searchProviders`, `providerPresets`, `providerIcons`, `discoverProviderModels`, `addProvider`, `updateProvider`, `removeProvider`, `providerUsage`, `testProviderUsage`, `saveProviderUsage`, `setDefaultProvider` |
  | `config` | `cwd`, `setCwd`, `export` |
  | `registry` | `catalog`, `setSources` |
  | `usage` | `aggregate`, `session`, `requestLogs`, `providerStats`, `modelStats`, `trends` |
  | `plugins` | `list`, `search` |
  | `pluginManager` | `listBundles`, `listPlugins`, `inspect`, `installBundle`, `cancelInstall`, `waitForInstall`, `setBundleEnabled`, `setPluginEnabled`, `removeBundle`, `listVersions`, `updateBundle`, `registries`, `readBundleDetail` |
  | `pluginInventory` | `list` |
  | `pluginRegistryProbe` | `fastest` |
  | `theme` | `get`, `set` |
  | `model` | `list` |
  | `dsh` | `info`, `modelCatalog`, `restart` |
  | `agentUpdate` | `get`, `check`, `prepare`, `apply` |
  | `tray` | `menu`, `click` |
  | `live2d` | `listModels`, `model`, `getPrompt`, `setPrompt`, `dispatch` |
  | `tts` | `listEngines`, `createEngine`, `updateEngine`, `deleteEngine`, `listVoices`, `addVoice`, `updateVoice`, `deleteVoice`, `getDecoders`, `setDecoder`, `installFfmpeg`, `synthesize` |
  | `references` | `listFileReferences`, `listSessionReferences`, `listCommands` |
  | `personas` | `list`, `create`, `update`, `deletePersona`, `setAvatar` |
  | `permissions` | `list`, `add`, `delete`, `match`, `getMode`, `setMode` |
  | `memory` | `search`, `distill`, `graph` |
  | `gateway` | `status`, `logs`, `getConfig`, `setConfig`, `reconnect`, `setSession`, `getCredential`, `setCredential`, `send`, `resetSession` |
  | `sessions` | `list`, `active`, `get`, `history`, `messages`, `stats`, `usage`, `create`, `bind`, `getPersona`, `setPersona`, `delete`, `setModel`, `setEffort`, `reset`, `deleteMessage`, `truncate`, `replaceMessage` |
  | `agents` | `list`, `get`, `create`, `update`, `setCwd`, `delete` |
  | `chat` | `send`, `attach`, `cancel` |
- **The chat turn methods** (`chat.*`). `chat.send` accepts `ChatRequestSchema` plus a `requestId`: with `stream: false` it runs a one-shot turn and resolves `{ response, sessionId }`; otherwise (the default) it starts a background turn, resolves `{ requestId, sessionId }`, and publishes wire frames as bus events `chat:frame` (`{ requestId, sessionId, frame }`), `chat:error` (`{ requestId, sessionId, error }`) and `chat:done` — the client listens on `/ws` and matches by `requestId`. `chat.attach` `{ requestId, sessionId }` follows a session's live frames without starting a turn; `chat.cancel` `{ requestId }` aborts an active turn or tap (`{ ok }`). `tts.synthesize` accepts `TTSRequestSchema` and resolves `{ base64, contentType }` with the resolved engine/voice audio.
- **The remaining HTTP transport routes**, each module exporting an `HttpRoute[]` table:
  | Module | Routes |
  |---|---|
  | `routes/core/static.ts` | `GET /health`, `GET /media/providers/:source/:slug` (icon bytes), `GET /client-plugins/manifest.json`, `GET /client-plugins/:id/client.js` |
  | `routes/capability/live2d.ts` | `GET /media/live2d/files/*` — model tree bytes |
  | `routes/org/persona.ts` | `GET /media/personas/:id/avatar` — avatar bytes |
  | `routes/org/gateway.ts` | `ALL /hooks/webhook/*`, `POST /hooks/feishu/webhook`, `POST /hooks/feishu/:instance/webhook` |
  | `routes/core/web.ts` | the built `@lucky/web` document on the web head |
  | `server.ts` | `GET /favicon.ico` (read once at boot, omitted if missing) |
- **The request schemas.** `ChatRequestSchema` (message / content / stream / system / continue / resume, with the `resume` verdict vocabulary and the "one of message, content, resume, continue" refinement), `TTSRequestSchema` (text, optional voice, speed, volume, pitch, sessionId), `CreateEngineSchema` and `UpdateEngineSchema` in `schemas.ts` — the same Zod objects the RPC handlers validate against.
- **The event bridge.** `attachEventsWebSocket(httpServer)` serves `/ws`: `gateway.ready` plus the readiness facts on accept (re-sent when a boot-phase state change moves them), then every bus event wrapped in `{ method: "event", payload: { type, … } }` with dotted event types, filtered by the connecting client's `sessionId` (`session:active-changed` is forwarded to all).
- **The node:http plumbing** (`http.ts`). `sendJson`, `sendText`, `sendBytes`, `sendEmpty`, `sendWebResponse` / `pipeWebStream`, `toWebRequest` for engine-facing handlers, and `dispatch(ctx, routes)` over the `{ method, path, handler }` table.
- **The session-console seam** (`session-console.ts`). `sessionConsole()` reads `ctx.sessionConsole` from the connected agent — dsh's implementation is `@lucky/dsh-sessions` (`plugins/lucky-sessions`); the session RPC handlers use it without touching engine internals.
- **Type-only contracts other trees import.** `DshPresetSpec` / `PermissionModeState` and `MemoryGraphBody` / `MemoryTarget` from `./rpc/org.js` (`@lucky/client-runtime/apis/permissions.js`, `@lucky/ui-settings-memory`), so the wire shapes are declared once.

### Observable success and failures

The socket binds before any background phase settles, and only then does the process print its ready lines: `[Lucky:prot] <port>`, `[Lucky:listening] http://127.0.0.1:<port>`, and — on the web head — `[Lucky:web] <url>` once the connected agent's remote-URL/auth seam is up (the tokened URL), which is the address the default browser is handed unless `--no-open` suppressed it. A client learns the address from its own settings and reads `/health` or the event socket. An `EADDRINUSE` on either port is fatal and prints the `netstat` / `taskkill` recipe rather than retrying, because the other holder is probably another `lucky serve`.

Slot overflow (or the desktop update handoff's admission lock) answers `503 { error: "Server busy, retry shortly" }`. Any request that takes more than 50 ms or returns ≥ 400 logs one `slow/err` warning. `SIGINT` / `SIGTERM` remove Node's own handlers first (so the exit code stays 0), drain up to 500 ms racing the server close, stop the agent runtime (which stops the dsh host and its MCP connections) and acknowledge the shell's shutdown handoff.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

The server is an assembly, not a REST router. `server.ts` builds one `apiRoutes` table from the route modules (favicon, media, webhooks, static, then the single RPC route `POST /api/:namespace/:method`), and appends the document route on the web listener. `dispatch()` walks that table in order; each module owns its handlers and its paths. The RPC endpoint keeps the provider layer thin: `rpc/index.ts` checks the endpoint against `REMOTE_NAMESPACES`, decodes the Typert envelope and calls a handler map assembled from the per-area modules; every handler delegates to `@lucky/agent-contract` services or lucky packages, so the client never sees the agent engine's own API.

Performance rules are structural rather than per-handler: the process-wide semaphore runs before dispatch, so no route adds its own limit; the favicon is read once at boot so a poll never touches disk; media responses stream through `pipeWebStream` with backpressure; and a streaming chat turn runs as one background loop publishing frames on the bus rather than holding an HTTP connection open.

### Source map

| File | Role |
|---|---|
| [`src/server.ts`](src/server.ts) | `serve()`: the request pipeline, the `apiRoutes` table (media/static/webhooks + RPC), web-head listener and document mount, favicon, WebSocket attach, ready lines and shutdown |
| [`src/http.ts`](src/http.ts) | node:http helpers: JSON/text/bytes responses, stream piping, Web `Request` bridge, route table and `dispatch()` |
| [`src/concurrency.ts`](src/concurrency.ts) | The process-wide in-flight counter, `withSlot()` and the desktop update handoff's admission lock |
| [`src/desktop-channel.ts`](src/desktop-channel.ts) | The shell's IPC lifecycle channel (dsh's desktop-host protocol): readiness from the boot state, shutdown routing, the update-task lock and quit inspection |
| [`src/ws-events.ts`](src/ws-events.ts) | The `/ws` bridge: the gateway envelope, the `gateway.ready` greeting with readiness facts, dotted event types and the per-client session filter |
| [`src/middleware/web-auth.ts`](src/middleware/web-auth.ts) | Browser-session auth for the web head: `?token=` exchange → signed cookie through `ctx.remoteUrl`, documents/API gated, static media anonymous |
| [`src/rpc/index.ts`](src/rpc/index.ts) | The RPC endpoint: endpoint check, Typert envelope decode, handler dispatch and `server-response` framing |
| [`src/rpc/handlers.ts`](src/rpc/handlers.ts) | `skillStore`, `mcp`, `toolCatalog`, `providers`, `config`, `registry` handlers |
| [`src/rpc/core.ts`](src/rpc/core.ts) | `plugins`, `theme`, `model`, `dsh`, `agentUpdate`, `tray` handlers |
| [`src/rpc/session.ts`](src/rpc/session.ts) | `sessions` and `agents` handlers over the session-console seam and the agent registry/store |
| [`src/rpc/chat.ts`](src/rpc/chat.ts) | `chat.send`, `chat.attach`, `chat.cancel` — background turns publishing `chat:frame` / `chat:done` / `chat:error` bus events |
| [`src/rpc/org.ts`](src/rpc/org.ts) | `personas`, `permissions`, `memory`, `gateway` handlers |
| [`src/rpc/media.ts`](src/rpc/media.ts) | `live2d`, `tts` (incl. `synthesize`) and `references` handlers |
| [`src/rpc/usage.ts`](src/rpc/usage.ts) | `usage` handlers (the `ctx.lucky` usage methods) |
| [`src/rpc/visibility.ts`](src/rpc/visibility.ts) | `isVisibleSession` — the console session-list rule kept free of route imports for its test |
| [`src/schemas.ts`](src/schemas.ts) | `ChatRequestSchema`, `TTSRequestSchema`, `CreateEngineSchema`, `UpdateEngineSchema` |
| [`src/session-console.ts`](src/session-console.ts) | `sessionConsole()` — the connected agent's `AgentSessionConsoleService` |
| [`src/routes/capability/live2d.ts`](src/routes/capability/live2d.ts) | The Live2D model tree bytes at `/media/live2d/files/*` |
| [`src/routes/core/static.ts`](src/routes/core/static.ts) | `/health`, provider icon bytes, the client-plugin manifest and bundle |
| [`src/routes/core/web.ts`](src/routes/core/web.ts) | The built `@lucky/web` document, mounted last and only on the web head: MIME table, asset caching, reserved API paths |
| [`src/routes/org/persona.ts`](src/routes/org/persona.ts) | `GET /media/personas/:id/avatar` — avatar bytes |
| [`src/routes/org/gateway.ts`](src/routes/org/gateway.ts) | Inbound webhooks (`/hooks/webhook/*`, Feishu `/hooks/feishu/webhook` and instance callback) delegated to the gateway service |

### Chat turns and the event push

`chat.send` runs `invoke()` from `@lucky/agent` and publishes its wire frames on the shared bus as `chat:frame` / `chat:error` / `chat:done` events keyed by `requestId`; `ws-events.ts` wraps every bus event in the gateway's `{ method: "event", payload: { type, … } }` envelope with the event name dotted (`chat:frame` → `chat.frame`), and filters per client on the `sessionId` query parameter — an event carrying another session's `sessionId` (or `parentSessionId`) is dropped, and a payload with neither reaches every client (`session:active-changed` is always forwarded). The client opens the socket, calls `chat.send`, and folds the frames until `chat.done`; `chat.cancel` aborts the in-flight turn through the same `AbortController`.

### Web-head auth

The backend port is the local desktop's API (loopback, no session cookie). The web port gates documents (`/`, `/index.html`, `/ask.html`, `/approval.html`) and `/api/*` through the connected agent's `ctx.remoteUrl` service: a request without a valid browser session gets 401 (or the token-URL exchange handler's redirect/cookie), while hashed assets, media routes and other static files pass anonymously. A missing `remoteUrl` service answers 503 rather than opening the port.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [api/ domain README](../README.md) — the family, including the shared usage wire shapes.
- [@lucky/agent-contract](../../agent/contract/README.md) — the service tree the RPC handlers delegate to and the Remote namespace declaration (`remote.js`).
- [@lucky/api-types](../types/README.md) — the usage shapes the console parses.
- [@lucky/client-runtime](../../client/runtime/README.md) — the client Remote stack and event-socket client that speak this surface.
- [@lucky/dsh-core](../../dsh/core/README.md) — the default implementation's host and turns behind the contract.

-----

<a id="model-experience"></a>
## Model Experience

None as a package — it serves the model's input and output but declares no prompt section or tool. A turn's model-visible surface is assembled by the dsh plugin rows the embedded host boots.

#### KV Cache effect

No direct effect. The handlers forward whole prompts; what a provider caches is decided by the session log the turn appends to.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The favicon is read once at boot** — replacing the brand asset requires a restart, and a missing file silently drops the route rather than failing boot.
- **The semaphore is process-wide and not a timeout** — a slow handler keeps its slot; the 65th concurrent request is rejected, which bounds pressure but cannot interrupt anything. Streaming chat no longer holds an HTTP connection, so it no longer needs a path exemption.
- **CORS is `*`** — accepted because the API is loopback-only and the routes carry no credentials; a deployment that binds a routable interface would need to revisit it.
- **RPC inputs are plain objects** — the Typert envelope carries the method input as `payload.args.input`; validation and error mapping are per handler, and an unknown endpoint is only distinguishable by the 404 before dispatch.
- **TTS synthesis is buffered** — `tts.synthesize` answers `{ base64, contentType }` with the whole audio payload rather than streaming bytes; PCM-decoding engines still transcode server-side before encoding.
- **No barrel module exists** — the manifest declares subpath patterns (`./*.js`, `./**/*.js`) and no `.` entry, and the package has no `src/index.ts`; consumers import subpaths (`@lucky/api-server/server.js`, `@lucky/api-server/http.js`, `…/rpc/org.js`).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

New RPC methods have a checklist rather than a gate: declare the namespace/method in `@lucky/agent-contract/remote.js`, add the handler to the matching module under `src/rpc/`, delegate to a contract service or lucky package (never to an engine internal), keep the project convention of sub-second responses with `fs/promises` and `AbortSignal` plumbed through anything long-running. A new HTTP route is only warranted for bytes, webhooks or health — anything JSON goes on the RPC surface, and pushed streams go on the bus/event socket. The pipeline order is the other thing to keep in mind — `withSlot` runs before dispatch, so overflow never reaches the route and slow logging still sees the 503.

</details>
