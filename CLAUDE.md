# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Monorepo layout (pnpm workspaces)

```
lucky/
  apps/server/    ← the backend app: the run-mode dispatcher (src/index.ts) and its tsconfigs — no logic of its own
  apps/web/       ← the web application (package name "@lucky/web"): the vite build over packages/client/* — one index.html booting the cordis plugin kernel (each window is a built-in plugin; installed lucky-agent plugins load beside it) plus the ask/approval MPA entries. The backend serves its dist/, and the desktop shell serves that same built tree to its windows over the `lucky-app://` scheme it owns
  apps/desktop/   ← Live2D Electron shell (package name "lucky-live2d"; dsh desktop's shape — a flat src/ (main + preload), scripts/ build + packaging, tsdown.config.ts, electron-builder.config.mjs). It holds no UI and opens no port: it spawns the **web head** (so the backend it talks to is the very instance a browser reaches at the web app's URL), serves that application's built tree to its windows over its own `lucky-app://` scheme, and owns the OS-level capabilities (window control, native dialogs, the local recognizer, the bubble overlay)
  packages/       ← every capability, dsh-shaped as packages/<domain>/<name> (`packages/*/*` is a workspace glob; a flat `packages/<name>` also works):
                    core/{agent,tools}   session/session   settings/settings
                    memory/memory  persona/persona  skill/skill  mcp/mcp  providers/providers  tts/tts
                    usage/usage  live2d/live2d  registry/registry  plugin/{manager,agent-sdk,host}  util/{core,events,home-paths}
                    boot/{bootstrap,cli}  api/{server,types}  client/{contracts,runtime,theme-sync,client-plugins-hmr,ui-theme,ui-primitives,ui-components,chat,live2d-stage,ui-settings,ui-settings-*,ui-window,ui-window-*}  dsh/core  agent/{contract,runtime}  assets
  plugins/        ← lucky-* dsh plugins (@lucky/dsh-* workspace packages; each builds src/ → lib/index.js, the entry its package.json main/exports declares)
  scripts/        ← lucky.mjs (global `lucky` bin), build-plugins.mjs
```

Root is `lucky-monorepo` and owns only orchestration. Package names follow dsh's rule — a package is `@lucky/<leaf>`, the directory name under its domain (`packages/core/tools` → `@lucky/tools`, `packages/session/session` → `@lucky/session`), and a domain whose capability has one seam repeats the word exactly as dsh does (`session/session`, `skill/skill`). A contract two trees share lives here, never in one tree the other reaches into; each consumer declares the package and imports it by name, and `pnpm build:plugins` builds every package lib alongside the plugin libs.

In this doc, a bare `packages/…` path is relative to the repo root and `src/` under `apps/web` means the web application's own tree — what is left of it once `packages/client/*` holds the shared surface.

The server package is named **`lucky`** and must stay that way: `apps/server/package.json` is the install anchor the dsh profile heal (`healProfilesModuleFallback`) mirrors a dependency closure from, and `appPackageJson()` (`packages/util/core/src/app-paths.ts`) is how the tree finds it — by walking up from the process entry to the one package named `lucky`. The app holds no logic — the dispatcher resolves everything it runs through `@lucky/*` packages. `plugins/*` are workspace packages (`@lucky/*`) whose dsh peer ranges are pinned to the server's rc line — never leave them floating `*`, or resolution drifts into unpublished dsh releases.

Lucky contributes no profile layer on disk: its composition rows are an official `--patch` overlay (`plugins/lucky-bundle/cordis.patch.yml`), located by walking up from the app package — the workspace root in dev, the app dir itself in the packaged backend bundle.

## Commands

```bash
pnpm dev            # concurrently: server (serve) + web/lib watch builds + desktop (tsx scripts/dev.ts) — the artifacts never go stale
pnpm web            # the web head: build apps/web, then serve the app + its API at http://127.0.0.1:5173 and open the browser
pnpm dev:web        # the dev loop: watch-build apps/web + every lib; the backend announces each rebuild and the windows reload
pnpm serve          # backend: node --import tsx src/index.ts serve  (cwd apps/server)
pnpm desktop        # builds every lib + apps/web once, then runs both watch builds beside the desktop: tsx scripts/dev.ts  (cwd apps/desktop)
pnpm build          # server tsc build + tsc-alias (→ apps/server/dist, @/* rewritten to relative) + plugins libs + web dist + desktop shell (lib/)
pnpm build:plugins  # plugins + shared packages libs only (scripts/build-plugins.mjs)
pnpm build:desktop  # desktop build (cwd apps/desktop, no launch)
pnpm package:desktop:win:x64  # one command: build + stage the runtime trees + NSIS installer
pnpm typecheck      # pnpm -r typecheck: server (tsc --noEmit + tsconfig.plugins.json) and desktop (tsc --noEmit -p tsconfig.check.json)
pnpm check          # typecheck + lint (the gates; one root .oxlintrc.json)
node scripts/lucky.mjs …  # global `lucky` entry (npm link from root); spawns apps/server with tsx
```

`typecheck` + `lint` are the static gates; `pnpm --filter lucky selfcheck` runs the `*.selfcheck.mts` `node:test` files that sit beside the modules they cover (excluded from the server build, so they never reach `dist/`), and there is no other test runner. Dependency operations use **pnpm** (`pnpm-workspace.yaml`, `nodeLinker: hoisted` — all deps hoisted to the root `node_modules/`; tsx resolves tsconfig `paths` from the **cwd**, so always start the server through pnpm scripts or from `apps/server/`, never raw node from root).

**Packaging** — `pnpm package:desktop:win:x64` builds the Windows installer: `pnpm build` (server tsc + tsc-alias, plugin libs, web dist, desktop shell) → `apps/desktop/scripts/package-target.ts win-x64` → electron-builder. `apps/desktop/scripts/desktop-build-paths.mjs` owns every path, and everything build-owned lands under `apps/desktop/.build/targets/<target>/` (gitignored): `runtime/` (the bundled Node), `backend/` (the staged backend runtime), `app/` (the Electron app's dependency closure), `artifacts/` (electron-builder's output). Every packaging script is launched through `package-target.ts`, which parses the target, keeps signing credentials out of the build steps, and hands electron-builder the mirror + system-CA environment a shell `set X=Y&&` prefix cannot deliver. `scripts/prepare-runtime.ts` downloads the pinned Node, checks it against Node's own SHASUMS256.txt and self-checks the extracted binary — the packaged app spawns that Node, so the installer needs none on the machine. `scripts/prepare-package.ts` is the ONLY assembler: it `pnpm deploy`s each package's production closure into place, gives the server package one home at `backend/node_modules/lucky/{package.json,dist}` (the spawn entry, the profile heal anchor and the plugins' bare `lucky/dist/*` import all name that one package), copies `plugins/lucky-bundle/cordis.patch.yml` to `backend/plugins/`, prunes what `scripts/runtime-file-policy.ts` drops (package-manager metadata, `*.d.ts`/`*.map`/`*.tsbuildinfo`, and the per-package rules — node-pty's other-platform prebuilds, domino's test fixtures, koffi's import library), and fails loud if any path the boot reads or dependency the main process left external is missing. electron-builder's config is then declarative and per-target. Server `build` runs tsc-alias after tsc, so emitted `dist/` has no `@*` specifiers and the packaged backend boots on bare node. Dev is unchanged — serve and the desktop launcher run separately.

**Stale-artifact trap**: `apps/server/dist/`, `plugins/*/lib/` and `packages/*/*/lib/` are build outputs, and the dsh plugins and any node-side consumer resolve `@lucky/*` through the package `exports` map — `types` → `src/*.ts`, `default` → `lib/*.js`. After any edit, a node-side run may silently use a STALE `lib/` (tsx-side imports read `src/` and look fine). Before any verification pass, run `pnpm build:plugins` (or `pnpm build`) to rebuild every lib.

Run modes (dispatch in `apps/server/src/index.ts` on `process.argv`; `--dangerously-skip-permissions` / `--permission-mode <m>` apply to both — the dispatcher strips that flag pair from the substantive args):

- **serve** (default — no args, or explicit `serve`): `initCoreServices()` then `serve()` — HTTP API (Hono on **port 14521** from `config.api.port`; Scalar docs at `/docs`, spec at `/openapi.json`) plus the embedded dsh web host. `pnpm serve` passes `serve` explicitly so existing launchers keep working.
- **web**: `initCoreServices()` then `serve({ web: true })` — the same backend, bound to **both** the configured port (`config.api.port`, unchanged) and the web application's own (`WEB_PORT`, 5173), with the document mounted at `/` (last, so every API router keeps its paths), the `[Lucky:web] <url>` line, and a handoff to the default browser (`--no-open` suppresses it). The web port serves the app and `/api` on one origin — the address a browser opens, and the head the desktop shell spawns, so both reach the same instance. This is `lucky`'s `dsh web`. `pnpm web` builds `apps/web` first, the way `pnpm desktop` builds the shell.
- **dsh command head** (any other args): `lucky` replaces the `dsh` binary — `plugin` / `--profile` / `--patch` / `--dump-config`, dispatched by `packages/boot/cli/src/head.ts` (mirrors the dsh bin switch over dsh's hash-named lib chunks). No lucky service boots here; the profile's composed tree owns the process, and inner args ride into `ctx.cmdlineArgs` for the profile's app plugins to parse.

Imports: sources are `.ts` but every specifier carries `.js` — NodeNext everywhere. Nothing is reached across trees by path: a `@lucky/*` package is imported by name and resolves through the package `exports` map like any other dependency, its entry `src/index.ts` (dsh's own package shape) and every further module a subpath import (`@lucky/skill/frontmatter.js`). The only aliases left are the app-local ones (`lucky/dist/*` in the server tsconfigs for the built server, `@web/*` in the web app). A shape two trees need belongs in a package, never in an alias into the other tree's source.

## Architecture

### Single source of init

`initCoreServices()` in `packages/boot/bootstrap/src/index.ts` is the one entry both `src/index.ts` (serve path) and `packages/api/server/src/server.ts` (`serve()`) call — **never add entry-point-specific init; extend bootstrap**. It installs the process log sink and delegates to `setup()` (`packages/boot/bootstrap/src/setup.ts`), which awaits the one-time bring-up (`initOnce`, in `packages/boot/bootstrap/src/init.ts`) and then fires the async hot-load phases: `live2d`, `knowledge`, `skills`, `dsh`, `plugins`. Phases are registered up-front, run fire-and-forget, and the HTTP listener binds without waiting on them; the boot is "ready" once none is `pending`. The `dsh` phase is the load-bearing one: it registers `bootDshRuntime` as the host's boot hook and boots the host — the hook materializes the `main` session, bridges the provider store, migrates the retired effort domain, provides `luckyAgentBridge` for the gateway, imports the retired lucky-side MCP store once (`migrateLegacyMcpServers()`) and subscribes the engine's MCP status stream (`watchAgentMcpServers()`), which also relays `mcp.status-changed` to every open panel. A supervised restart re-runs it the same way. A `dsh`-phase failure exits the process (`no degraded mode`); every other phase fails soft. `loadConfig()` ensures only `~/.lucky/` root; each service creates its own subdir — do not pre-create directories centrally.

### Agent pipeline

Turns run on the native dsh agent driver — `packages/dsh/core/src/loop.ts` drives `ctx.agents` through followup/steer, and lucky has no loop of its own. `packages/core/agent/src/` is the compatibility surface around it: `state.ts` (`DEFAULT_SESSION`), `registry.ts` (the live agent registry every agent-facing route reads — one module identity, import it through the package barrel), `wire.ts` (the `IResponseMessage` frame contract `/api/v1/chat` streams, plus `frameText` — the prose drain of a content frame — and the payload types), `query/types.ts` (park-verdict vocabulary). There is no LangChain and no agent graph — those were removed with the dsh integration; the loop, the model call and the agent runtime are dsh's, and permission modes are dsh's session presets (there is no lucky-side mode store). `packages/core/agent/src/index.ts` is the barrel routes import (`invoke`, `ensureDshAgent`, `resolvePark`, registry).

- Wire frames are derived, not emitted by a lucky loop: `installFirehose` taps `session/event` (`turn/start`, `tool/call`, `tool/result`, `assistant/message`, `turn/end`) for the settled frames and `agent/assistant-stream` for live content/thinking deltas.
- `invoke` (`packages/dsh/core/src/loop.ts`) is the turn entry: a session's model is its own bound `"provider/modelId"` when it has one, and dsh's global default otherwise (`ctx.agentDefaultModel`, read through `getGlobalDefaultModel()` — lucky keeps no copy of it), both resolved through the provider store. Returns `string` or `AsyncGenerator<IResponseMessage>`; a line the dsh command registry resolves executes off-model and never opens a turn. `InvokeOptions.unattended: true` sets the session's approval policy to `never`, so gateway/skill-learner/subagent turns never park on a prompt nobody can answer.
- Interrupt/resume: an interactive park (`holdPark`) suspends the turn and emits the client park frame; the frontend's verdict POST resolves it through `resolvePark`. `installAnswerers` registers lucky's answerers on the dsh `approval/request` and `user-questions/request` waterfalls — parks for chat-driven sessions land on the Live2D window, every other session keeps the dsh inline card. Both install from the host boot path, so the listeners predate any turn.
- Subagent work rides `packages/core/agent/src/dispatch.ts` (peer / nested / background runs, all the same primitive: a child session's native agent takes the prompt as a followup turn, unattended).
- `packages/usage/usage/src/store.ts`: global usage store at `~/.lucky/usage.db` (hermes-parity) — one row per model call, keyed by message id, written on the `assistant/message` tap; `input_tokens` is stored TOTAL (input + cache read + cache write). Usage survives session reset/delete by design.
- `@lucky/tools` (`packages/core/tools`) is the single import surface for lucky's tool contract: `defineTool` (body + identity) and the `ToolMeta` decorator side-table (`displayKeys`, `customLabel`, `mutates`, `readOnly`). One package, three consumers — the backend declaration (`packages/persona/persona/src/edit-persona.tool.ts`), the client tree (`packages/live2d/live2d/src/tools.ts`, which `@lucky/live2d-stage` and the pet window import) and the dsh tool plugins (`@lucky/dsh-tool-*`) that project them — so a tool declared anywhere reads the same `toolMeta`. Tools register into `ctx.tools` through dsh plugins: `edit_persona` is projected by `@lucky/dsh-tool-*`, and **the Live2D stage tools are declared in `@lucky/live2d`** because their bodies run in the pet window. The catalog a turn binds is `ctx.tools`: dsh's own rows (`read`/`write`/`edit`/`bash`/`skill`/…) unioned with the plugins' (`live2d_*`, `play_motion`, `memory`, `edit_persona`, `mcp__<server>__<tool>` from the agent's own MCP manager).

### Services, config, file IO

- `packages/persona/persona/src/index.ts`: `ensureDefaultPersona()` seeds `~/.lucky/characters/lucky/persona.json` from `DEFAULT_PERSONA` **only when the file is missing**; once on disk, user edits survive every restart. To roll a default change out, delete that file and restart (or hand-merge). Other persona ids are never touched. `setSessionPersona(sid, pid)` writes `config.json`'s `personas` map — the ONLY binding store (`sessions/<id>/session.json` is dead; nothing writes it). The dsh-side card rides `plugins/lucky-persona`'s `lucky:persona` systemPrompt section (plus `lucky:persona-prompt`), re-assembled every model step.
- `packages/settings/settings/src/index.ts`: singleton `config`, Zod-validated (`packages/settings/settings/src/schemas.ts`), **mtime+env-snapshot hot reload** + self-healing: an unparseable or invalid file is backed up and the process serves last-known-good (a cold start serves regenerated defaults). `watchFile` fires `onConfigChange` listeners.
- `bootstrap/cache.ts`: mtime-keyed LRU (256 entries, 2 s TTL floor) for read-heavy route handlers — `cachedJson(key, file, loader)`, `cachedByMtimes(key, files, loader)`, `cachedJsonString` (pre-serialised so `c.body(str, …)` skips Hono's per-poll `JSON.stringify`), plus explicit `invalidate(key)` after programmatic writes.
- `packages/memory/memory/src/knowledge.ts`: flat-file KB at `~/.lucky/knowledge/<charId>/`; only `facts.json` is injected into the system prompt. Curated notes / user profile are `@lucky/dsh-memory`'s — markdown files in lucky's own dir (`~/.lucky/memory/USER.md` + `<sid>/MEMORY.md`, owned by `packages/memory/memory/src/notes.ts`) injected as a prompt section, with a model-callable `memory` tool. The files ARE the store; nothing is mirrored into a dsh storage domain.
- `packages/skill/skill/src/index.ts`: `~/.lucky/skills/<name>/SKILL.md`; discovery/install ride the skills.sh hub. The catalog itself is dsh's — `plugins/lucky-skill` mounts `@deepseek-ai/dsh-skill-filesystem` over that root plus the tree's own `.agents/skills` above the app package, and `frontmatter.ts` applies the provider's own frontmatter rules.
- `packages/tts/tts/src/index.ts`: registry; `"edge"` provider → msedge-tts, else generic HTTP T2A. **`apiKey` is re-read from the provider store on every `synthesize`** (hot rotation).
- File IO: `packages/dsh/core/src/fs.ts` — seam-primary (ctx.fs waterfall + observation policy); model-facing read/write presentation (read windows/caps, unified diffs, CRLF-safe line edits) sits in the same module, with a direct node:fs path only as no-host fallback. No version history / backup / rollback (dsh parity — removed in the D1 integration). `~/.lucky/file-history/<sid>/__blobs__/` is **not** history: it is where `config.compaction` externalises oversized tool output, leaving a small `{blob,mime,size}` reference in the message.
- `session/` (facade over the dsh session log — the log itself lives under `$DSH_HOME`'s session store, all I/O via `fs/promises`), `packages/boot/bootstrap/src/events.ts` (typed EventEmitter `bus` + `dispatch`).

### API layer (`packages/api/server/src/`)

- `server.ts` boots Hono on port 14521 with four middlewares: `cors`, `compress`, a slow-request logger (>50 ms or non-2xx), and `withSlot` (process-wide in-flight cap, 64, returns 503 on overflow). Bind the HTTP port **before** background phases settle; `prewarmHotCaches()` fires after bind to warm the hot read-side caches.
- `concurrency.ts`: `withSlot(fn)` semaphore. **Not a timeout** — slow handlers keep running, the next caller is rejected. Prevents chat/TTS backpressure from bleeding into read-only endpoints; streaming chat bypasses the cap.
- `openapi.ts`: Scalar spec at `/docs`, JSON at `/openapi.json`, one entry per mounted route (its selfcheck fails when the spec and the routers disagree in either direction), the request bodies derived from the same Zod (`packages/api/server/src/schemas.ts`) the routes validate against.
- Routes under `packages/api/server/src/routes/` are Hono sub-apps, grouped by resource dir (`core`, `chat`, `session`, `capability`, `org`, `openai`). Each dir's `index.ts` **declares its own mount paths** — read that file for the paths a dir owns, and `server.ts` mounts every router at `/`. Use `packages/boot/bootstrap/src/cache.ts` for read-heavy endpoints, `c.body(json, 200, { "Content-Type": "application/json; charset=utf-8" })` for pre-serialised responses.
- `ws-events.ts`: WebSocket bridge at `/api/v1/chat/events` — `gateway.ready` on accept, then every bus event in the gateway envelope, filtered by the connecting client's `sessionId`. Attached to the HTTP server in `server.ts`.

### dsh host and plugins

`packages/dsh/core/src/host.ts` boots the user's own dsh **web profile in-process** through the official launcher (`runProfile`, globbed out of dsh's hash-named lib chunks — the same path `packages/boot/cli/src/head.ts` uses), with `plugins/lucky-bundle/cordis.patch.yml` as the `--patch` overlay and no `--port` (dsh web's own default applies). The booted host + readiness flag live on a `Symbol.for` global because the backend loads this module twice — src (tsx) and dist (the plugins' `lucky/dist` imports) — and both instances must agree. `isDshHostReady()`/`getDshContext()` are the sync/async faces lucky and the plugins read; the tokened `authenticatedUrl` is resolved once at boot for the agents iframe.

The same module supervises the host, because nothing inside the tree can watch the tree: a cordis listener is an effect of the fiber it is registered on, so it is unregistered before the root emits the status change that would report its own disposal. Liveness is a TCP connect to the host's public `webServer.port` every 5 s (`packages/dsh/core/src/watchdog.ts` owns the policy: 3 misses → restart, 3 restarts → stand down and leave lucky running); a restart disposes the tree, drops lucky's dsh-side caches (`resetDshRuntimeState`), boots again and re-runs the boot hook. `generation` in `getDshHostState()` identifies one tree's lifetime — the agents frame remounts on it. Restart entries: `restartDshHost()` (also `lucky/dist/dsh/host.js`), `POST /api/v1/dsh/restart`, and the `luckyDshSupervisor` service provided on every booted ctx for other plugin rows.

The patch manifest is the map of lucky's dsh surface — `plugins/lucky-bundle/cordis.patch.yml`, with a comment per row. The `web-runtime` row is restated because a row-addressing patch replaces the whole config object rather than merging keys; the `hmr` row enables dsh's own module hot reload over `plugins/` and `packages/` (the tree root comes from the profile's install anchor, since the default base is the profile dir), so a rewritten lib reaches a running host while the backend process still needs a restart.

**Lucky plugins are not dsh plugins.** A lucky-agent plugin is a package tagged `lucky-agent` in `~/.lucky/profiles/default/` (a dsh-shaped pnpm profile: `package.json`, `cordis.patch.yml`, `pnpm-workspace.yaml`, `node_modules/`) and may carry two faces: a browser half (`lucky.client` = web with `exports["./client"]`) and a host half (a Node entry via `exports["."]` or `main`). `@lucky/plugin-manager` installs/removes/updates it through pnpm; the backend publishes the browser rows at `/api/v1/client-plugins` and the lifecycle API at `/api/v1/plugins`. The browser kernel (`packages/client/runtime/src/plugins/host.ts`) loads each client bundle into the console, the pet window and every plugin-declared window on a cordis Context (a frozen `require` table, effect-owned registrations for console pages, pet actions/surfaces/tools and OS windows). `@lucky/plugin-host` mounts each host entry on the backend's own cordis Context and provides `ctx.lucky` (config, events, log, agent, sessions, personas); `@lucky/agent-sdk` is the typed contract. A `plugins:changed` bus event makes every open window retract and re-apply the installed client fibers, and the plugin routes call `reloadLuckyPlugins()` to rebuild the host tree the same way. The workspace `plugins/` tree holds dsh plugin packages only — they compose the dsh tree, and `dsh.client` there is the browser half for dsh's own web UI.

### Agent runtime contract

`packages/agent/contract` (`@lucky/agent-contract`) is the engine-neutral boundary: the service tree lucky's backend consumes (sessions, selection, projections, agents, workspaces, llm, tools, commands, fs, permissions, settings, credentials, events) and the provider protocol. `packages/agent/runtime` (`@lucky/agent-runtime`) selects the adapter from `config.json`'s `agent.runtime` — `dsh` (default) maps to `@lucky/dsh-core/runtime-provider.js`, any other value is imported as a package exporting `createProvider()` — starts it with lucky's boot hook, asserts the required services at boot, and exposes `getAgentContext()` / `getAgentTurns()` / `isAgentRuntimeReady()` / `getAgentRuntimeInfo()`. No lucky module imports an engine directly; adapting a new agent project means installing an adapter package and setting that one config field.

### MCP — the agent layer owns it

MCP belongs to the connected agent, not to lucky. The engine-neutral seam is `AgentMcpService` (`ctx.mcp`, declared in `packages/agent/contract`): list/add/update/remove/enable/probe/restart/authorize/watch. dsh — the default engine — implements it in `plugins/lucky-mcp` (`@lucky/dsh-mcp`) over its own `@deepseek-ai/dsh-mcp-manager` row, which the web profile mounts by default: the manager owns the connections, persists entries in its profile settings, registers tools on `ctx.tools` as `mcp__<server>__<tool>`, and runs OAuth through authorization/credentials. `packages/mcp/mcp/src/index.ts` is only the console side of that seam (rows, write orchestration with probe/rollback, restart, authorization start, the `mcp.status-changed` bus relay) and imports one legacy `~/.lucky/mcp.json` into the manager once. Lucky keeps no server store, no connection, no token file and no `mcp_auth` tool. There is no lucky-side MCP **server**.

### Web and desktop

**The web application is the product; the desktop is a shell around it** — dsh's shape. `apps/web` (package `@lucky/web`) is one vite build over `packages/client/*`: a shared `index.html` boots a cordis Context per document and resolves the window from the plugin registry — the pet, `console`, `agents`, `flyout`, `ask`, `approval` and `bubbles` windows are built-in plugin packages (`packages/client/ui-window-*`), the console pages are built-in plugin packages (`packages/client/ui-settings-*`), and the app's vite build reads every package's `lucky.client` manifest into a virtual composition (no hand-written roster). An unknown `?window=` is an installed plugin's window, and `ask.html` / `approval.html` are dedicated lightweight MPA entries so those popups skip the shared chunk. The kernel also exposes `ctx.theme` (light/dark/system) and the installed-plugin hot reload. Heavy vendors (pixi, CodeMirror, charts, shiki) are split into per-window chunks. Its `dist/` is served by **the backend itself**, so `http://127.0.0.1:5173` is the app and `/api/v1/*` shares its origin — that is what makes `lucky web` a plain browser tab. The client's `dist` is a production dependency of `packages/api/server` (which mounts the static owner) and the only copy either host serves.

`apps/desktop` (package `lucky-live2d`) holds no UI and opens no port of its own. It spawns the **web head** — one instance, one address, one set of state, so a browser tab at that URL is the same backend these windows talk to — and serves the application's built tree to every window over its own `lucky-app://` scheme (dsh's `dsh-app://` shape): the origin a window's storage and CSP belong to, so nothing is `file://`. `web-document.ts` holds that URL (`appUrl`) and answers whether a URL is one of this app's documents (`ownsDocument`, which the CSP scopes to). There is no dev server: the shell starts the backend, which serves the app. A frontend edit is a rebuild — `pnpm dev:web` watch-builds the web app and every lib — and the backend watches the built document it serves (`web-build-watch.ts`, dsh's own stat-poll) and announces the change on the bus, so the windows reload themselves onto the new bundle. What the shell actually owns is the OS-level half: window control (drag, resize, always-on-top, click-through), native dialogs, the offline recognizer, the bubble overlay, the dsh agents view, and packaging.

**The bridge is the capability seam.** A document served by the shell has `window.lucky`; a browser has none, and `@lucky/client-runtime/host.js` resolves that once (`shell`). Everything the *backend* owns — personas, models, sessions, providers, skills, MCP, tools, usage, TTS engines — is plain HTTP through `@lucky/client-runtime/apis/*` (`rest.ts` is the shared transport), so both hosts run the same code with no second path. What stays on the bridge is what only a shell can do; the UI reads `shell` to decide whether to offer it. Client preferences (voice input, the chat input's idle delay, the TTS playback knobs) live in the browser's own storage (`stores/client-settings.ts`) — a browser has one, and the desktop no longer shadows them in a file; `~/.lucky/live2d-config.json` keeps only what the *host* needs (`apiBaseUrl`, `alwaysOnTop`). The session a window follows is the backend's own active-session flag, announced on the bus when `POST /api/v1/sessions/:id/bind` moves it.

Chat streams over the SSE API (`POST /api/v1/chat`); the request carries no tools — the Live2D stage tools are registered in `ctx.tools` like every other lucky tool (`plugins/lucky-tools/src/live2d.ts`, declarations in `packages/live2d/live2d/src/tools.ts`), and the pet window executes the calls it receives on the stream (`client-tool:<name>` / `client-tool-end:<name>`, dispatched in `apps/web/src/app.tsx`), the host-side tool body returning a stub. Live2D model files are served by the backend too (`/api/v1/live2d/model` + `/files/*`, resolved by `packages/live2d/live2d/src/models.ts`) — one resolver, so the stage loads the same URL wherever it runs.

**The web app is a composition of `packages/client/*`.** Its own tree (`apps/web/src/`) holds only what exactly the app owns — `main.tsx` (the kernel boot), `entries/` (the two MPA entries), the global `style.css` and the ambient declarations. Everything two windows need, or that a package needs, lives in a package: `@lucky/contracts` (the shapes main, preload and the windows agree on), `@lucky/client-runtime` (the API clients, stores, event bus, TTS/voice and the browser plugin kernel), `@lucky/ui-theme` (the token stylesheet, the mode runtime and its `lucky.client` plugin), `@lucky/ui-primitives` (the kit), `@lucky/ui-components` (the composed widgets and the icon index), `@lucky/chat` (the conversation surface and its SSE client), `@lucky/live2d-stage` (the model runtime), `@lucky/ui-settings` / `@lucky/ui-window` (the shared console registry, appearance and styles, and the shared window frame/shell/styles) and the `@lucky/ui-settings-*` / `@lucky/ui-window-*` client plugin packages (each page or window plugin owns its own implementation). Those packages are **browser sources, not builds**: they declare an `exports` map pointing at `src/` and a small named surface, because neither TS nor vite substitutes an extension after an `exports` match and one pattern cannot cover a tree mixing `.ts` and `.tsx`. `pnpm build:plugins` skips them — there is no `lib/` to go stale — with the one exception of `@lucky/contracts`, which does declare `lib/` (the preload's CJS pass and the shell's bundler read it) and must be rebuilt after an edit.

## On-disk layout (`~/.lucky/`)

```
config.json  (config.json.corrupt.<ts>.bak only when a load fails)   .env
                                 characters/<id>/persona.json
knowledge/<charId>/{catalog.json,*.md,*.jsonl,facts.json}
mcp.json.imported   (only after the one-time legacy import)   memory/{USER.md,<sid>/MEMORY.md}   profiles/default/  (lucky-agent plugin profile: package.json + cordis.patch.yml + pnpm-workspace.yaml + node_modules)
skills/<name>/SKILL.md  agents/<name>.json
live2d/  voice-models/   (desktop-owned: model tree + STT models)
                                 live2d-config.json   (desktop host only: apiBaseUrl, alwaysOnTop)
tools.json  registries.json  gateway.json   file-history/<sid>/__blobs__
usage.db  providers.json  logs/
```

`sessionId` is the dsh session id — the durable-log key every route addresses — and the key of `config.json`'s `personas` binding map. Default session is `"main"`. The global default model is dsh's own (`ctx.agentDefaultModel`, read through `getGlobalDefaultModel()`), unset until one is chosen in the settings console or per session; default persona `lucky`. Session logs and the dsh storage domains live under `$DSH_HOME`, not under `~/.lucky/`.

## Conventions

- **dsh-first** — dsh is the primary engine; lucky is additive extension support only. Anything touching dsh goes through its official seams (ctx.skills/ctx.tools registries, approval/user-questions waterfalls, settings namespaces, the `--patch` overlay with insert rows). Never invent parallel mechanisms or guess dsh APIs — verify against the installed `node_modules/@deepseek-ai/*` source (ground truth); if a needed seam doesn't exist, report it, don't fabricate a lucky-side replacement. Lucky adapts to dsh, never the reverse.
- **No hardcoding, no over-config** — pull from config/env only what's truly runtime-variable (model, api keys, ports, user-overridable paths). Implementation-internal values (format strings, algorithm constants, derived ids) stay in code; don't move them to config just to look "configurable".
- **Don't reinvent** — reuse existing services/utils/tools; if a helper exists, use it; check before adding new abstractions.
- **Minimal code** — if one line solves it, write one line. No verbose comments, no scaffolding for hypothetical futures.
- **No degradation paths** — migrate once and delete the old path; no legacy overlay, fallback or dual-read. Fail loud.
- **Windows-first** — the tree assumes Windows throughout; extend the handling that is already there rather than adding a platform branch.
- **Comments describe mechanism, not values** — JSDoc above the signature, 2-3 lines, never a block inside a parameter list; no Live2D part ids / action names / model names, no "see file X" cross-refs, nothing about modules that no longer exist.
- **Every package carries its own README** — `README.md` + `README.zh.md` beside its source, in dsh's format; a domain directory carries the `package-group` one, an app (`apps/*`) the app-shape pair (dsh's app READMEs, no frontmatter). Copy an existing pair for the section list, and update it when the surface changes.

## Design tooling

- **Frontend UI/UX** → invoke `frontend-design` skill for production-grade, distinctive interfaces (avoids generic AI aesthetics).
- **UI/UX polish / style choices** → invoke `ui-ux-pro-max` skill (styles, palettes, typography, charts, accessibility, shadcn/ui integration).

## Code review

- **Code Review** → invoke `code-review` skill on non-trivial diffs

## Ponytail (lazy-mode discipline)

On by default, at level **`ultra`** (`%APPDATA%\ponytail\config.json` → `defaultMode`; the SessionStart hook re-reads it every session, so nothing else needs setting). Shortest working diff, stdlib and native features before new code, deletion before addition — see the ruleset the plugin injects. Commands:

- `/ponytail [lite | full | ultra]` — manually switch the intensity level. `/ponytail ultra` enables the strictest code-minimization mode.
- `/ponytail-review` — review the current diff, find the over-engineered parts and suggest deletions.
- `/ponytail-audit` — one-shot over-engineering audit of the whole codebase.
- `/ponytail-debt` — collect every `ponytail:` comment into a tech-debt ledger.
- `/ponytail-gain` — show the quantified code savings.
- `/ponytail-help` — quick-reference card.

## Source Code Repository

- **Live2D Front providers-panel.tsx** copy them exactly when aligned → `~\WebstormProjects\cc-switch`

## Source code and development docs (required reading)

- dsh source (the only implementation standard): `~\WebstormProjects\deepseek-harness`
- Required reading:
  - docs/development.md
  - docs/architecture.md
  - docs/web-styling.md (styling approach)
  - AGENTS.md

**Read the relevant module's source before implementing. Never implement from imagination.**
