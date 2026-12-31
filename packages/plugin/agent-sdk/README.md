---
description: "The lucky-agent plugin authoring contract: the host context (LuckyContext and its services), the Cordis plugin shape, and the browser client plugin and registry types."
kind: "package-reference"
---

# @lucky/agent-sdk

English | [中文](README.zh.md)

## Summary

`@lucky/agent-sdk` is the typed contract for a lucky-agent plugin. A host plugin is a dsh Cordis plugin whose package declares `dsh.bundle.patch`; its `ctx` is the host context itself, with dsh's own services (`ctx.tools`, `ctx.skills`, `ctx.agents`, `ctx.sessionConsole`, `ctx.logger`, `ctx.on`) and lucky's product services (`ctx.tray`, `ctx.personas`, `ctx.adapters`, `ctx.luckyConfig`) side by side — no wrapper namespace. Builtin plugins register registry sources and adapters through `ctx.adapters`; TTS/STT provider plugins inject the `tts` / `stt` Cordis services and register on them inside `ctx.effect`. The browser half exports `./client` and re-exports the client plugin module, console page, window and registry types from `@lucky/client-runtime`. The same `lucky-agent` keyword and `lucky.client` manifest govern both. The package is type-only: it ships no runtime code.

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

### Host plugin

`@lucky/plugin-host` provides lucky's product services on the host context; a host plugin injects the services it reads and registers its work inside `ctx.effect` so unloading retracts it:

```ts
import type { LuckyContext, PluginModule } from '@lucky/agent-sdk'

export const name = 'my-plugin'
export const inject: PluginModule['inject'] = ['tray']

export function apply(ctx: LuckyContext) {
  ctx.logger('my-plugin').info('my-plugin loaded')
  ctx.effect(() => ctx.tray.register({ id: 'my-plugin:open', label: 'Open', order: 50 }))
  ctx.effect(() => ctx.on('plugins:changed', () => { /* ... */ }))
}
```

`LuckyContext` extends the Cordis `Context`: `ctx.tray`, `ctx.personas`, `ctx.adapters` and `ctx.luckyConfig` are declared on lucky's own contract type rather than by augmenting dsh's packages, so the provider layer stays engine-neutral.

### When to choose it

Use it when writing either face of a lucky-agent plugin: a host row that needs lucky's product services or dsh's host services, or a browser plugin that registers a console page, window, pet action, surface or tool through the client kernel. Built-in lucky packages that only consume `@lucky/agent-contract` or `@lucky/client-runtime` directly do not need it.

### Browser plugin

Client code imports the browser contract from `@lucky/agent-sdk/client`; registrations must be `ctx.effect`-owned so unloading the plugin retracts them.

```ts
import type { ClientPluginModule } from '@lucky/agent-sdk/client'

export const apply: ClientPluginModule['apply'] = (ctx) => {
  // register through the client plugin host, owned by ctx.effect
}
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section covers what the contract re-exports; the consumer usage is covered in [Use this package](#use-this-package).

### Design concept

- **Types only, runtime elsewhere.** The host types name the service shapes (`TrayService`, `PersonasService`, `AdaptersService`, `LuckyConfigService`) `@lucky/plugin-host` implements; the browser types are re-exported from `@lucky/client-runtime/plugins/host.js` and `registry.js`, which own the runtime.
- **One context type, no module augmentation.** `LuckyContext extends Context` declares lucky's product services on the SDK's own interface; nothing augments `@deepseek-ai/cordis` or any dsh package, keeping lucky the generic provider layer and dsh the default agent implementation behind it.
- **Two package faces.** `./` is the host contract (types at `src/index.ts`, build at `lib/index.js`); `./client` is the browser contract (`src/client.ts` / `lib/client.js`).
- **The manifest is the identity.** A lucky-agent plugin is recognized by the `lucky-agent` keyword or a lucky manifest field; the browser face additionally declares `lucky.client` and exports `./client`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `LuckyContext`, the product service interfaces, `PluginModule` and the `TrayMenuItem` re-export |
| [`src/client.ts`](src/client.ts) | Browser contract: re-exports the client plugin, console page, window, pet and registry types from `@lucky/client-runtime` |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/plugin-host`](../host/README.md) — the dsh row that provides lucky's product services on `ctx`.
- [`@lucky/plugin-manager`](../manager/README.md) — how a lucky-agent package and its faces are recognized in the profile.
- [`@lucky/client-runtime`](../../client/runtime/README.md) — the runtime behind the browser plugin contract.
- [`@lucky/agent-contract`](../../agent/contract/README.md) — the engine-neutral service tree the host context exposes.
- [`@lucky/registry`](../../registry/registry/README.md) — the source and adapter registrations `ctx.adapters` exposes.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no prompt section, tool definition, or other model-visible text.

#### KV Cache effect

None; the package never alters a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No runtime code ships here** — the package exports types only; the host runtime lives in `@lucky/plugin-host` and the browser runtime in `@lucky/client-runtime`.
- **The host contract is a snapshot of the services** — `LuckyContext` names the services `@lucky/plugin-host` provides today; a plugin needing another dsh service reads it from the Cordis context directly (`inject` its name).
- **The browser contract is re-exported, not defined** — the shapes come from `@lucky/client-runtime`; a breaking change there is a breaking change for plugin authors.
- **No manifest schema is validated here** — recognition by `lucky-agent` keyword or lucky fields belongs to `@lucky/plugin-manager`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`LuckyContext` and its four service interfaces are shared by `@lucky/plugin-host` (the implementation) and every lucky-agent host plugin (the consumers); adding a service means declaring it here and providing it from `@lucky/plugin-host` in the same change. Never augment `@deepseek-ai/cordis` from this package — Cordis is a shared dependency, not lucky's contract. `src/client.ts` must stay type-only re-exports so the browser bundle never pulls host code; keep the `exports` map's `.` and `./client` entries aligned with their `src/` and `lib/` targets.

</details>
