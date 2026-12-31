---
description: "dsh adapter for lucky's engine-neutral theme mirror: publishes dsh's ui-theme preference as AgentThemeService (ctx.themeSync)."
kind: "package-reference"
---

# @lucky/dsh-theme

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-theme` is the dsh implementation of `AgentThemeService`. dsh's `ui-theme` setting is the durable theme preference; this plugin publishes it as `ctx.themeSync` and relays changes onto lucky's `theme:changed` bus event. The console's theme route only talks to that seam, and another engine adapter maps the same preference onto whatever theme setting it owns.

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

The bundle patch mounts it as the `lucky-theme` row; nothing else is required. It waits for dsh's settings service (`inject: ['settings']`) and provides `ctx.themeSync`.

| Method | dsh operation |
|---|---|
| `read()` | the `ui-theme` settings row's `preference`, or null |
| `write(mode)` | `ctx.settings.update('ui-theme', { preference })` |
| `watch(listener)` | a `settings/document-updated` subscription filtered to `ui-theme`; returns the disposer |

### When to choose it

Use it whenever dsh is the connected agent — the default. A different agent adapter implements the same interface and the console theme sync follows it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

- **The engine owns the preference.** dsh's `ui-theme` setting is the only store; this plugin reads/writes it and relays dsh-side changes onto lucky's bus through `watch`. The last known mode is cached in memory so reads never rebuild the full settings projection.
- **No theme engine here.** dsh's client theme runtime and the token sheets stay dsh's; the plugin touches one settings row. Writes are coalesced behind a short timer and resolve immediately, so the slow settings reconcile runs in the background instead of on the click; the row value is read lazily and cached, and watch reads are deferred out of the describe pass that emits the event.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) — the `AgentThemeService` contract this implements.
- [`@lucky/events`](../../packages/util/events/src/index.ts) — the window bus the theme change is relayed on.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package contributes no prompt section, tool definition, or other model-visible text.

#### KV Cache effect

None; the mirror never alters a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The dsh settings row must exist.** Without the web profile's `ui-theme` row the plugin stays unloaded (`inject` waits) and `ctx.themeSync` is absent.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The seam mirrors one dsh settings row: writes update the cached value immediately and persist behind a 150 ms coalesced timer, and a change made in dsh's own settings UI cancels any queued write and wins.

</details>
