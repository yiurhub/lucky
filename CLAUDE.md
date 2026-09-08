# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Monorepo layout (pnpm workspaces)

```
lucky/
  apps/server/    ← backend agent + HTTP API (package name "lucky"; src/, tsconfig*.json, .eslintrc.js)
  apps/desktop/   ← Live2D Electron client (package name "lucky-live2d"; src/ main+preload+shared, renderer/, electron.vite.config.ts, electron-builder.config.cjs)
  plugins/        ← lucky-* dsh plugins (@lucky/* workspace packages; lib/ is tsdown output)
  scripts/        ← lucky.mjs (global `lucky` bin), build-plugins.mjs
  docs/
```

Root is `lucky-monorepo` and owns only orchestration. In this doc, `src/` means `apps/server/src/` and `renderer/` means `apps/desktop/renderer/` unless prefixed.

The server package is named **`lucky`** and must stay that way: `apps/server/package.json` is the dsh heal anchor (`getPackageJsonPath()` in `src/dsh/host.ts`), the runtime identity plugins resolve `lucky/dist/*` against, and what `healProfilesModuleFallback` symlinks into the profile closure. The bundle patch overlay lives at the workspace root (`plugins/lucky-bundle/cordis.patch.yml`) and is resolved two levels above the app package. `plugins/*` are workspace packages (`@lucky/*`, `workspace:*` deps); their dsh peer ranges are pinned to the server's rc line — never leave them floating `*`, or resolution drifts into unpublished dsh releases.

## Commands

```bash
pnpm dev            # concurrently: server (serve) + desktop (electron-vite dev)
pnpm serve          # backend: node --import tsx src/index.ts serve  (cwd apps/server)
pnpm desktop        # desktop: electron-vite dev  (cwd apps/desktop)
pnpm build          # server tsc build + tsc-alias (→ apps/server/dist, @/* rewritten to relative) + plugins libs + electron-vite build (desktop out/)
pnpm build:desktop  # electron-vite build (cwd apps/desktop, no launch)
pnpm dist           # one command: pnpm build + NSIS installer (apps/desktop/release/); backend is assembled at package time
pnpm typecheck      # pnpm -r typecheck: server (tsc --noEmit + tsconfig.plugins.json) and desktop (tsc --noEmit)
pnpm check          # typecheck + lint (the gates; one shared root eslint.config.js)
node scripts/lucky.mjs …  # global `lucky` entry (npm link from root); spawns apps/server with tsx
```

`typecheck` + `lint` are the static gates; there is no test runner. Dependency operations use **pnpm** (`pnpm-workspace.yaml`, `nodeLinker: hoisted` — all deps hoisted to the root `node_modules/`; tsx resolves tsconfig `paths` from the **cwd**, so always start the server through pnpm scripts or from `apps/server/`, never raw node from root).

**Packaging** — `pnpm dist` produces the single Windows distributable; electron-builder (`--config electron-builder.config.cjs`) assembles the bundled backend at package time from the real source locations (no staging dir): `../server/{package.json,dist,public}` → extraResources `backend/`, `plugins/*` manifests + lib → `backend/plugins/`, desktop `renderer/public/favicon.ico` → `resources/favicon.ico` (also win.icon; each app keeps its own `public/favicon.ico` — server reads `apps/server/public/`). afterPack copies the hoisted runtime from the root `node_modules` (filters `.bin`/`.pnpm`/`electron`), the `@lucky/*` links from `apps/server/node_modules`, and writes the `lucky` self-copy (`package.json` + `dist`) so `lucky/dist/*` resolves in-bundle. Server `build` runs tsc-alias after tsc — emitted `dist/` has no `@/*` specifiers, so the packaged backend boots on bare node. The packaged main process spawns it itself (`src/main/backend.ts`: `process.execPath` + `ELECTRON_RUN_AS_NODE=1 resources/backend/dist/index.js serve`); `LUCKY_BACKEND_URL` points the app at an external backend instead. Dev is unchanged — serve and electron-vite run separately. The electron-builder binaries mirror + `--use-system-ca` are baked into the desktop `dist` script (corporate TLS).

**Stale-artifact trap**: `apps/server/dist/` and `plugins/*/lib/` are build outputs that src-side tools and the dsh plugins import (via `lucky/dist/...`). After any src/ edit, typecheck and runtime may silently use STALE copies — recurring false errors/crashes (inject lists, deleted modules). Before any verification pass, run `pnpm build` (rebuilds both).

Run modes (dispatch in `apps/server/src/index.ts` on `process.argv`; `--dangerously-skip-permissions` / `--permission-mode <m>` apply to both):

- **serve** (default — no args, or explicit `serve`): `initCoreServices()` then `serve()` — HTTP API (Hono on **port 14521** from `config.api.port`; Scalar docs at `/docs`, spec at `/openapi.json`) plus the embedded dsh web host. `pnpm serve` passes `serve` explicitly so existing launchers keep working.
- **dsh command head** (any other args): `lucky` replaces the `dsh` binary — `web` / `plugin` / `--profile` / `--patch` / `--dump-config`, dispatched by `src/cli/head.ts` (mirrors the dsh bin switch over dsh's hash-named lib chunks). No lucky service boots here; the profile's composed tree owns the process, and inner args ride into `ctx.cmdlineArgs` for the profile's app plugins to parse.

Path aliases: server `@/*` → `apps/server/src/*` (`apps/server/tsconfig.json`, NodeNext — use `.js` specifiers in imports even though source is `.ts`); desktop `@main/*` `@preload/*` `@shared/*` → `apps/desktop/src/*` and `@renderer/*` → `apps/desktop/renderer/*` (`apps/desktop/tsconfig.json`, Bundler resolution).

## Architecture

### Single source of init

`initCoreServices()` in `src/services/bootstrap/bootstrap.ts` boots everything (config, dirs, persona, memory, knowledge, skills, MCP tools, agent, cron/tasks). Both `src/index.ts` (serve path) and `src/api/server.ts` (`serve()`) call it — **never add entry-point-specific init; extend bootstrap**. `loadConfig()` ensures only `~/.lucky/` root; each service creates its own subdir inside its own `initXxx()` — do not pre-create directories centrally. Init is numbered (follow the inline step numbers); order matters: **external MCP tools must `registerExternalTools()` before `initAgent()`** so the builtin+MCP tool pool is populated before the first turn binds them.

### Agent pipeline (`src/agents/`)

LangChain 1.x only (LLM clients + `BaseMessage` types); the LangGraph `StateGraph` runtime was purged in favour of a hand-rolled async-generator loop (`loop.ts`). Same control flow, three LangGraph primitives gone — `interrupt()`/`Command({resume})`, `Command({goto})`/reducer ops, and `compiled.stream({streamMode})`:

```
callModel ⇄ approveTool ⇄ tools → reviewOutput → {compactContext | finalize}
```

- `state.ts`: `AgentStateType` (messages, `phase`, `pendingApprovals`, accumulating `errors`, `metadata`).
- `loop.ts`: `runTurn` drives `llm.stream()` directly and emits the `StreamChunk` variants itself (`message_start`/`token`/`thinking*`/`tool_start`/`tool_end`/`phase`/`error`). LLM call has retry (3×, exp backoff), 120s timeout, shared circuit breaker (5 rate-limit → 30s open) — all inline. **Interrupt/resume without LangGraph**: at an approval/ask point the loop creates a deferred promise, yields a `ParkSignal` (`pipeTurn` strips it, registers the suspended generator, emits the client-facing `{type:"interrupt"}`), and `await`s the deferred; `runResume` resolves it and the _same_ generator resumes — no checkpoint replay, so an interrupt surfaces exactly once (the old second-approval-hang is structurally gone). `ask`/`exit_plan_mode` are special-cased in `executeTools` (their bodies used to call `interrupt()`).
- `nodes.ts`: pure helpers now (no node factory) — `compactMessages`, `ensureSystemFirst`, `sanitizeToolMessages`, `computeApprovalDiff`, `rebuildMessage` (revives lc-serialised checkpoint dicts back to live `BaseMessage`). Imported unchanged by `loop.ts`.
- `tools.ts`: ~15 builtin tools (`bash`, `read`/`write`/`find`, `memory_*`, `cron_add`, `task_add`, `skill`, `ask`). `ToolMeta` decorator carries render hints (riskLevel, interactive, showDiff) read by the TUI + loop. `registerExternalTools(extra)` appends MCP tools, dedupes by name (builtins win).
- `index.ts` `createLLM` / `invoke`: model selection is config-driven (`config.defaults.model.primary`, format `"provider/modelId"`), overridable per-session. Provider `api` field picks `ChatOpenAI` vs `ChatAnthropic`. `invoke()` returns `string` or `AsyncGenerator<StreamChunk>`. `InvokeOptions.unattended: true` skips prompting AND auto-denies prompt-verdict tools in `executeTools` (CC `shouldAvoidPermissionPrompts` / hermes `_subagent_auto_deny` parity) — cron/task/subagent/background never park a turn no one can resume; `ask` returns `(no answer)`.
- `checkpoint.ts`: explicit `persistCheckpoint(threadId, channelValues, metadata)` after tools + at finalize replaces LangGraph's per-node auto-checkpoint; `readLatestCheckpoint`/`readCheckpointHistory` back `getAgentState*`; `syncCheckpoint` still writes the `messages`/`messages_fts*` tables read by `sessions.ts`/search. Per-thread SQLite at `~/.lucky/sessions/<threadId>/checkpoints.db` (WAL).
- `usage.ts`: **global** usage store at `~/.lucky/usage.db` (hermes-parity) — one row per LLM call, keyed by message_id; usage survives session reset/delete by design (nothing session-scoped is ever wiped). `state_meta` marks the one-time migration from the legacy per-session `usage_log` tables. `usage.ts` route folds these rows directly.

### Services (`src/services/`)

- `persona.ts`: `initPersona()` seeds `~/.lucky/characters/lucky/persona.json` from `DEFAULT_PERSONA` **only when the file is missing**; once on disk, user edits survive every restart. To roll a default change out, delete that file and restart (or hand-merge). Other persona ids are never touched. `setSessionPersona(sid, pid)` writes `config.json`'s `personas` map — the ONLY binding store on the dsh integration (`sessions/<id>/session.json` is dead; nothing writes it). Bind/switch/create-with-persona/delete all funnel through the map; the dsh-side prompt card rides `plugins/lucky-persona`'s `systemPrompt` section, which prewarms bound sessions at apply.
- `config/index.ts`: singleton `config`, Zod-validated (`config/schemas.ts`), **mtime-based hot reload** + self-healing (parse failure → recover `.bak` → else regenerate defaults; atomic write via rename). `watchFile` fires `onConfigChange` listeners.
- `cache.ts`: mtime-keyed LRU (256 entries, via `lru-cache`) for read-heavy route handlers. Exports `cachedJson(file)`, `cachedByMtimes(files)`, `cachedJsonString(files)` (pre-serialised so `c.body(str, …)` skips Hono's per-poll `JSON.stringify`). Invalidates on file mtime change; explicit `invalidate(key)` after programmatic writes.
- `memory.ts`: wraps mem0 (default Ollama embedder/llm, in-memory sqlite vector store); session-scoped (`agentId: sessionId`).
- `knowledge.ts`: flat-file KB at `~/.lucky/knowledge/<charId>/`; only `facts.json` is injected into the system prompt. (qdrant is a dep but **only** a mem0 vectorStore option, not used by knowledge.)
- `skill.ts`: `~/.lucky/skills/<name>/SKILL.md` via `@mcp-b/agent-skills`.
- `tts.ts`: registry; `"edge"` provider → msedge-tts, else generic HTTP T2A. **`apiKey` is re-read from config on every `synthesize`** (hot rotation).
- File IO: `src/dsh/fs.ts` — seam-primary (ctx.fs waterfall + observation policy); model-facing read/write presentation (read windows/caps, unified diffs, CRLF-safe line edits) sits in the same module, with a direct node:fs path only as no-host fallback. No version history / backup / rollback (dsh parity — removed in the D1 integration).
- `sessions.ts` (async, all I/O via `fs/promises`), `cron.ts` (croner + file watcher), `task.ts` (data-driven state machine), `events.ts` (EventEmitter `bus`, `CRON_RESULT`/`TASK_RESULT`).

### API layer (`src/api/`)

- `server.ts` boots Hono on port 14521 with three middlewares: `cors`, a slow-request logger (>50 ms or non-2xx), and `withSlot` (process-wide in-flight cap, default 64, returns 503 on overflow). Bind the HTTP port **before** background phases settle; `prewarmHotCaches()` fires after bind to warm the hot read-side caches.
- `concurrency.ts`: `withSlot(fn)` semaphore. **Not a timeout** — slow handlers keep running, the next caller is rejected. Prevents chat/TTS backpressure from bleeding into read-only endpoints.
- `openapi.ts`: Scalar spec at `/docs`, JSON at `/openapi.json`. Derive schemas from the same Zod (`src/api/schemas.ts`) the routes validate against.
- Routes under `src/api/routes/` are Hono `Hono()` sub-apps mounted per resource (`/api/v1/sessions`, `/tools`, etc.). Use `src/services/cache.ts` for read-heavy endpoints, `c.body(json, 200, { "Content-Type": "application/json; charset=utf-8" })` for pre-serialised responses.
- `ws-events.ts`: WebSocket bridge for cron/task result events; attached to the HTTP server in `server.ts`. The `/api/v1/chat/events` SSE fallback is a no-op kept for backward compat.

### MCP — client only

`mcp-client.ts` connects to **external** MCP servers (Claude-Code-style `mcpServers` in config) via `@langchain/mcp-adapters` `MultiServerMCPClient` and pulls tools in. The builtin FastMCP **server** was deliberately removed. One client per server, 15s timeout, failures skipped (never block the agent).

### Frontend/backend relationship

`apps/desktop` (package `lucky-live2d`) is the bound frontend — electron-vite, `src/main` (main process), `src/preload`, `src/shared`, and `renderer/` (MPA: `index.html` pet+settings+agents, `ask.html`, `approval.html` as lightweight dedicated entries). It talks to the backend over `http://localhost:14521`. Chat streams over the SSE API (`POST /api/v1/chat`); the frontend may pass `tools` (e.g. `live2d_expression`) that the backend wraps as **passthrough** tools — schema exposed to the LLM, execution client-side on `tool_start` SSE events (backend tool body returns a stub).

## On-disk layout (`~/.lucky/`)

```
config.json (+ .bak)            characters/<id>/persona.json
live2d/lucky/                   knowledge/<charId>/{catalog.json,*.md,*.jsonl,facts.json}
skills/<name>/SKILL.md          memory/{MEMORY.md,USER.md}
sessions/<id>/{session.json,history.jsonl,checkpoints.db}
cron/<id>.json   tasks/<sid>/<id>.json   usage.db
```

`sessionId` is simultaneously the checkpoint thread id, the session dir name, and the mem0 `agentId`. Default session is `"main"`. Default model is unset (`config.defaults.model.primary` empty = "not chosen yet"; pick per session/config), default persona `lucky`.

## Conventions

- **dsh-first** — dsh is the primary engine; lucky is additive extension support only. Anything touching dsh goes through its official seams (ctx.skills/ctx.tools registries, approval/user-questions waterfalls, settings namespaces, the `--patch` overlay with insert rows). Never invent parallel mechanisms or guess dsh APIs — verify against the installed `node_modules/@deepseek-ai/*` source (ground truth); if a needed seam doesn't exist, report it, don't fabricate a lucky-side replacement. Lucky adapts to dsh, never the reverse.
- **No hardcoding, no over-config** — pull from config/env only what's truly runtime-variable (model, api keys, ports, user-overridable paths). Implementation-internal values (format strings, algorithm constants, derived ids) stay in code; don't move them to config just to look "configurable".
- **Don't reinvent** — reuse existing services/utils/tools; if a helper exists, use it; check before adding new abstractions.
- **Minimal code** — if one line solves it, write one line. No verbose comments, no scaffolding for hypothetical futures.
- Windows-first assumptions throughout: GBK decode fallback in `bash`/`read`, `chcp 65001` at process startup (console code-page), Git Bash shell via `findGitBash()` with MSYS env vars (`MSYS_NO_PATHCONV=1`, `MSYS2_ARG_CONV_EXCL=*`) to prevent path mangling, CRLF handling for skill install.
- Comments describe mechanism, not values — don't reference specific Live2D part ids / action names / model names or "see file X" cross-refs.
- **API performance** — all routes must be sub-second; chat/TTS must not bleed latency into read-only endpoints; one slow endpoint must not cascade into others. New endpoints MUST:
  - Use `fs/promises` only — no `readFileSync` / `writeFileSync` / `statSync` / `existsSync` / `readdirSync` in route handlers or service functions.
  - Wrap read-heavy handlers in `cachedJson` / `cachedByMtimes` from `src/services/cache.ts`, keyed off the file(s) the loader reads.
  - Use `cachedJsonString` + `c.body(str, 200, headers)` for endpoints whose response is large (the payload serialises once on miss instead of every poll).
  - Plumb `AbortSignal` through long-running operations (LLM, TTS, MCP probes) so a client disconnect tears down the underlying fetch.
  - Be protected by the `withSlot` middleware (registered globally in `server.ts`) — never add per-route concurrency limits.
  - **No request-level timeouts** — make the endpoint fast, not timeout-fast. The `withSlot` 503 is the only rate-limit.
- **Doc comments, not inline** — function/method explanations go in JSDoc above the signature (`/** … */`). No `/** … */` blocks inside parameter lists. Trim to 2-3 lines describing mechanism; "X field = Y" data descriptions and cross-file "see X" references rot and don't belong.

## Design tooling

- **Frontend UI/UX** → invoke `frontend-design` skill for production-grade, distinctive interfaces (avoids generic AI aesthetics).
- **UI/UX polish / style choices** → invoke `ui-ux-pro-max` skill (styles, palettes, typography, charts, accessibility, shadcn/ui integration).

## Code review

- **Code Review** → invoke `code-review` skill on non-trivial diffs

## Source Code Repository

- **TUI / Agent / Plugin** Core copy them exactly when aligned → "~\WebstormProjects\Claude-Code"
- **Live2D Front agents-panel** copy them exactly when aligned → "~\WebstormProjects\AionUi"
- **Live2D Front CLI Proxy** copy them exactly when aligned → "~\WebstormProjects\AionUi"
- **Live2D Front providers-panel.tsx** copy them exactly when aligned → "~\WebstormProjects\cc-switch"
- **Live2D Front Pixel style borrowing** copy them exactly when aligned → "~\WebstormProjects\observatory"
- **Plugin / Memory / Session** copy them exactly when aligned → "~\WebstormProjects\hermes-agent"
  - **Plugin** It is a high-performance, unified, universal, and multi-compatible (Claude Code / Hermes)
