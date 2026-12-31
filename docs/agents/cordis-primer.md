# Cordis primer

Lucky is a Cordis host: every capability is a Cordis plugin row on a `Context`, both on the Node host (dsh host tree, lucky-host row) and in the browser kernel (client plugins). This primer covers the parts of `@deepseek-ai/cordis` lucky relies on; the source of truth is the installed `@deepseek-ai/cordis` package.

## Context and plugins

- A plugin is a module with `apply(ctx, config)` (optionally `name`, `inject`, `Config`). `ctx` is the Context of the fiber that loaded it.
- `inject` declares service dependencies; the plugin activates when they are available and disposes when they disappear. `inject: ['tts']` for a TTS provider plugin, `inject: ['adapters']` for a registry source.
- The host context is the Cordis root context of the dsh host tree: dsh services (`ctx.tools`, `ctx.skills`, `ctx.sessionConsole`, `ctx.logger`, `ctx.on`, dsh's `ctx.pluginManager`) and lucky's product services sit side by side on the same `ctx`. Never wrap them in a namespace object like `ctx.lucky.*`.
- Lucky's product services are Cordis `Service` classes provided by `@lucky/plugin-host`: `ctx.tray`, `ctx.personas`, `ctx.adapters`, `ctx.config`. The contract types live in `@lucky/agent-sdk` (`HostContext extends Context`), which plugins import to type `apply(ctx: HostContext)`. Do not `declare module '@deepseek-ai/cordis'` from lucky packages.

## Services

```ts
import { Service } from '@deepseek-ai/cordis'
class Config extends Service {
  constructor(ctx: Context) { super(ctx, 'config') }
  get(): LuckyConfig { /* ... */ }
}
```

- `super(ctx, 'name')` registers the service on `ctx.name`; consumers reach it through `inject: ['name']` or `ctx.get('name')`.
- Registration is an effect of the providing fiber: when the provider fiber disposes, the service and its listeners go away.

## Effects and disposal

- Every contribution registers through `ctx.effect(() => disposer)` or `ctx.on(...)`: event listeners, registry registrations, timers, subprocesses, window mounts. Effect-owned registrations dispose automatically when the fiber unloads.
- `ctx.on(name, listener)` is a Cordis event subscription and returns its disposer; `ctx.emit(name, payload)` fires it. Business bus events (`bus` in `@lucky/client-runtime/events/event-bus.ts`, `@lucky/events` on the backend) are forwarded onto the host ctx by `@lucky/plugin-host` so plugins can use `ctx.on('chat:ai-token', …)` directly.
- `ctx.effect` must be synchronous; async setup runs inside and returns a cleanup function.

## Profile and patch composition

- The dsh host boots via `runProfile` / `loadProfile` with `plugins/lucky-bundle/cordis.patch.yml` as the `--patch` overlay. The overlay is the map of lucky's dsh surface: one commented row per plugin.
- A `dsh.bundle.patch` row in a plugin's manifest composes the tree the same way; row config replaces the whole config object for that row (patch semantics are per-row, not deep-merge).
- Profiles live under `$DSH_HOME/profiles/<form>/` (`web` for the browser web head, `desktop` for the Electron shell); lucky contributes no profile directory on disk, only the bundle patch.

## Browser kernel

- `packages/client/runtime/src/plugins/host.ts` boots a Cordis Context per document, loads built-in plugin packages and installed client bundles on it, and exposes `ctx.windowName`, `ctx.theme`, and a frozen `require` table to bundles.
- Client plugins contribute console pages, pet surfaces/actions/tools, and OS windows inside `ctx.effect` so unload removes them; `plugins:changed` reconciles entries by artifact `rev`.

## Waterfalls and answerers

dsh's interactive seams (`approval/request`, `user-questions/request`) are Cordis waterfalls: a listener answers by returning the outcome or calls `next()` to delegate. Waterfall listeners MUST call `next()` when they do not own the request; returning without it short-circuits the chain. Lucky's answerers (`installAnswerers` in `@lucky/dsh-core`) are installed from the host boot path and prepend ahead of dsh's forwarder.

## Pitfalls

- A listener registered on a fiber is disposed with that fiber before the root emits its own disposal — do not rely on a cordis listener to observe the host's own teardown; use the watchdog/restart seam instead.
- `getDshContext()` / host state live on a `Symbol.for` global because the backend loads `@lucky/dsh-core` twice (tsx source and package-name imports); both instances must read the same state.
- Never import `@deepseek-ai/cordis` internals or patch upstream dsh source; extend through rows, patches, services, and waterfalls.
