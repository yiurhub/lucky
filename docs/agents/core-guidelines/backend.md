# Backend guidelines

Covers `apps/cli`, `apps/desktop` main, `packages/api/server`, `packages/boot/bootstrap`, `packages/agent/*`, `packages/dsh/core`, `packages/plugin/*`, and capability packages (`settings`, `persona`, `memory`, `skill`, `mcp`, `providers`, `tts`, `stt`, `gateway`, `usage`, `live2d`, `registry`).

## RPC and HTTP

- Business JSON rides `POST /api/:namespace/:method`; add a method by declaring it in `REMOTE_NAMESPACES` (`@lucky/agent-contract/remote-core.ts`) and implementing it in `packages/api/server/src/rpc/*`. The handler validates input with a Zod schema from `schemas.ts` (`z.object(POST input)`), delegates to a contract service or lucky package, and returns a plain JSON value. Handler failures fold into the `gateway/internal` error frame; unknown endpoints answer 404.
- HTTP routes are reserved for static/media bytes, webhooks, health, the web document, and `/ws`. Use `sendJson`/`sendBytes`/`sendText`/`sendWebResponse` from `http.ts`; add routes as `HttpRoute[]` tables.
- `withSlot` is an admission cap, not a timeout; never block the HTTP listener on background work. Bind the port before background phases settle.

## Contract services and plugins

- A console seam is an engine-neutral contract service (`Agent*Service` in `@lucky/agent-contract`) implemented by a `plugins/lucky-*` dsh row; lucky packages read only the seam. When the engine omits a seam, the surface hides; never assume a specific engine.
- Host plugins receive the Cordis host `Context` directly; provide lucky services with `Service` subclasses (`super(ctx, 'name')`), register listeners inside `ctx.effect`. Forward lucky bus events to Cordis events through `bus.onAny` → `ctx.emit`, guarding listener errors.
- dsh host boot lives in `packages/dsh/core/src/host.ts`: boot with `runProfile`/`loadProfile` + the `lucky-bundle/cordis.patch.yml` overlay; the watchdog re-boots on 3 TCP misses and stands down after 3 restarts. Restart entries: `restartDshHost()`, the `dsh.restart` RPC, and the `dshSupervisor` service.
- Firehose frame derivation (`installFirehose` in `loop.ts`) is the single source of wire frames; derive from dsh session events and `agent/assistant-stream` — do not invent side channels.
- The dsh host state lives on a `Symbol.for` global (`getDshContext()` / `isDshHostReady()`); generation identifies one tree's lifetime.

## Settings, files, data

- `loadConfig()` ensures `~/.lucky/` root only; each service creates its own subdirectory. User data lives in lucky's files under `~/.lucky/` (`config.json`, personas, knowledge, memory notes, skills); dsh session logs and storage domains live under `$DSH_HOME`.
- Config is Zod-validated in `schemas.ts`; `packages/settings/settings` hot-reloads on mtime+env snapshot and serves last-known-good on invalid files. Persist through the settings service / contract service that owns the data; do not add a second store for the same fact.
- Persona binding is `config.json`'s `personas` map only (`setSessionPersona`); the dsh card is a systemPrompt section. Knowledge facts (`facts.json`) and memory notes (markdown files) are lucky's files; dsh plugins read them via `lucky/dist` readers.
- Usage rows go to `~/.lucky/usage.db`, keyed by message id, written on the `assistant/message` tap; `input_tokens` is total (input + cache read + cache write).

## Desktop main

- The shell owns OS-level state: window creation/visibility, tray, native dialogs, STT capture, the bubble overlay window, auto-update. Renderer windows render; navigation and host-state watch live in main (`desktop-shell-owns-window-state`).
- Desktop spawns the web head once and serves `apps/web/dist` over `lucky-app://`; no second backend or dev server.
- Updates follow dsh's single release: `update.ts` wires `DesktopUpdateCoordinator` + `DesktopUpdateSchedule` + providers; feed header `x-client-bundled-dsh-version`; one release carries the matching dsh agent. Never add an agent overlay layer.
- `bubble:show` / `bubble:empty` / `bubble:push-anchor` are the overlay visibility IPC; bubble content travels over the same-origin BroadcastChannel.

## Errors and teardown

- Validate at boundaries (config, file, wire, model/tool JSON); inside typed code trust the types.
- Fail loud at boot for required services (`agent` phase failure exits the process). Background phases fail soft and report in health facts.
- Clean up everything you create in a disposer/effect; asynchronous work checks cancellation; no unhandled rejections.
- Log through the process log sink / scoped `ctx.logger`; never log secrets.
