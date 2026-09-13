# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Monorepo layout (pnpm workspaces)

```
lucky/
  apps/server/    ← backend agent + HTTP API (package name "lucky"; src/, tsconfig*.json, eslint.config.js)
  apps/desktop/   ← Live2D Electron client (package name "lucky-live2d"; src/ main+preload+shared, renderer/, electron.vite.config.ts, electron-builder.config.cjs)
  plugins/        ← lucky-* dsh plugins (@lucky/* workspace packages; each builds src/ → lib/index.js, the entry its package.json main/exports declares)
  scripts/        ← lucky.mjs (global `lucky` bin), build-plugins.mjs
```

Root is `lucky-monorepo` and owns only orchestration. In this doc, `src/` means `apps/server/src/` and `renderer/` means `apps/desktop/renderer/` unless prefixed.

The server package is named **`lucky`** and must stay that way: `apps/server/package.json` is the dsh heal anchor (`getPackageJsonPath()` in `src/dsh/host.ts`), the runtime identity plugins resolve `lucky/dist/*` against, and what `healProfilesModuleFallback` symlinks into the profile closure. The bundle patch overlay (`plugins/lucky-bundle/cordis.patch.yml`) is found by walking up from the app package — the workspace root in dev, the app dir itself in the packaged bundle. `plugins/*` are workspace packages (`@lucky/*`, `workspace:*` deps); their dsh peer ranges are pinned to the server's rc line — never leave them floating `*`, or resolution drifts into unpublished dsh releases.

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

`initCoreServices()` in `src/services/bootstrap/bootstrap.ts` boots everything — the sync config/permissions/mode bring-up (`initOnce`) plus the async phases `live2d`, `knowledge`, `skills`, `dsh`, `tools`. Both `src/index.ts` (serve path) and `src/api/server.ts` (`serve()`) call it — **never add entry-point-specific init; extend bootstrap**. `loadConfig()` ensures only `~/.lucky/` root; each service creates its own subdir — do not pre-create directories centrally. Init is numbered (follow the inline step numbers); order matters: the `dsh` phase ends with `loadExternalMcpTools()`, which mounts the configured MCP rows onto `ctx.tools` and waits for them to settle — so the tool catalog a turn binds is populated before the first turn runs.

### Agent pipeline

Turns run on the native dsh agent driver — `src/dsh/loop.ts` drives `ctx.agents` through followup/steer, and lucky has no loop of its own. `src/agents/` is the compatibility surface around it: `core/state.ts` (agent state + `AgentMode`), `core/registry.ts` (the live agent registry every agent-facing route reads), `core/mode-store.ts`, `wire.ts` (the `IResponseMessage` frame contract `/api/v1/chat` streams), `query/types.ts` (park-verdict vocabulary). LangChain survives as vocabulary only — `lcTool`/`StructuredTool` for lucky's own tool modules, `BaseMessage` for session normalization; the loop, the model call and the agent runtime are dsh's.

- Wire frames are derived, not emitted by a lucky loop: `installFirehose` taps `session/event` (`turn/start`, `tool/call`, `tool/result`, `assistant/message`, `turn/end`) for the settled frames and `agent/assistant-stream` for live content/thinking deltas.
- `invoke` (`src/dsh/loop.ts`) is the turn entry: model selection is config-driven (`config.defaults.model.primary`, format `"provider/modelId"`), overridable per-session, resolved through the provider store. Returns `string` or `AsyncGenerator<IResponseMessage>`; a line the dsh command registry resolves executes off-model and never opens a turn. `InvokeOptions.unattended: true` sets the session's approval policy to `never` (or a named native permission preset), so gateway/skill-learner/subagent turns never park on a prompt nobody can answer.
- Interrupt/resume: an interactive park (`holdPark`) suspends the turn and emits the client park frame; the frontend's verdict POST resolves it through `resolvePark`. `installAnswerers` registers lucky's answerers on the dsh approval and user-questions waterfalls — parks for chat-driven sessions land on the Live2D window, every other session keeps the dsh inline card.
- `services/usage/store.ts`: global usage store at `~/.lucky/usage.db` (hermes-parity) — one row per model call, keyed by message id, written on the `assistant/message` tap; usage survives session reset/delete by design.
- `src/tools/`: `initBuiltinTools()` auto-loads every `*.tool.ts` under it (`mcp_auth`, `edit_persona`); the `ToolMeta` side-table carries the render hints (riskLevel, interactive, showDiff) the TUI reads. The catalog a turn binds is `ctx.tools` — dsh's own rows (`read`/`write`/`edit`/`bash`/`skill`/…) unioned with the lucky plugins' (`mcp__<server>__<tool>`, `memory`, `persona`), not this module's array.

### Services, config, file IO

- `persona/persona.ts`: `ensureDefaultPersona()` seeds `~/.lucky/characters/lucky/persona.json` from `DEFAULT_PERSONA` **only when the file is missing**; once on disk, user edits survive every restart. To roll a default change out, delete that file and restart (or hand-merge). Other persona ids are never touched. `setSessionPersona(sid, pid)` writes `config.json`'s `personas` map — the ONLY binding store (`sessions/<id>/session.json` is dead; nothing writes it). The dsh-side prompt card rides `plugins/lucky-persona`'s `systemPrompt` section, which prewarms bound sessions at apply.
- `src/config/index.ts`: singleton `config`, Zod-validated (`config/schemas.ts`), **mtime+env-snapshot hot reload** + self-healing: an unparseable file is backed up to `.bak` and the process serves last-known-good (a cold start serves regenerated defaults). `watchFile` fires `onConfigChange` listeners.
- `bootstrap/cache.ts`: mtime-keyed LRU (256 entries, 2 s TTL floor) for read-heavy route handlers — `cachedJson(key, file, loader)`, `cachedByMtimes(key, files, loader)`, `cachedJsonString` (pre-serialised so `c.body(str, …)` skips Hono's per-poll `JSON.stringify`), plus explicit `invalidate(key)` after programmatic writes.
- `memory/knowledge.ts`: flat-file KB at `~/.lucky/knowledge/<charId>/`; only `facts.json` is injected into the system prompt. Curated notes / user profile are the `@lucky/dsh-memory` plugin's (dsh `lucky_memory` storage domain + a `memory` tool).
- `skills/skill.ts`: `~/.lucky/skills/<name>/SKILL.md` via `@mcp-b/agent-skills`; discovery/install ride the skills.sh hub.
- `tts/tts.ts`: registry; `"edge"` provider → msedge-tts, else generic HTTP T2A. **`apiKey` is re-read from the provider store on every `synthesize`** (hot rotation).
- File IO: `src/dsh/fs.ts` — seam-primary (ctx.fs waterfall + observation policy); model-facing read/write presentation (read windows/caps, unified diffs, CRLF-safe line edits) sits in the same module, with a direct node:fs path only as no-host fallback. No version history / backup / rollback (dsh parity — removed in the D1 integration).
- `session/` (facade over the dsh session log, all I/O via `fs/promises`), `bootstrap/events.ts` (typed EventEmitter `bus` + `dispatch`).

### API layer (`src/api/`)

- `server.ts` boots Hono on port 14521 with four middlewares: `cors`, `compress`, a slow-request logger (>50 ms or non-2xx), and `withSlot` (process-wide in-flight cap, 64, returns 503 on overflow). Bind the HTTP port **before** background phases settle; `prewarmHotCaches()` fires after bind to warm the hot read-side caches.
- `concurrency.ts`: `withSlot(fn)` semaphore. **Not a timeout** — slow handlers keep running, the next caller is rejected. Prevents chat/TTS backpressure from bleeding into read-only endpoints; streaming chat bypasses the cap.
- `openapi.ts`: Scalar spec at `/docs`, JSON at `/openapi.json`, derived from the same Zod (`src/api/schemas.ts`) the routes validate against.
- Routes under `src/api/routes/` are Hono sub-apps, grouped by resource dir (`core`, `chat`, `session`, `capability`, `org`, `openai`) and mounted per resource under `/api/v1/<resource>` (`/health` sits at the root). Use `services/bootstrap/cache.ts` for read-heavy endpoints, `c.body(json, 200, { "Content-Type": "application/json; charset=utf-8" })` for pre-serialised responses.
- `ws-events.ts`: WebSocket bridge at `/api/v1/chat/events` — `gateway.ready` on accept, then every bus event in the gateway envelope, filtered by the connecting client's `sessionId`. Attached to the HTTP server in `server.ts`.

### MCP — client only

`services/mcp/index.ts` owns the config surface (`~/.lucky/mcp.json` + `config.json`'s `mcpServers`) and pushes one mount spec per server to the `@lucky/dsh-mcp` plugin, which mounts an `@deepseek-ai/dsh-mcp-client` row per server (connection, reconnect, tool registration). Tools land on `ctx.tools` as `mcp__<server>__<tool>`, so both loops consume them with no mirror. Remote entries are probed with a 15 s timeout; a broken server is skipped, never blocking the agent. OAuth tokens stay in `~/.lucky/mcp-tokens/`. There is no lucky-side MCP **server**.

### Frontend/backend relationship

`apps/desktop` (package `lucky-live2d`) is the bound frontend — electron-vite, `src/main` (main process), `src/preload`, `src/shared`, and `renderer/` (MPA: `index.html` pet+settings+agents, `ask.html`, `approval.html` as lightweight dedicated entries). It talks to the backend over `http://localhost:14521`. Chat streams over the SSE API (`POST /api/v1/chat`); the request carries no tools — the Live2D stage tools are registered in `ctx.tools` like every other lucky tool (`plugins/lucky-tools/src/live2d.ts`, declarations in `src/tools/live2d/`), and the pet renderer executes the calls it receives on the stream (`client-tool:<name>`), the host-side body returning a stub.

## On-disk layout (`~/.lucky/`)

```
config.json (+ .bak)            characters/<id>/persona.json
permissions.json (+ .bak)       knowledge/<charId>/{catalog.json,*.md,*.jsonl,facts.json}
mcp.json   mcp-tokens/          skills/<name>/SKILL.md   skills.json
agents/<name>.json              live2d/lucky/  live2d-config.json  voice-models/
tools.json   registries.json    file-history/<sid>/__blobs__   logs/
usage.db   providers.json
```

`sessionId` is the dsh session id — the durable-log key every route addresses — and the key of `config.json`'s `personas` binding map. Default session is `"main"`. Default model is unset (`config.defaults.model.primary` empty = "not chosen yet"; pick per session/config), default persona `lucky`. Session logs and the memory notes live under `$DSH_HOME` (session store / `storages/`), not under `~/.lucky/`.

## Conventions

- **dsh-first** — dsh is the primary engine; lucky is additive extension support only. Anything touching dsh goes through its official seams (ctx.skills/ctx.tools registries, approval/user-questions waterfalls, settings namespaces, the `--patch` overlay with insert rows). Never invent parallel mechanisms or guess dsh APIs — verify against the installed `node_modules/@deepseek-ai/*` source (ground truth); if a needed seam doesn't exist, report it, don't fabricate a lucky-side replacement. Lucky adapts to dsh, never the reverse.
- **No hardcoding, no over-config** — pull from config/env only what's truly runtime-variable (model, api keys, ports, user-overridable paths). Implementation-internal values (format strings, algorithm constants, derived ids) stay in code; don't move them to config just to look "configurable".
- **Don't reinvent** — reuse existing services/utils/tools; if a helper exists, use it; check before adding new abstractions.
- **Minimal code** — if one line solves it, write one line. No verbose comments, no scaffolding for hypothetical futures.
- Windows-first assumptions throughout: GBK decode fallback in the bash/read decode path, `chcp 65001` at process startup (console code-page), `findGitBash()` for the Live2D model unzip, CRLF-normalised line edits in the fs write path.
- Comments describe mechanism, not values — don't reference specific Live2D part ids / action names / model names or "see file X" cross-refs.
- **API performance** — all routes must be sub-second; chat/TTS must not bleed latency into read-only endpoints; one slow endpoint must not cascade into others. New endpoints MUST:
  - Use `fs/promises` only — no `readFileSync` / `writeFileSync` / `statSync` / `existsSync` / `readdirSync` in route handlers or service functions.
  - Wrap read-heavy handlers in `cachedJson` / `cachedByMtimes` from `src/services/bootstrap/cache.ts`, keyed off the file(s) the loader reads.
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
- **Live2D Front providers-panel.tsx** copy them exactly when aligned → "~\WebstormProjects\cc-switch"
- **Plugin / Memory / Session** copy them exactly when aligned → "~\WebstormProjects\hermes-agent"
  - **Plugin** It is a high-performance, unified, universal, and multi-compatible (Claude Code / Hermes)
