---
description: "The token-and-cost ledger behind lucky's usage dashboards, for users and maintainers reading a spend number or debugging why a call was or was not recorded."
kind: "package-reference"
---

# @lucky/usage

English | [中文](README.zh.md)

## Summary

Use this package to record one row per model call in a single global SQLite ledger at `~/.lucky/usage.db` and to read it back as aggregates, request logs and per-call costs. The ledger lives outside any session tree, so clearing or deleting a session never wipes cumulative usage; a row is keyed by the assistant message id, so a replayed or re-folded event dedupes instead of double-counting. It stores and prices only — the dashboard shapes, the caching and the wire types belong to the API route, and the model call itself is dsh's.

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

The write side is one call from the dsh firehose tap (`recordCallUsage` in the dsh loop), the read side is the aggregate route that feeds the console. Both go through this package so the schema, the semantics and the cost model are declared once: `~/.lucky/usage.db` is opened per call, and no consumer holds a long-lived connection.

### When to choose it

Choose it when something must persist or read per-call token and cost history. Do not choose it to follow a live turn — that is `@lucky/events` and the session log — and do not choose it as a session store: usage is deliberately session-independent, so a row's `thread_id` is attribution, not ownership.

### What @lucky/usage gives you

- **The write path.** `writeUsageRow(threadId, row)` inserts one `usage_log` row with `INSERT OR IGNORE` on `message_id` (the primary key), and opens/creates/migrates the db on the way. A write with no `threadId` or no `messageId` is dropped, and a write that throws is swallowed — usage logging never blocks a turn.
- **The schema.** `usage_log`: `message_id` (PK), `thread_id`, `created_at`, `total_tokens`, `input_tokens`, `output_tokens`, `cache_read`, `cache_write`, `reasoning_tokens`, `model`, `provider`, `latency_ms`, `status_code`, `input_token_semantics`, the five USD cost columns (`input_cost_usd`, `output_cost_usd`, `cache_read_cost_usd`, `cache_write_cost_usd`, `total_cost_usd`, all TEXT), and `task`.
- **The token contract.** `input_tokens` is stored **TOTAL** — input plus cache read plus cache write — flagged by `input_token_semantics = 1`, the total-input semantics constant. Fresh (uncached) input is derived at aggregation as `input_tokens − cache_read − cache_write`. dsh's `TokenUsage` is disjoint (its `inputTokens` is uncached input only), so the caller re-adds the cache buckets before writing; the dsh loop is the one place that does.
- **The read path.** `readUsageRows(filter)` returns rows in `[from, to]`, newest first, with optional `thread` and `statusCode` filters; `readUsageFoldRows(filter)` and `readUsageStatsRows(filter)` return compact projections for the dashboard folds and provider/model stats; `readUsagePage(filter, page, pageSize)` returns the same window paged, with the pre-page total. Both open the db read-only, so a reader never blocks the writer; results stay cached until the write generation or the db/WAL file stamp changes.
- **The cost model.** `computeCallCost(modelId, fresh, output, cacheRead, cacheWrite)` prices each bucket at its own per-1M-token rate from the model's catalog cost (through the merged provider view) and returns five 6-decimal USD strings; an unpriced model costs zero everywhere rather than throwing.

### Observable success and failures

A call that reaches the tap produces exactly one row: the first write for a message id wins, and a later one with the same id changes nothing — including the `usage:recorded` event, which fires only when a row was actually inserted. The db is created on demand, runs in WAL mode with a 5-second busy timeout, and carries indexes on `(thread_id, created_at)`, `(created_at)` and a covering `usage_log_fold` index for the dashboard folds.

An older db that predates a column is migrated on open: `ensureColumns` reads `PRAGMA table_info(usage_log)` and adds only the missing ones, because `CREATE TABLE IF NOT EXISTS` never alters an existing table.

Reads are honest zeros rather than errors: a missing, unreadable or corrupt db yields `[]` for `readUsageRows` and `{rows: [], total: 0}` for `readUsagePage`, so the dashboard renders an empty range instead of failing. On the write side the opposite holds — a failure is silent by design, which means a row that was never written leaves no trace beyond the absence itself.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the ledger's schema decisions and its life cycle; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

One global ledger, one row per model call, one key per call. Hermes-parity is the reason: usage must survive session resets and deletions, so the store cannot live in a session tree, and the message id is the only identifier a replayed event still carries. `INSERT OR IGNORE` then replaces any dedupe table — the database's own primary key is the idempotency mechanism.

The second decision is that the row is written by the consumer, not by the layer that knows the tokens. dsh reports `TokenUsage` disjoint from what this store's readers expect, so the translation — re-adding cache buckets, flagging the semantics, computing costs — happens once at the firehose tap. That keeps the store's schema a faithful copy of the total-input vocabulary instead of a shape that shifts with whichever harness writes to it.

### Source map

| File | Role |
|---|---|
| [`src/store.ts`](src/store.ts) | The write path, the `usage_log` schema, the column migration, the db path |
| [`src/read.ts`](src/read.ts) | The read-only queries the dashboards and the request log use |
| [`src/cost.ts`](src/cost.ts) | `computeCallCost` — per-bucket USD from the model's catalog rates |

### The write path

`writeUsageRow` is one statement: `open()` (create the dir, `CREATE TABLE IF NOT EXISTS`, `ensureColumns`, the two indexes), one prepared `INSERT OR IGNORE` of the 20 columns, then `dispatch(EVENTS.USAGE_RECORDED)` if `changes > 0`. Everything is wrapped in a try/catch that swallows, and the connection is closed in a `finally`. Cost columns are written as TEXT so precision is preserved; a reader that needs arithmetic parses them.

The caller supplies the semantics: `inputTokens` must already be TOTAL, `inputTokenSemantics` must be `1`, and per-call costs come from `computeCallCost`. The dsh loop measures the call itself: `latencyMs` is the step's wall time (dsh's `step/start` to that step's `assistant/message`, the tool executions running after the message), while `statusCode: 200` and `task: 'main'` are still constants of that tap.

### The read path

The readers build the same `WHERE` clause from the filter (a time range, plus thread and status when given) and pick the columns their caller reads — `readUsageRows` returns the full row, `readUsageFoldRows` and `readUsageStatsRows` the narrow fold/stats projections, `readUsagePage` adds `LIMIT`/`OFFSET` and a `COUNT(*)` for the pre-page total; the API layer warms and refreshes the dashboard windows in the background. Connections are `{readonly: true}`, which under WAL is what lets the dashboards poll while a turn is writing.

### Cost

`computeCallCost` resolves the model through the merged provider view and reads its catalog rates, accepting both camelCase and snake_case spellings of the cache rates because rows reach the store from more than one source. Every bucket is `tokens × rate / 1_000_000`, formatted to 6 decimals; `totalCostUsd` is `fmt` of the four parts summed before rounding, not a re-derivation from the rates, so it tracks what the columns show.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Usage domain](../README.md) — how this package sits beside the providers, TTS and Live2D domains.
- [`api/rpc/usage.ts`](../../api/server/src/rpc/usage.ts) — the `usage.*` RPC methods (`aggregate`, `session`, `requestLogs`, `providerStats`, `modelStats`, `trends`), the cached wire shapes on top of this store.
- [`dsh/core/loop.ts`](../../dsh/core/src/loop.ts) — the firehose tap that translates dsh's disjoint `TokenUsage` into the row written here.
- [`providers/index.ts`](../../providers/providers/src/index.ts) — the merged view `computeCallCost` prices against.
- [`events/index.ts`](../../util/events/src/index.ts) — the bus event dispatched when a row is actually written.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. Usage is recorded after the fact and never enters a request.

#### KV Cache effect

None — nothing here reaches a request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define what the ledger does not claim. They are current package constraints, not a task backlog.

- **The dsh path states no outcome** — `status_code` is always 200 and `task` always `main`: a row is only written for a settled assistant message, so a failed or retried attempt leaves no row, and every row it does write came off the turn loop. `latency_ms` is measured (the step's wall time) and stays null only when the tap never saw the step open.
- **TOTAL input requires the reader to derive fresh input** — a consumer that reads `input_tokens` as uncached input will overstate fresh input by the cache buckets; the semantics column exists to make that explicit, not to enforce it.
- **A connection is opened per call** — each write and each read opens and closes a `better-sqlite3` handle; correctness is fine under WAL, but a high-frequency reader pays the open cost every poll.
- **Nothing prunes the ledger** — there is no retention, vacuum or size cap; the request log's window is the caller's filter, not a store-level policy.
- **Usage attributes to a thread, not a session lifetime** — `thread_id` is the session id at write time; a deleted and recreated session reuses attribution, and the rows deliberately survive it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code.

- The `input_tokens` TOTAL convention is the one thing to check before believing a number on the dashboard; every "输入·未命中" figure must come from `input − cache_read − cache_write`, never from the raw column.
- The write path's silence is deliberate, so a missing row is debugged at the tap (`recordCallUsage`) and not here — if the event never reached the firehose, this package never saw a call.
- A new column means a row in `ensureColumns` as well as in the `CREATE TABLE`, since existing dbs are only ever altered, never recreated.

</details>
