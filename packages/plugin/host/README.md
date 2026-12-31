---
description: "Provides lucky's host services — ctx.tray, ctx.personas, ctx.adapters and ctx.luckyConfig — directly on the dsh host context, forwards lucky's bus events onto the Cordis context, and relays dsh's plugin-manager events onto lucky's bus."
kind: "package-reference"
---

# @lucky/plugin-host

English | [中文](README.zh.md)

## Summary

`@lucky/plugin-host` is the dsh row that provides lucky's product services directly on the host context: `ctx.tray` (the tray-row registry), `ctx.personas` (character cards), `ctx.adapters` (registry sources and adapters) and `ctx.luckyConfig` (the hot-reloaded lucky config). It forwards lucky's process bus events onto the Cordis context so host plugins subscribe with `ctx.on(...)` the dsh way, and relays dsh's `plugin-manager/install-state`, `plugin-manager/install-log` and `plugin-manager/changed` events onto lucky's event bus so the console's live install log and `plugins:changed` refresh ride the same socket. `builtinLuckyPlugins()` lists `@lucky/cc-switch`, `@lucky/tts-default` and `@lucky/stt-default` from their manifests for the plugin inventory, and the `./tray.js` subpath holds the tray-row registry host plugins contribute to.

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

The lucky bundle patch mounts it as the `lucky-host` row. Host plugins are ordinary dsh Cordis plugins installed into the active profile; their rows `inject` the service names they read (e.g. `['tray']`, `['adapters']`) and use `ctx.tray`, `ctx.personas`, `ctx.adapters`, `ctx.luckyConfig` alongside dsh's own context services (`ctx.tools`, `ctx.skills`, `ctx.sessionConsole`, `ctx.logger`, `ctx.on`). Installed lucky plugins are composed by dsh's own profile loader, and installs/updates/selection go through dsh's `PluginManager`.

### When to choose it

Every lucky composition needs it: without this row `ctx.tray`, `ctx.personas`, `ctx.adapters` and `ctx.luckyConfig` are absent, so any host plugin row injecting one of them never applies. It takes no options and owns no config of its own — it exposes the services other packages already own.

### What the row provides

| Context service | Source |
|---|---|
| `ctx.tray.register(item, click?)` | The tray-row registry; returns the disposer |
| `ctx.personas.list()` / `.get(id)` | Character cards through `@lucky/persona` |
| `ctx.adapters.register(reg)` / `.registerSource(source)` | Registry adapter and source registration (`@lucky/registry`) |
| `ctx.luckyConfig.get()` | The live, hot-reloaded lucky config (`loadConfig()`) |

The profile directory, logging, events and agent services are not wrapped: host plugins use dsh's own `ctx.profileContext.dir`, `ctx.logger`, `ctx.on(...)`, and the agent service tree already on `ctx` (`ctx.tools`, `ctx.skills`, `ctx.agents`, `ctx.sessionConsole`, …).

### What the row relays

| dsh event | Lucky bus event / Cordis event |
|---|---|
| `plugin-manager/install-state` | lucky bus `plugin-manager:install-state` with `{ requestId, state: phase }` |
| `plugin-manager/install-log` | lucky bus `plugin-manager:install-log` per non-empty line, with `{ requestId, line }` |
| `plugin-manager/changed` | Clears tray rows, then lucky bus `plugins:changed` with `{}` |
| lucky bus events (`onAny`) | Forwarded onto the Cordis context so `ctx.on('plugins:changed', …)`, `ctx.on('session:active-changed', …)` etc. work |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains what the row wires together; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

- **Separate Cordis services, not a facade object.** `Tray`, `Personas`, `Adapters` and `LuckyConfigStore` each extend Cordis `Service` and register under their own names (`tray`, `personas`, `adapters`, `luckyConfig`); each delegates to the package owning the fact (`@lucky/settings`, `@lucky/persona`, `@lucky/registry`) and keeps no copy.
- **Events are translated, not forwarded raw.** dsh's plugin-manager payloads become lucky's flat bus shapes: install log chunks are split into trimmed lines, blank lines dropped, and chunks without a `requestId` ignored. In the other direction lucky's `bus.onAny` events are re-emitted on the Cordis context so host plugins subscribe the dsh way.
- **Tray rows live in a module map.** `src/tray.ts` owns the ordered registry (`order ?? 100`, then registration sequence), the disposer that deletes only its own entry, and the clear that runs on every plugin-manager change.
- **Built-in metadata is read from manifests.** `builtinLuckyPlugins()` resolves each built-in package's `package.json` through `createRequire` and returns `{ id, version?, description? }`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin: the four `Service` classes, the bus/Cordis event bridge, the plugin-manager event relay, `builtinLuckyPlugins()` |
| [`src/tray.ts`](src/tray.ts) | The tray-row registry: register, list, invoke, clear |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/agent-sdk`](../agent-sdk/README.md) — the `LuckyContext` and service interfaces this row implements and host plugins read.
- [`@lucky/plugin-manager`](../manager/README.md) — the profile reader and plugin inventory behind the console's plugin page.
- [`@lucky/events`](../../util/events/README.md) — the process-wide bus the forwarded events ride.
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) — the row that mounts this plugin.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no prompt section, tool definition, or other model-visible text.

#### KV Cache effect

None; the package never alters a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The event bridge is one-way and lossy by design** — lucky's bus events cross onto the Cordis context unchanged; dsh's plugin-manager events are translated to the three flat lucky bus shapes listed above and carry no other payload.
- **Tray rows are level-1 only** — `register` accepts a serializable `TrayMenuItem` and an optional click handler; richer panels belong to window plugins.
- **Tray rows are cleared on every plugin-manager change** — live plugins re-register through their effects, so a disconnected plugin's row disappears until it registers again.
- **Built-in metadata is resolved at call time** — `builtinLuckyPlugins()` reads the manifests of the three built-in packages from this package's require graph; a package that cannot be resolved throws there.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`name` must equal the package name (`@lucky/plugin-host`) or dsh never loads the row. The relay payload shapes are what the console listens to; a renamed bus event or flattened field breaks the live install log silently. Tray registrations belong to a plugin's `ctx.effect`, so the returned disposer runs on unload, and `plugin-manager/changed` clearing the map is what drops rows of plugins that are no longer composed. Service names are declared on `LuckyContext` in `@lucky/agent-sdk` — change both in the same commit and never augment `@deepseek-ai/cordis`.

</details>
