# Architecture

Lucky is a Cordis host whose product is a provider layer: an HTTP method-RPC backend and a web application, with dsh as the default agent implementation behind an engine-neutral contract, wrapped by an Electron desktop shell for the Live2D windows. This document is the design reference; package READMEs own their own surfaces.

## Layers

```
apps/web (packages/client/*)   browser windows: pet, console, agents, flyout, ask, approval, bubbles
        |  POST /api/:namespace/:method  +  /ws event socket
apps/cli (lucky)               launcher: bin.ts -> serve | web | desktop | agent command head
packages/api/server            provider layer: method RPC, HTTP routes (media/static/health/webhooks), /ws
        |  delegates to @lucky/agent-contract services (sessions, providers, skillStore, mcp, toolCatalog,
        |  permissions, gateway, themeSync, sessionConsole, ...)
packages/agent/runtime         selects the engine adapter from config.agent.runtime (default: dsh)
packages/dsh/core              default engine adapter: boots dsh host, derives frames from dsh events,
                               exposes runtime provider + session-log facade
packages/plugin/host + agent-sdk   lucky product services directly on the Cordis host ctx
packages/*                     engine-neutral capabilities (settings, persona, memory, skill, tts, stt, ...)
```

Rules that keep the layers clean:

- **Clients speak only the method-RPC surface.** Business JSON rides `POST /api/<namespace>/<method>` using dsh's Typert wire envelope; HTTP routes survive only for static/media bytes, webhooks, health, the web document, and `/ws`. There is no OpenAPI document and no REST resource router.
- **No lucky module imports an engine directly.** `packages/agent/contract` declares the service tree and the host Remote contract (`REMOTE_NAMESPACES`, `createRemoteInfo`, `bindRemoteService`); `@lucky/dsh-core/runtime-provider.js` is the default implementation; switching engines means installing another adapter package and setting `agent.runtime`.
- **dsh-first.** dsh is the implementation standard: lucky adapts to dsh's seams (ctx.tools/skills/pluginManager/settings, approval/user-questions waterfalls, `--patch` overlay) and never invents parallel mechanisms.

## Boot sequence

`initCoreServices()` (`packages/boot/bootstrap/src/index.ts`) is the single init entry called by both `apps/cli/src/bin.ts` and `serve()` in `packages/api/server/src/server.ts`. It installs the process log sink and delegates to `setup()`, which awaits the one-time bring-up (`initOnce`) and fires asynchronous hot-load phases (`knowledge`, `agent`). Phases run fire-and-forget; the HTTP listener binds before they settle; readiness means no phase is pending.

The `agent` phase is load-bearing: `startAgentRuntime({ bootHook: bootAgentRuntime })` (`@lucky/agent-runtime`) boots the configured engine — dsh by default — and the hook materializes the `main` session, bridges the provider store, provides `agentBridge`, and subscribes the engine's MCP status stream. An `agent`-phase failure exits the process (no degraded mode); every other phase fails soft.

`loadConfig()` ensures only `~/.lucky/` root; each service creates its own subdirectory. Health facts (`GET /health`) report the same `{agent, host}` state carried by the event socket's `gateway.ready` frame.

### Run modes

`apps/cli/src/bin.ts` dispatches on argv:

- **serve** (default, or explicit `serve`) — backend on `config.api.port` (14521) plus the embedded dsh web host.
- **web** — the same backend bound to both the configured port and the web application's port (`WEB_PORT`, 5173), document mounted at `/`, optional browser hand-off (`--no-open` suppresses). This is the browser web head; the desktop shell spawns `serve` instead (its windows load the same built tree over `lucky-app://` and reach the API on the configured port).
- **desktop** — workspace Electron launcher (`apps/desktop/scripts/dev.ts`).
- **agent command head** (any other args) — hands argv to the configured agent adapter's own CLI head (`runAgentCliHead` in `@lucky/agent-runtime`; dsh's delegates to dsh's CLI launcher with lucky's profile).

## Agent pipeline

Turns run on the engine's native driver (`@lucky/dsh-core` drives dsh through followup/steer; lucky has no loop of its own). `packages/core/agent` is the compatibility surface around it: `state.ts` (`DEFAULT_SESSION`), `registry.ts` (live agent registry), `wire.ts` (`IResponseMessage` frame contract plus payload types), `query/types.ts` (park-verdict vocabulary).

- **Frames are derived, not emitted.** `installFirehose` (`packages/dsh/core/src/loop.ts`) taps dsh session events (`turn/start`, `tool/call`, `tool/result`, `assistant/message`, `turn/end`) for settled frames and `agent/assistant-stream` for live content/thinking deltas, pushing `content`, `thinking`, `tool_call`, `thought`, `tips`, `start`, `finish` frames into per-session hubs. `chat.send` streams them to the client over `/ws` as `chat:frame` / `chat:done` / `chat:error` bus events keyed by `requestId`.
- **Model selection** — a session's own bound `"provider/modelId"` when present, otherwise dsh's global default (`ctx.agentDefaultModel` via `getGlobalDefaultModel()`), both resolved through the provider store. Model/effort state is dsh's `model/selection` and `modelSelection` projection; lucky keeps no copy.
- **Commands** — a line the dsh command registry resolves executes off-model and never opens a turn.
- **Interrupt/resume** — an interactive park suspends the turn and emits a park frame; the client's verdict (a `chat.send` call carrying a `resume` payload) resolves it through `resolvePark`. `installAnswerers` registers lucky's answerers on dsh's `approval/request` and `user-questions/request` waterfalls (chat-driven sessions land on the Live2D windows; everything else keeps dsh's inline card).
- **Unattended turns** (gateway, skill-learner, subagents) set `approvalPolicy: 'never'` so they never park.
- **Usage** — `packages/usage/usage/src/store.ts` writes one row per model call on the `assistant/message` tap to `~/.lucky/usage.db`; `input_tokens` is stored total (input + cache read + cache write); usage survives session reset/delete.
- **Tools** — `@lucky/tools` is the single tool contract (`defineTool`, `ToolMeta`: `displayKeys`, `customLabel`, `mutates`, `readOnly`). The catalog a turn binds is dsh's `ctx.tools`: native rows plus plugin rows (`live2d_*`, `play_motion`, `memory`, `edit_persona`, `mcp__<server>__<tool>`). Live2D stage tools are declared in `@lucky/live2d` because their bodies run in the pet window (`client-tool:<name>` / `client-tool-end:<name>` bus events dispatched in `packages/client/ui-window-pet/src/pet.tsx`); the host-side body returns a stub.

## Services on ctx and the plugin model

`@lucky/plugin-host` is the `lucky-host` dsh row that provides lucky's product services directly on the host Cordis context (`ctx.tray`, `ctx.personas`, `ctx.adapters`, `ctx.config`) and forwards lucky's bus events onto `ctx` as Cordis events. A host plugin's `ctx` is the Cordis host context itself, so dsh services (`ctx.tools`, `ctx.skills`, `ctx.sessionConsole`, `ctx.logger`, `ctx.on`, dsh's `pluginManager`) and lucky's sit side by side with no wrapper namespace. `@lucky/agent-sdk` declares `HostContext extends Context` and the service interfaces (`TrayService`, `PersonasService`, `AdaptersService`, `ConfigService`); do not augment `@deepseek-ai/cordis` from lucky.

**Lucky plugins are not dsh plugins.** A lucky plugin is a package in the active dsh profile (`$DSH_HOME/profiles/web` for the web head, `$DSH_HOME/profiles/desktop` under the desktop shell). It may carry two faces: a browser half (`lucky.client` manifest face with `exports["./client"]`) and a host half (a `dsh.bundle.patch` bundle patch whose rows compose the dsh tree), plus an optional Node entry. Recognition is by manifest face, not a tag; the `lucky-agent` keyword is only the npm search channel. Installation, removal, updates, build-script approval, and bundle selection belong to dsh's `PluginManager` (`ctx.pluginManager`); `@lucky/plugin-manager` reads the lucky faces through dsh's manifest helpers and searches npm.

The browser kernel (`packages/client/runtime/src/plugins/host.ts`) loads each client bundle into the console, pet window, and plugin-declared windows on a Cordis Context with a frozen `require` table and effect-owned registrations (console pages, pet actions/surfaces/tools, OS windows). The backend serves the browser-row manifest at `GET /client-plugins/manifest.json`; a graph change (`plugins:changed`) reconciles installed client entries by artifact `rev`, and the backend's client-artifact watch announces `plugins:rebuilt` `{ id, rev }` so a rebuilt plugin entry swaps alone and a rebuilt `@lucky/web` document reloads the page.

### Console seams (engine-neutral)

Each seam is a contract service whose default dsh implementation is a `plugins/lucky-*` row:

| Seam | Provider row | Lucky side |
|---|---|---|
| `ctx.skillStore` (`AgentSkillStoreService`) | `plugins/lucky-skill` over dsh skill roots | `packages/skill/skill` keeps hub/registry/quarantine + first-boot seed; `skillStore.*` RPC reads the seam |
| `ctx.toolCatalog` (`AgentToolCatalogService`) | `plugins/lucky-tools` (injects lucky's declarations into `ctx.tools`, publishes catalog + toggle) | `packages/core/tools`, `packages/live2d/live2d/src/tools.ts` |
| `ctx.providers` (`AgentProvidersService`) | `plugins/lucky-providers` maps dsh `llm-pi-ai` settings, credential store, llm registry | `packages/providers/providers` presets/catalog/probe/usage; preset/icon data served by built-in `@lucky/cc-switch` plugin |
| `ctx.permissions` (`AgentPermissionsService`) | `plugins/lucky-permissions` wraps dsh `permissionPresets` + durable-log fallback | lucky rule gate + rules store; presets edited through `ctx.configEditor.edit` |
| `ctx.gateway` (`AgentGatewayService`) | `plugins/lucky-gateway` supplies dsh ports (turns, activity, credentials, park relay) | `packages/gateway/gateway` engine (adapters, dispatch, delivery, parks) |
| `ctx.sessionConsole` (`AgentSessionConsoleService`) | `plugins/lucky-sessions` publishes dsh session-log facade (`@lucky/dsh-core/src/session-*`) | `@lucky/session` shapes/schema/token counter/cwd/active pointer; `sessions.*` / `agents.*` RPC |
| `ctx.themeSync` (`AgentThemeService`) | `plugins/lucky-theme` maps dsh's `ui-theme` setting | `theme:changed` window bus stays lucky's |
| `ctx.mcp` (`AgentMcpService`) | `plugins/lucky-mcp` over `@deepseek-ai/dsh-mcp-manager` | `packages/mcp/mcp` console orchestration + `mcp.status-changed` relay |

MCP belongs to the connected agent: the dsh manager owns connections, persists entries in its profile settings, and registers `mcp__<server>__<tool>` on `ctx.tools`. Lucky keeps no MCP server store, no token file, and no MCP server.

## Data and on-disk layout

```
~/.lucky/
  config.json  .env                    settings singleton + secrets
  characters/<id>/persona.json
  knowledge/<charId>/{catalog.json,*.md,*.jsonl,facts.json}
  memory/{USER.md,<sid>/MEMORY.md}
  skills/<name>/SKILL.md  agents/<name>.json
  live2d/  voice-models/               desktop-owned: model tree + STT models
  live2d-config.json                   desktop host only: apiBaseUrl, alwaysOnTop
  registries.json  gateway.json  file-history/<sid>/__blobs__/
  usage.db  logs/
```

- `packages/settings/settings/src/index.ts` — singleton `config`; an unparseable or invalid file is backed up and the process serves last-known-good; `watchFile` fires `onConfigChange`.
- `packages/persona/persona/src/index.ts` — seeds `~/.lucky/characters/lucky/persona.json` only when missing; `setSessionPersona(sid, pid)` writes `config.json`'s `personas` map (the only binding store). The dsh-side card rides `plugins/lucky-persona`'s systemPrompt section.
- `packages/memory/memory/src/knowledge.ts` — flat-file KB at `~/.lucky/knowledge/<charId>/`; only `facts.json` enters the system prompt. Curated notes live in `~/.lucky/memory/USER.md` + `<sid>/MEMORY.md` (`notes.ts`), injected as a prompt section with a model-callable `memory` tool.
- `packages/skill/skill/src/index.ts` — hub/store layer over `~/.lucky/skills/<name>/SKILL.md` and the tree's `.agents/skills`; dirty skill/agent state lives under `$DSH_HOME` (dsh profiles and storage domains), not under `~/.lucky/`.
- Session logs are dsh's durable log under `$DSH_HOME`; `sessionId` is the dsh session id — the key every consumer addresses and the key of `config.json`'s `personas` map. Default session: `"main"`.

## HTTP server and event socket

`packages/api/server/src/server.ts` binds plain `node:http` on `config.api.port` (plus `WEB_PORT` on the web head) and runs one pipeline: CORS + `OPTIONS`, web-head browser auth (token URL → signed cookie; only the web port is gated, static/media assets pass anonymously), `withSlot` admission (process-wide cap 64, 503 on overflow; `lockAdmission()` refuses requests during the desktop update handoff), slow-request logging, then the route table (`apiRoutes`: favicon, media, webhooks, static, RPC; `webRoutes` last on the authenticated web port).

- `rpc/index.ts` — `POST /api/:namespace/:method`, namespace checked against `REMOTE_NAMESPACES`; request `{ rpcId, payload: { args: { input } } }`, response `{ type: 'server-response', rpcId, result: { ok: true, value } }` or an `ok: false` `gateway/internal` error frame; unknown endpoint 404. Handlers live in `handlers.ts`, `core.ts`, `session.ts`, `chat.ts`, `org.ts`, `media.ts`, `usage.ts` and delegate to contract services and lucky packages only.
- `ws-events.ts` — `/ws` bridge: readiness facts on accept (`gateway.ready`, re-sent on boot-state change), then every bus event in the gateway envelope with dotted types, filtered by the connecting client's `sessionId` (`session:active-changed` is global).
- `chat.send` runs a streaming turn as a background loop publishing `chat:frame` / `chat:done` / `chat:error` bus events keyed by `requestId`; `chat.attach` taps a session's frames; `chat.cancel` aborts.

## Web application and desktop shell

**The web application is the product; the desktop is a shell around it.** `apps/web` (`@lucky/web`) is one vite build over `packages/client/*`: a shared `index.html` boots a Cordis Context per document and resolves the window from the plugin registry — built-in window plugins (`ui-window-pet`, `ui-window-console`, `ui-window-agents`, `ui-window-flyout`, `ui-window-ask`, `ui-window-approval`, `ui-window-bubbles`, `ui-window-tray`), built-in console page plugins (`packages/client/ui-settings-*`), and installed plugin windows. An unknown `?window=` is an installed plugin's window; `ask.html` / `approval.html` are dedicated lightweight MPA entries. Vite emits per-window chunks for heavy vendors (pixi, CodeMirror, charts, shiki).

`apps/desktop` (`lucky-live2d`) holds no UI and opens no port: it spawns the web head (`apps/cli/lib/bin.js` when built; `LUCKY_SERVER_SRC=1` forces `src/bin.ts` + tsx), serves the same `apps/web/dist` tree over its own `lucky-app://` scheme (`web-document.ts` owns the URL and `ownsDocument` scope), and owns the OS-level capabilities: window control, native dialogs, the offline recognizer, the bubble overlay window, the agents view, and packaging. Startup is window-first: the pet window is created before the backend spawn, the backend/plugin-window/session work runs after the first paint, and hidden console/agents warmups wait for the pet's first model frame.

### Browser package shape

`packages/client/*` are browser sources, not builds: each declares an `exports` map pointing at `src/` and a named surface (neither TS nor vite substitutes an extension after an `exports` match, so no wildcard pattern). `pnpm build:plugins` skips them — the exception is `@lucky/contracts`, which declares `lib/` (preload CJS pass + shell bundler) and must be rebuilt after edits. The shared packages: `@lucky/contracts` (shapes main/preload/windows agree on), `@lucky/client-runtime` (API clients, stores, event bus, TTS/voice, plugin kernel), `@lucky/ui-theme` (token stylesheet + mode runtime + `lucky.client` plugin), `@lucky/ui-primitives` (the kit), `@lucky/ui-components` (composed widgets, provider icon/picker, bubble overlay), `@lucky/chat` (conversation surface, bubble stack/bubble renderer, sse-client), `@lucky/live2d-stage` (model runtime), `@lucky/ui-settings` / `@lucky/ui-window` (shared console/window registries, appearance, styles), and the `ui-settings-*` / `ui-window-*` client plugins.

dsh's client packages ship browser module-loader bundles plus their sources; lucky's build takes the `/src/client/index.ts` export and type-checks it through the published `/client` declarations. Vite aliases resolve those specifiers to the installed dsh sources; tests alias the same source entry (`vitest.config.ts`).

### Theme tokens

`@lucky/ui-theme/src/dsh-tokens.ts` holds `LUCKY_TOKEN_MAP`: one `--lucky-*` name per row mapped to its `--dsw-*` source. The build emits `body { --lucky-X: var(--dsw-X) }`, so default values are dsh's and an extension can restyle by overriding `--lucky-*`. `tokens.ts` implements dsh's `ThemeRuntime.overrideTokens` shape (`ctx.theme.overrideTokens(source, { '--lucky-…': { light, dark } })`, stackable layers, disposer removes). Client CSS uses `--lucky-*`; embedded dsh components keep reading `--dsw-*` (installed on `body`, not `:root`). `dshTokenSheets()` returns raw dsh sheets for the embedded agents page; `luckyTokenSheets()` = raw sheets + alias block, prepended to the web build. `@lucky/ui-theme` also installs the hidden icon symbol sprite that dsh icons reference.

### Live2D bubble and TTS pipeline

The pet window owns chat state (`packages/client/runtime/src/stores/chat-store.ts`) and the TTS queue (`tts/queue.ts`); the overlay window is display-only and owns no chat state.

1. **Stream** — `sse-client.ts` consumes `chat.frame` envelopes: `content` deltas push into the store's `streaming` buffer; `thinking` deltas into the live thinking phase; `tool_call` frames open/close tool rows; `tool_call` first sighting closes the current prose writer.
2. **Projection** — `deriveBubbleStack` (`packages/client/chat/src/bubble-stack.ts`) builds the visible stack: active AI rows after the last user message, peer streams, the live Think row, notices. Spoken prose bubbles carry a `speech` field (`revealTo`, `current`) computed from the turn's raw TTS offset minus the bubble's `speechMeta` base. A prose bubble that is still speaking holds the stage: later prose bubbles queue and appear when its TTS finishes. Think and tool rows are capped (`CHAT_LIMITS.maxToolBubbles`, `maxVisible`); prose bubbles are never evicted by a count, and the sounding prose bubble holds the primary (newest) slot.
3. **Transport** — the pet's `BubbleSync` pushes the stack over a same-origin `BroadcastChannel` at most once per animation frame (only when the payload changed) and calls `window.lucky.bubble.show()` when a new bubble starts; main reveals/hides the transparent fullscreen overlay window (`bubble:show` / `bubble:empty`).
4. **Overlay** — `overlayReducer` (`packages/client/ui-components/src/bubble-overlay.tsx`) applies pushes, retire countdowns (older bubbles fade after 3s), and exit animations. Only an actual `drop` after an exit marks an id `dead`; a bubble absent from one push (hidden by the queue, or the empty placeholder superseded by the Think row) is merely absent and returns on a later push.
5. **Rendering** — `bubble.tsx` renders markdown with dsh's `MarkdownText` (chrome copy from `useMarkdownLabels`) and feeds it the TTS prefix as markdown source; the sounding sentence's text nodes are then wrapped with the `.ttsLiveText` sweep span in the rendered DOM (`tts-sweep.ts`).
6. **Voice** — `ttsQueue` splits streamed text on sentence boundaries, synthesizes via the configured provider (`api/tts`), schedules decoded buffers on one `AudioContext` timeline, publishes speech state (`onSpeaking` → pet `setSpeech`), drives lip sync (`setLipSync` → analyser RMS → `ctrl.setMouthOpen`), and resolves `whenIdle()` when the turn's audio drains.

Language-model-facing text always arrives from the user's own session stream; still, MarkdownText renders raw HTML as literal text rather than markup, and `bubble.show` routes display-only notices through `chat:ai-notice` so a one-shot system notice never touches an in-flight turn's buffer or TTS hold.

## Desktop update design

Updates follow dsh's single-release design: one release carries the Electron shell and the matching dsh agent package set, and the agent version travels with the release (`bundledDshVersion` read from the bundled dsh base manifest; feed header `x-client-bundled-dsh-version`). `apps/desktop/src/update.ts` wires:

- `update-coordinator.ts` — dsh's `DesktopUpdateCoordinator` (check / download / install lifecycle, progress broadcast, `beforeUpdateRestart` handoff: lock admission, stop the backend, hand quit to the installer).
- `update-schedule.ts` — dsh's `DesktopUpdateSchedule` (periodic checks, channel/policy gates).
- `update-settings.ts`, `update-channel.ts` — persisted update settings and channel selection.
- `updates/electron-updater/` — `provider.ts` (generic feed provider for the default server feed attaching source-identification headers), `github-providers.ts` (multiple GitHub update sources: one GitHubProvider per packaged repository, newest applicable release wins; stable = latest release, nightly = prerelease `nightly` tag), `channel.ts`, `http-executor.ts` (system-CA + proxy aware fetch), `discard.ts`.

Update source selection: `LUCKY_DESKTOP_UPDATE_SOURCE=github` packages GitHub Releases update sources; `LUCKY_DESKTOP_UPDATE_GITHUB_REPOS` lists them (`owner/repo`, first is the publish target) and `LUCKY_DESKTOP_UPDATE_GITHUB_REPO` names the single default `yiurhub/lucky` when the list is unset; the package manifest carries the list as `luckyDesktopUpdateGithubRepos`. Channel/build-version/tag rules live in `apps/desktop/README.md`. The renderer state contract is `packages/client/contracts/src/update.ts` (`DesktopUpdateState`); the settings card is `packages/client/ui-settings-general/src/general/update-card.tsx` (RPC `updates.*` / `tray` bridge in desktop main). Never add a second agent-update overlay layer: the agent is updated by installing the lucky release.
