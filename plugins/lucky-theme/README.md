---
description: "dsh adapter for lucky's engine-neutral theme mirror: publishes dsh's ui-theme preference as AgentThemeService (ctx.themeSync)."
kind: "package-reference"
---

# @lucky/dsh-theme

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-theme` is the dsh implementation of `AgentThemeService`. Lucky owns the durable theme preference (`~/.lucky/theme.json`), every window's mode and the `theme:changed` bus event; dsh's agents window has its own `ui-theme` setting. This plugin publishes that setting as `ctx.themeSync`, so the console's theme route reads and writes one engine-neutral shape, and another engine adapter mirrors the same preference into whatever theme setting it owns.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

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

- **Lucky owns the preference.** The durable file and the bus live in lucky; this plugin only mirrors the value into dsh's setting and relays dsh-side changes back through `watch`.
- **No theme engine here.** dsh's client theme runtime and the token sheets stay dsh's; the plugin touches one settings row.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) — the `AgentThemeService` contract this implements.
- [`@lucky/settings`](../../packages/settings/settings/src/theme.ts) — the durable preference and its modes.

-----

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The dsh settings row must exist.** Without the web profile's `ui-theme` row the plugin stays unloaded (`inject` waits) and `ctx.themeSync` is absent.
