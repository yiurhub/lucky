---
description: "Provides ctx.lucky — the host service tree lucky-agent plugins inject — on the dsh host tree, relays dsh's plugin-manager events onto lucky's bus, and holds the tray-row registry."
kind: "package-reference"
---

# @lucky/plugin-host

English | [中文](README.zh.md)

## Summary

`@lucky/plugin-host` is the dsh row that provides lucky's host plugin service, `ctx.lucky` (profile directory, config, events, log, agent, sessions, personas, adapters, tray), on the dsh host tree. It also relays dsh's `plugin-manager/install-state`, `plugin-manager/install-log` and `plugin-manager/changed` events onto lucky's event bus so the console's live install log and `plugins:changed` refresh ride the same socket. `builtinLuckyPlugins()` lists `@lucky/cc-switch`, `@lucky/tts-default` and `@lucky/stt-default` from their manifests for the plugin inventory, and the `./tray.js` subpath holds the tray-row registry host plugins contribute to.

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

The lucky bundle patch mounts it as the `lucky-host` row. Host plugins are dsh rows installed into the active profile; their rows `inject: ['lucky']` and register through `ctx.lucky`. Installed lucky plugins are composed by dsh's own profile loader, and installs/updates/selection go through dsh's `PluginManager`.

### When to choose it

Every lucky composition needs it: without this row `ctx.lucky` is absent, so no host plugin row that injects `lucky` applies. It takes no options and owns no config of its own — it exposes the services other packages already own.

### What `ctx.lucky` exposes

| Member | Source |
|---|---|
| `profileDir` | The active profile directory (`pluginRoot()`) |
| `config()` | The live, hot-reloaded lucky config (`loadConfig()`) |
| `events` | The process-wide `@lucky/events` bus |
| `log` | A scoped logger (`lucky-plugins`) |
| `agent()` | The live `AgentContext` from `@lucky/agent-runtime`, once the engine is up |
| `sessions()` | Session ids from the agent's session console, or `[]` while the runtime is not ready |
| `personas()` / `persona(id)` | Character cards through `@lucky/persona` |
| `adapters.register` / `adapters.registerSource` | Registry adapter and source registration (`@lucky/registry`) |
| `tray.register(item, click?)` | A tray menu row; returns its disposer |

### What the row relays

| dsh event | Lucky bus event |
|---|---|
| `plugin-manager/install-state` | `plugin-manager:install-state` with `{ requestId, state: phase }` |
| `plugin-manager/install-log` | `plugin-manager:install-log` per non-empty line, with `{ requestId, line }` |
| `plugin-manager/changed` | Clears tray rows, then `plugins:changed` with `{}` |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains what the row wires together; the observable contract is covered in [Use this package](#use-this-package).

### Design concept

- **A service facade, not a store.** `makeServices()` builds `LuckyHost` out of functions that delegate to the packages owning each fact (`@lucky/settings`, `@lucky/agent-runtime`, `@lucky/persona`, `@lucky/registry`); the host row keeps no copy.
- **Events are translated, not forwarded raw.** dsh's plugin-manager payloads become lucky's flat bus shapes: install log chunks are split into trimmed lines, blank lines dropped, and chunks without a `requestId` ignored.
- **Tray rows live in a module map.** `src/tray.ts` owns the ordered registry (`order ?? 100`, then registration sequence), the disposer that deletes only its own entry, and the clear that runs on every plugin-manager change.
- **Built-in metadata is read from manifests.** `builtinLuckyPlugins()` resolves each built-in package's `package.json` through `createRequire` and returns `{ id, version?, description? }`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin: `ctx.provide('lucky', …)`, the plugin-manager event relay, `builtinLuckyPlugins()` |
| [`src/tray.ts`](src/tray.ts) | The tray-row registry: register, list, invoke, clear |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/agent-sdk`](../agent-sdk/README.md) — the `LuckyHost` type this service implements and host plugins read.
- [`@lucky/plugin-manager`](../manager/README.md) — the profile reader behind `profileDir` and the plugin inventory.
- [`@lucky/events`](../../util/events/README.md) — the process-wide bus the relayed events ride.
- [`@lucky/agent-runtime`](../../agent/runtime/README.md) — how `agent()` and `sessions()` reach the live engine.
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) — the row that mounts this plugin.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no prompt section, tool definition, or other model-visible text.

#### KV Cache effect

None; the package never alters a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **`ctx.lucky` is provided before the engine is up** — `agent()` resolves once the runtime is ready and fails before that, while `sessions()` answers `[]` until then; callers must handle the not-ready state.
- **The event relay is one-way and lossy by design** — it translates the three plugin-manager events onto the lucky bus only; it carries no payload beyond the flat shapes listed above.
- **Tray rows are level-1 only** — `register` accepts a serializable `TrayMenuItem` and an optional click handler; richer panels belong to window plugins.
- **Tray rows are cleared on every plugin-manager change** — live plugins re-register through their effects, so a disconnected plugin's row disappears until it registers again.
- **Built-in metadata is resolved at call time** — `builtinLuckyPlugins()` reads the manifests of the three built-in packages from this package's require graph; a package that cannot be resolved throws there.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`name` must equal the package name (`@lucky/plugin-host`) or dsh never loads the row. The relay payload shapes are what the console listens to; a renamed bus event or flattened field breaks the live install log silently. Tray registrations belong to a plugin's `ctx.effect`, so the returned disposer runs on unload, and `plugin-manager/changed` clearing the map is what drops rows of plugins that are no longer composed.

</details>
