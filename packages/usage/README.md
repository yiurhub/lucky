---
description: "The usage family map: the global per-call token and cost ledger, its read queries, and the cost model behind lucky's usage dashboards."
kind: "package-group"
---

# usage/ — usage accounting family

English | [中文](README.zh.md)

## Summary

The usage family keeps the record of what every model call cost. One global SQLite ledger at `~/.lucky/usage.db` holds one row per call keyed by the assistant message id, written from the dsh firehose tap and read back by the console's aggregates, request logs and statistics. It is deliberately session-independent — usage survives a session reset or deletion — and it stores and prices only; the dashboard shapes live in the API route.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`usage/`](usage/README.md) | The `usage_log` schema and write path, the read-only aggregation and paging queries, per-call cost, and provider-usage normalization | — (plain module: `writeUsageRow()`, `readUsageRows()` / `readUsagePage()`, `computeCallCost()`, `normalizeUsage()`) |

No package in this family registers a Cordis service: it is a workspace module imported by name (`@lucky/usage/store.js`, `/read.js`, `/cost.js`, `/normalize.js`).

-----

<a id="related-documentation"></a>
## Related documentation

- [Usage package reference](usage/README.md) — the schema, the write and read paths, and the cost model in full.
- [`api/routes/core/usage.ts`](../api/server/src/routes/core/usage.ts) — `/api/v1/usage/*`, the cached wire shapes over this store.
- [`dsh/core/loop.ts`](../dsh/core/src/loop.ts) — the firehose tap that writes the row.
- [`providers/`](../providers/README.md) — the merged model view `computeCallCost` prices against.
- [`events/`](../util/events/src/index.ts) — the `usage:recorded` event dispatched on a real insert.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The family holds one package because the schema, the queries and the cost model describe the same four tables of buckets; splitting cost from the store would leave both halves guessing at the totals. The one open question is `normalizeUsage`, which no caller uses today — the dsh path writes dsh's own usage shape and the translation lives at the tap.

</details>
