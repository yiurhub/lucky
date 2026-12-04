---
description: "dsh adapter for lucky's engine-neutral session console seam: publishes the dsh session-log facade as AgentSessionConsoleService (ctx.sessionConsole) for the sessions page."
kind: "package-reference"
---

# @lucky/dsh-sessions

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-sessions` is the dsh implementation of `AgentSessionConsoleService`. dsh owns the durable session log — headers, `session/title` events, the model-selection projection and the token meter all live in its session store — and `@lucky/session` already folds that log into lucky's read models. This plugin publishes that facade as `ctx.sessionConsole`, so the sessions page's routes talk to one engine-neutral shape instead of dsh internals, and another agent adapter can implement the same seam over its own store.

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

The bundle patch mounts it as the `lucky-sessions` row; nothing else is required. It waits for the dsh session services (`inject: ['sessions', 'sessionController', 'sessionPersistence', 'sessionProjections']`) and provides `ctx.sessionConsole`.

| Method | dsh operation |
|---|---|
| `list({ light })` | `listSessions()` / `listSessionsLight()` — the full fold or the headers-only list |
| `get(id)` / `create(request)` / `remove(id, caller)` / `reset(id)` / `isDeleted(id)` | the session lifecycle over the dsh log |
| `setModel(id, modelId)` / `setEffort(id, effort)` | dsh's own model selection and effort vocabulary |
| `views(id)` / `stats(id, views?)` / `reasoning(modelId?)` / `firstPrompt(id)` | dsh's projections (blank bit, context pressure, token meter) folded into lucky's read models |
| `archivedMessages` / `archivedMessagePage` | the transcript windows the detail view and chat surfaces page through |
| `deleteMessage` / `truncateFromMessage` / `replaceMessage` | the append-only stubs; the dsh log cannot rewrite history |

### When to choose it

Use it whenever dsh is the connected agent — the default. A different agent adapter implements the same `AgentSessionConsoleService` and no route or console code changes.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

- **dsh owns the log.** No session store is created here; the facade reads and writes the live dsh tree through `@lucky/session`, whose folds (`config`, `messages`, `stats`) are the existing logic moved behind the seam unchanged.
- **Records stay opaque.** The contract returns engine records; the routes map them onto the wire types lucky's windows already speak, so the seam adds no second presentation layer.
- **One seam, two engines.** `plugins/lucky-bundle/cordis.patch.yml` mounts this row for dsh; a non-dsh provider implements the same interface and the sessions page follows it.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) — the `AgentSessionConsoleService` contract this implements.
- [`@lucky/session`](../../packages/session/session/src/index.ts) — the dsh session-log facade the adapter delegates to.

-----

<a id="model-experience"></a>
## Model Experience

No model-facing surface: the seam serves the console's session page. Turns, tools and prompt sections stay with the engine's own rows.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The dsh tree must be up.** The service is provided on the booted tree; while the host boots, the routes report the engine as unavailable.
- **Archived sessions stay archived.** dsh's delete is a one-way workspace archive; `isDeleted` reports it and creation refuses a spent id.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The contract surface is intentionally the sessions page's operation set. A new capability goes into `AgentSessionConsoleService` and is implemented here (and by every other adapter), never as a route-side import of dsh internals.

</details>
