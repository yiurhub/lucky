---
description: "The usage wire shapes the lucky backend answers with and the console parses — declared once, dependency-free, for the server, the desktop main process, the preload bridge and the renderer."
kind: "package-reference"
---

# @lucky/api-types

English | [中文](README.zh.md)

## Summary

Use this package when a shape crosses between the backend's usage answers and the desktop's reads of them. It holds the aggregate, trend, request-log and provider-stat records for the usage dashboards, plus the provider quota result the settings panel renders. Everything is a type: the package ships no runtime value and declares no dependency, so importing it costs nothing at build time and adds nothing to a bundle. It is not the home of lucky's other wire contracts — the request bodies the routes validate live beside their routes in `@lucky/api-server`, and the session/permission shapes are declared by the packages that own them.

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

Import the type you need, type-only: `import type { AggregateBody } from '@lucky/api-types'`.

### When to choose it

Use it when a value crosses the usage API boundary — the backend producing it, the desktop main process ferrying it, the renderer rendering it. Do not move a shape here because two files share it: this package is the usage contract, and a type that neither the usage routes nor the usage panels touch belongs in the package that owns the data.

### What api-types gives you

- **The aggregate body.** `AggregateBody` (`available`, `days`, the range dates, an `all: Block`, and a `Block[]` per session) and `Block` (the daily buckets, the weekday/hour heatmap, the totals and the total cost).
- **The trend series.** `TrendPoint` — one day of input, output, cache-read, cache-write and cost for the charts.
- **The request log.** `RequestLogRow` (one call: request id, provider, model, token buckets, cost, latency, status, timestamp, data source) and `RequestLogsBody` (the paged envelope around it).
- **The breakdown rows.** `Bucket` (one local day of the aggregate, with the cache hit rate), `ModelStatRow` and `ProviderStatRow` for the per-model and per-provider tables.
- **The provider quota.** `UsageResult` and `UsageData` — the script and native quota paths answer with the same shape, so the settings panel parses one thing.

### Observable success and failures

There is nothing to observe: the package is types only. A mismatch shows up as a compile error in whichever tree imported the wrong shape, which is the point — one declaration cannot drift from the answer it describes.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

One file per concern, one barrel, no runtime. `index.ts` re-exports `usage.ts` and nothing else; a new contract gets a new file and a new export line, which keeps each shape's blast radius visible in the diff. Field-level JSDoc is reserved for the ones whose meaning is not in their name (`dataSource`, `available`, the cache-hit rate), because a comment that restates a field name rots without ever being wrong.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The barrel: re-exports the usage shapes |
| [`src/usage.ts`](src/usage.ts) | Every usage type: `Block`, `Bucket`, `TrendPoint`, `RequestLogRow`, `RequestLogsBody`, `AggregateBody`, `ModelStatRow`, `ProviderStatRow`, `UsageResult`, `UsageData` |
| [`src/croner.d.ts`](src/croner.d.ts) | An ambient `croner` declaration carried over from the removed cron engine; no module in the repo imports `croner` today |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [api/ domain README](../README.md) — the family and the server these shapes describe.
- [@lucky/api-server](../server/README.md) — the usage routes that answer with these shapes.
- [`packages/usage`](../../usage/usage/src/store.ts) — the store the aggregate is computed from.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Types only, and only usage** — the package cannot carry a runtime helper, and a contract that is not a usage shape belongs somewhere else.
- **The usage route re-declares its own copies** — `@lucky/api-server/routes/core/usage.ts` exports interfaces with the same names (`Block`, `Bucket`, `TrendPoint`, …) for the answers it builds; the two are structurally compatible but are not one declaration.
- **The croner declaration is dead weight** — nothing imports `croner`; the ambient declaration goes as soon as the dependency is dropped from the app manifest.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The one decision worth preserving is keeping this package dependency-free: a shape that needs a runtime value (a default, a parser) is a signal that it belongs in the package producing it, not here. Open question: whether the usage route should import these types instead of declaring its own, which is a mechanical change but touches every handler in that file.

</details>
