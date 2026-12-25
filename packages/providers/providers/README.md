---
description: "The provider store, provider-source seam and usage queries behind lucky's model settings, for users and maintainers choosing a provider, browsing a catalog, or debugging why a route, key or quota reads the way it does."
kind: "package-reference"
---

# @lucky/providers

English | [中文](README.zh.md)

## Summary

Use this package to get one merged view of the LLM providers and models the app may talk to, the provider-source seam the onboarding wizard and catalog browser read, and the usage queries (coding-plan quota, per-provider scripts) that back the provider cards. The durable facts belong to the connected agent engine, reached only through its `ctx.providers` seam: `@lucky/dsh-providers` implements it over dsh's `llm-pi-ai` settings section, the credential store and the llm registry. This package keeps the lucky-shaped snapshot in memory — seeded from the seam at boot, written through it on every mutation, refreshed when it reports a change — so every consumer reads synchronously. It makes no model call and owns no key of its own, and its `config.json` seed is read-only — a turn is run through the engine's own llm service, not here.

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

Every consumer reads providers and models through the merged view rather than from a file: the dsh loop resolves a session's model, the chat route reads the global default model, the TTS registry builds engines, the usage ledger resolves a model's price, and the settings console renders the list — all from `getEffectiveProviders()` / `getEffectiveModelConfig()`. Writes go the other way: `addProvider` / `updateProvider` / `deleteProvider` update the in-memory snapshot and call the engine seam, which lands the row in the engine's own provider store (dsh's settings section + credential store, what the stock Models page renders and edits).

### When to choose it

Choose it when a consumer needs the effective provider/model list, a provider's `/models` probe, a provider catalog browse, or a usage/coding-plan query. Do not choose it to call a model (that is the engine's llm adapter), to persist a provider profile (the engine seam owns it), or to hold a key (the engine credential store does). Preset rows, model lists and icons come from registered provider sources; this package bundles no preset or model tables.

### Mount and configure

This is a plain workspace module, not a Cordis plugin: import the subpath a consumer needs (`@lucky/providers`, `/presets.js`, `/key-ref.js`, `/coding-plan.js`, `/usage-query.js`, `/usage-script.js`). The one call a host must make is `initProvidersBridge(getCtx)`, which runs from the dsh boot hook (`bootDshRuntime`) so a restarted host re-bridges exactly like the first boot; it throws when the engine seam is unavailable, because the connected engine is the only runtime form.

The package takes no configuration of its own. What it reads and writes:

| Location | Role |
|---|---|
| `ctx.providers` (agent seam) | The durable provider rows and every write. `@lucky/dsh-providers` implements it over the `llm-pi-ai` settings section, the credential store and the llm registry. |
| dsh settings section `llm-pi-ai` | The durable provider profiles — endpoint, protocol, model rows, credential-ref name. The stock Models page edits this same section; the seam watches it. |
| dsh credential store | The provider key, under the conventional ref `<PROVIDER_ID>_API_KEY` (`deriveKeyRef` in `key-ref.js`) |

### What @lucky/providers gives you

- **The merged view.** `getEffectiveProviders()` merges, per key, the `config.json` seed → the engine snapshot (wins) → the engine's adapter-shipped routes (read-only rows, added only where no seed/local row shadows them). Every row carries `source: 'seed' | 'local' | 'default'`, which is what tells a UI which rows are editable. `getEffectiveModelConfig("provider/model")` resolves one model row and reports which provider and source it came from.
- **The global default model.** `getGlobalDefaultModel()` reads the engine's own `agentDefaultModel` selection (returned as `provider/model`), and `setGlobalDefaultModel(modelId)` moves it through the engine's `saveSelection` — the same call dsh's model picker makes. Lucky keeps no copy of it: a picker, a health line and an unbound session's turn all read this one accessor, so they cannot disagree.
- **Capacities are never invented.** A model row reports the capacities the provider profile declares and nothing else; a model that declares none carries none, leaving the default to the engine, whose pi-ai section resolves its own (`defaultContextWindow` / `defaultMaxTokens`). Consumers read a number when there is one — the RPC methods already answer `?? 0` / `?? null` — and the console's capacity fields stay empty rather than showing a number nobody configured. Legacy protocol spellings (`anthropic-messages`, `openai`, `ollama`) are aliased to the canonical vocabulary here, so pre-migration rows keep working.
- **CRUD with write-through.** `addProvider(name, payload)` / `updateProvider(name, payload)` parse the payload through `ProvidersRecordSchema` (a `ZodError` on bad input, `Provider "x" already exists` on a duplicate), await the seam's write first, commit to the snapshot, and notify listeners. `deleteProvider(name)` awaits the seam's `remove` before dropping the row, which unsets the engine's section entry.
- **Change notification.** `providersVersion()` is a monotonic mutation counter the API caches fold into their keys ; `onStoreChange(cb)` subscribes to programmatic writes and engine-seam refreshes alike.
- **The catalog.** `fetchCatalog(baseUrl, adapter, signal)` normalizes OpenAI and Anthropic `/v1/models` custom sources into one shape; `fetchCatalogCached` adds a 1-hour in-memory TTL and single-flight (failures are never cached); `searchCatalog(catalog, query)` filters locally; `catalogToProvider(providerId, provider, modelId)` builds the add-form prefill (modalities, cost, context window, tool-call flag); `catalogDetail(source, providerId, modelId?)` assembles one provider preview (registered provider presets, then the cached custom dump), capped at 50 sibling models.
- **Preset shapes.** `presets.ts` carries only the `ProviderPreset` / `ProviderPresetItem` types. Presets, model lists and icon catalogs are served by registered provider sources through the registry adapter hooks.
- **Coding-plan quota.** `detectCodingPlanProvider(baseUrl)` maps a configured endpoint to one of eight providers by ordered substring; `getCodingPlanQuota(creds, signal)` queries it and returns `{success, tiers[], credentialStatus, credentialMessage, error, queriedAt}`. `codingPlanUsageFor(baseUrl)` returns the `usage_script` row (`templateType: 'token_plan'`, empty `code`) to seed on a freshly added provider so it queries with no setup.
- **Account balance.** `detectBalanceProvider(baseUrl)` maps a configured endpoint to one of six vendors by ordered substring; `getBalance(baseUrl, apiKey, signal)` queries that vendor's fixed balance endpoint with the provider's own key and returns usage rows directly.
- **Scripted usage.** `queryProviderUsage(provider, script, signal)` dispatches: the `token_plan` template is answered by the native coding-plan query, `balance` by the native balance query, and every other template runs the provider's own JS. `executeUsageScript` is the executor, with the URL validators (`validateBaseUrl`, `validateRequestUrl`, `isLoopbackHost`) and `UsageTransientError` separating retryable transport failures from on-screen deterministic ones.

### Observable success and failures

A provider row written through `addProvider` appears in the merged view after the seam accepts it and the engine's provider store holds it, so the stock Models page shows it and the key lands under its conventional ref; a Models-page row resolves it without extra wiring. An engine-side edit (the Models page, a credential rotation, an adapter registering a route) arrives through the seam's watch and refreshes the snapshot; a refresh that changes nothing does not bump the version.

A write the engine's provider store rejects throws to the caller with the engine's message, and the in-memory snapshot stays on the last accepted state rather than keeping a ghost row. A refresh failure leaves the previous snapshot in place rather than emptying the rows.

Quota queries separate the two failure classes deliberately: a transport failure, timeout or interrupted body read throws, so the caller can retry and keep the last good value; a missing credential, unknown host, auth rejection, non-2xx or vendor business error comes back as `success: false` with its own message. `notFound` results carry no `queriedAt`. A Volcengine query needs the account's AccessKey ID/Secret, not the inference key, and reports "signature OK but nothing subscribed" separately from an auth failure.

Usage scripts never do I/O themselves: the script evaluates to `{request, extractor}`, the host sends the request and calls the extractor with the parsed response. Each evaluation runs in a worker thread with a 5-second CPU budget (a `node:vm` timeout for synchronous loops, worker termination as the backstop), the request timeout is clamped to 2–30 seconds, and the result is validated field-by-field before it leaves. The request URL must be HTTPS (loopback exempt) and share the base URL's host and port unless the template is `custom` — the SSRF guard. A malformed array element fails with its index in the message.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the store, the bridge and the queries are put together; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

The package holds one idea: the agent engine is the fact source, and lucky's snapshot is a projection it can rebuild. The snapshot is a `Record<string, { provider, readOnly }>` plus a listener set. `initProvidersBridge(getCtx)` reads `ctx.providers.list()` into it and subscribes to the seam's `watch` once per runtime generation, so a supervised engine restart re-arms it through the boot hook. Every read stays synchronous — the seam is never awaited on a request path.

The second idea is that the seam's row type carries the durable half, and lucky's extra provider fields travel structurally: a write passes lucky's whole `Provider` (art, category, apiKeyField, `meta`) through `AgentProviderRow`, and the dsh adapter persists what its section can carry in `llm-pi-ai` and keeps the rest (presentation, non-chat rows) in its own profile row's `extras` setting. On the way back the adapter returns those facts on its rows, which is how provider-level art and non-chat model rows survive an engine round trip.

The projection itself is the adapter's (`@lucky/dsh-providers/src/section-profile.ts`): a model row travels whole, so the fields pi-ai does not declare — a model's `output` modalities, its cost, its generation `url` — reach the section and come back on the next boot. The section's schemastery schema keeps keys it does not declare (dsh's pi-ai validator refuses only bad values of *declared* fields), which is what makes that possible; the row is minified only where pi-ai spells a field differently (`input` down to `text`/`image`), while `reasoningEfforts` is carried in its pi-ai form so the console's model editor round-trips it.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The snapshot, the engine bridge (`initProvidersBridge`), the merged view, CRUD, the `/models` probe, the custom `/v1/models` catalog and its cache |
| [`src/key-ref.ts`](src/key-ref.ts) | The credential-ref convention (`deriveKeyRef`) both this package and the adapter use |
| [`src/presets.ts`](src/presets.ts) | The provider preset shape shared by the source seam and the add dialog |
| [`src/coding-plan.ts`](src/coding-plan.ts) | The eight coding-plan providers: detection, per-vendor response parsing, the Volcengine SigV4 signing, `getCodingPlanQuota` |
| [`src/balance.ts`](src/balance.ts) | The six balance vendors: detection, per-vendor response parsing, `getBalance` |
| [`src/usage-query.ts`](src/usage-query.ts) | The dispatcher — native coding-plan and balance queries vs. the provider's own script — and the usage-row shape |
| [`src/usage-script.ts`](src/usage-script.ts) | The script executor: variable substitution, URL validation, the worker + `node:vm` sandbox, result validation |
| [`src/balance.selfcheck.mts`](src/balance.selfcheck.mts) | `node:test` checks over the balance detection and parsers |
| [`src/coding-plan.selfcheck.mts`](src/coding-plan.selfcheck.mts) | `node:test` checks over the parsers and the Volcengine signature |
| [`src/usage-script.selfcheck.mts`](src/usage-script.selfcheck.mts) | `node:test` checks over substitution, the URL guards and result validation |

### The snapshot and its durable home

`initProvidersBridge(getCtx)` reads the seam at boot and subscribes to its watch: every engine row is adopted (including providers the adapter carries in its `extras` alone), and a refresh that produces the same JSON does not bump the version.

`ensureWatch` subscribes to `ctx.providers.watch` once per runtime generation. Cordis hands out a fresh traceable proxy per service access and a supervised restart re-runs the boot hook, so the subscription is keyed by `getAgentRuntimeInfo().generation`, never by the service object — the same pattern the MCP relay uses. The adapter behind the seam owns the event fan-out: the dsh implementation watches the pi-ai section, `llm/adapters-updated` and `credentials/record-updated`, re-reads its rows and calls the listener.

### The merged view

`getEffectiveProviders()` returns the engine snapshot's writable rows, then adds the adapter-shipped rows for ids nothing shadows; this function applies api aliasing. The route layer overlays display presentation (icon, category, website) from registered provider sources.

The adapter-shipped rows ride the seam too, as `readOnly: true` rows: registered routes come from the engine's llm registry, the route's profile from its own settings section and its key from the credential store; presentation is added by the provider route from registered provider sources. A snapshot that did not change does not bump the version.

### Catalog access

`fetchCatalog` takes `openai | anthropic` and normalizes the `/v1/models` response into a provider→models map; those adapters carry ids only, so their entries have no pricing or window fields and the user fills them in. `fetchCatalogCached` keys one entry per `adapter:baseUrl` with `CATALOG_TTL_MS` (1 hour) and single-flight; a failed fetch is never cached. `catalogDetail` answers from registered provider presets for the `presets` adapter with no network, and from the cached dump for openai/anthropic sources, preferring the first absolute URL among each provider's doc/docs, website, and icon/logo fields.

### Usage queries and the script sandbox

The dispatcher is two native branches plus the script: `token_plan` goes to the coding-plan query (which reads the script's credential overrides when they are set), `balance` to the balance query (which reads the provider's own key — the modal hides the override fields for that template, matching the provider's own template), and everything else runs the provider's script. Script values override the provider's own when non-empty, and the base URL is trimmed of its trailing slash so `{{baseUrl}}/path` never doubles it. The executor substitutes `{{apiKey}}` / `{{baseUrl}}` / `{{accessToken}}` / `{{userId}}` host-side — the placeholders never appear in a script that could exfiltrate them — then runs one worker per phase (`request`, then `response`). The worker source is a string, so the executor ships as one file with no build artefact beside it. A Chinese-language error string reaches the user verbatim for a rejected URL or a bad script result; those messages are the UI's contract.

The Volcengine path is a control-plane OpenAPI call signed with the account's AccessKey pair, and the signature deviates from standard SigV4 in three ways that must not be normalized away: an unsorted canonical-header list, an `HMAC-SHA256` algorithm string without the `AWS4` prefix, and a credential scope ending in `request`. The canonical query string is used verbatim for both the signature and the URL so the two cannot drift. Agent Plan is probed first and Coding Plan second, and a non-positive quota means "not subscribed" — which is how the fall-through is detected. `AFPDaily` is deliberately skipped, matching the vendor console.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Providers domain](../README.md) — how this package sits beside the TTS, usage and Live2D domains.
- [`@lucky/dsh-providers`](../../../plugins/lucky-providers/README.md) — the dsh implementation of the `AgentProvidersService` seam this package consumes.
- [`agent/contract`](../../agent/contract/src/index.ts) — the `AgentProvidersService` contract and the row types.
- [`api/rpc/handlers.ts`](../../api/server/src/rpc/handlers.ts) — the `providers.*` RPC surface: `listProviders`, `providerCatalog`, `catalogDetail`, `providerSources`, `searchProviders`, `providerPresets`, `providerIcons`, `discoverProviderModels`, `addProvider`, `updateProvider`, `removeProvider`, `providerUsage`, `testProviderUsage`, `saveProviderUsage`, `setDefaultProvider`.
- [`api/rpc/core.ts`](../../api/server/src/rpc/core.ts) — the `model.list` RPC method, served off the merged view and versioned by `providersVersion()`.
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts) — `Provider` / `Model` / `UsageScript` schemas, `TEMPLATE_TYPES`, `CODING_PLAN_PROVIDERS`, `PROVIDER_CATEGORIES`, `PROVIDER_API_KEY_FIELDS`.
- [`registry/index.ts`](../../registry/registry/src/index.ts) — the registry sources (`presets`, `openai`, `anthropic`) the catalog methods resolve against.
- [`dsh/core/loop.ts`](../../dsh/core/src/loop.ts) — the consumer that resolves a model per session and writes the usage row.
- [`usage/usage/README.md`](../../usage/usage/README.md) — the ledger that stores what a resolved model costs.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. The model rows and credentials this package exposes are what the engine's llm adapter resolves at call time; the package itself adds no prompt, message, tool or model call.

#### KV Cache effect

None — nothing here reaches a request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when a provider row, a catalog browse or a quota query is a poor fit. They are current package constraints, not a task backlog.

- **The snapshot is only as fresh as the seam's watch** — an engine that reports no `watch` leaves the merged view frozen at the boot read until the next boot. The dsh adapter always reports one.
- **Non-chat rows ride the adapter's `extras`** — pi-ai accepts text/image modalities, so a non-chat model row (tts / image / video / embedding) is never declarable in the section; the adapter keeps it in its own profile row's `extras` setting and returns it on the seam row.
- **Legacy config.json provider keys are migrated once** — a pre-existing `models.providers` seed and `providerUsage` scripts are imported through the seam at boot and the file is rewritten without them.
- **Preset ids are lucky's, not upstream's** — the table deliberately keeps lucky's ids and icon names so a rename upstream never orphans a config, which means a blind re-sync from upstream would break the art or the id.
- **Zhipu Team is undetectable by URL** — it shares the personal plan's base URL and must be named explicitly (`codingPlanProvider: 'zhipu_team'`) with an organization and project id, or the query refuses with `not_found`.
- **Only eight coding plans are known** — `detectCodingPlanProvider` is an ordered substring scan; any other host answers `Unknown coding plan provider`, and a provider whose plan endpoint moves needs a rule here, not a config.
- **Catalog caching is per process and never invalidated** — one hour TTL per `adapter:baseUrl` with no public invalidation call, so a corrected upstream dump is only visible after the entry expires or the process restarts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code.

- The engine seam is the only durable path: a new persistent provider field belongs in the contract's row type and in the adapter's projection, never in a second lucky-side store. A field that only lives in memory is lost on the next cold boot, with nothing to notice it.
- The snapshot's `readOnly` bit is what keeps an adapter-shipped route out of the writable CRUD path; a new engine adapter that ships routes must set it, or the console will offer to edit a row nothing can persist.
- `deriveKeyRef` is shared through `key-ref.js` on purpose: the adapter writes a key under that ref and resolves an `extras`-only provider's key by the same rule. Two copies would drift.

</details>
