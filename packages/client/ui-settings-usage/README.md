---
description: "The console page for the local token-usage ledger: cost, cache-hit and request KPIs, trend and breakdown charts, a five-month heatmap, and request, provider and model tables."
kind: "package-reference"
---

# @lucky/ui-settings-usage

English | [中文](README.zh.md)

## Summary

Read the local usage ledger as tokens, cache hits and cost. A time-range switch (last 7 or 30 days) and a session filter scope the hero KPIs, token trend, daily breakdown, request log, provider stats and model stats. A five-month calendar heatmap always shows the all-sessions aggregate. New usage rows arrive over the event socket and invalidate the queries, so the page updates without polling.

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

The page is registered as the console's `usage` page (`order: 50`, icon `nav-usage`) and mounts only in the console window. The header holds the range tabs and the session dropdown — all sessions, live sessions, plus orphan threads whose session was deleted but whose usage survives, marked as deleted. Below sit the hero (real token total, requests and cost, input hit/miss/cache-write/output breakdown, cache hit rate), the token trend chart, the daily token-composition bar chart and the heatmap side by side, then capsule tabs for the request log (status filter, 20-row pages, jump), provider stats and model stats. Hovering the heatmap shows calls and cache hits for that day.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`usage-panel.tsx` orchestrates the page; react-query hooks in `usage/query.ts` key every query by range, session, page or status, read the backend's aggregate, trends, request-log, provider-stats and model-stats APIs, and treat a null response as an unreachable backend rather than empty data. `useUsageEventBridge` subscribes to `usage.recorded` with no session filter and invalidates all usage queries. The aggregate is always fetched for all sessions so the session dropdown can list every thread, and the displayed block filters `bySession` locally. Rendering is split into presentational components — `kpis.tsx`, `trend-chart.tsx`, `bar-chart.tsx`, `heatmap.tsx` (pure CSS grid over a fixed five-month all-sessions window), the three tables, and `chart-theme.ts` for theme colors; `shared.ts` holds the formatters and range resolution.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Console page registration (`usage`, order 50) |
| [`src/usage-panel.tsx`](src/usage-panel.tsx) | Range and session filters, layout, hero/trend/bar/heatmap, detail tabs |
| [`src/usage/query.ts`](src/usage/query.ts) | react-query keys, fetchers, `usage.recorded` invalidation bridge |
| [`src/usage/kpis.tsx`](src/usage/kpis.tsx) | Hero token, cost and cache-hit summary |
| [`src/usage/trend-chart.tsx`](src/usage/trend-chart.tsx) | Token trend chart |
| [`src/usage/bar-chart.tsx`](src/usage/bar-chart.tsx) | Daily token-composition chart |
| [`src/usage/heatmap.tsx`](src/usage/heatmap.tsx) | Five-month calendar heatmap |
| [`src/usage/request-log-table.tsx`](src/usage/request-log-table.tsx) | Paginated request log with status filter |
| [`src/usage/provider-stats-table.tsx`](src/usage/provider-stats-table.tsx) | Per-provider statistics table |
| [`src/usage/model-stats-table.tsx`](src/usage/model-stats-table.tsx) | Per-model statistics table |
| [`src/usage/shared.ts`](src/usage/shared.ts) | Wire types, formatters, range resolution |
| [`src/usage/locales.ts`](src/usage/locales.ts) | `usage` namespace messages (zh/en) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page mounts through.
- [@lucky/usage](../../usage/usage/README.md) — the usage store at `~/.lucky/usage.db` behind these tables.
- [@lucky/client-runtime](../runtime/README.md) — the API client and event socket the queries use.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a console page only and contributes no model context.

#### KV Cache effect

None — the page only reads the usage ledger and never changes prompt text or tool schemas.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Usage reflects rows written to `~/.lucky/usage.db` for model calls; anything that does not produce a recorded row is not shown.
- The heatmap is always the all-sessions aggregate over a five-month window, independent of the selected range and session filter.
- The session dropdown's selection filters the aggregate locally; if a session has no block for the range, the page falls back to the all-sessions block.
- Request-log cost cells show the stored cost, or an unpriced marker when the row carries no price instead of estimating one.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
