---
description: "The provider store, preset table and usage queries behind lucky's model settings, for users and maintainers choosing a provider, browsing a catalog, or debugging why a route, key or quota reads the way it does."
kind: "package-reference"
---

# @lucky/providers

English | [中文](README.zh.md)

## Summary

Use this package to get one merged view of the LLM providers and models the app may talk to, the preset table the onboarding wizard and the catalog browser render, and the usage queries (coding-plan quota, per-provider scripts) that back the provider cards. The durable facts are dsh's: provider profiles live in the `llm-pi-ai` settings section, keys in the credential store, and this package keeps the lucky-shaped store in memory, projects every mutation into that section, and adopts section edits back. It makes no model call and owns no key of its own, and its `config.json` seed is read-only — a turn is run through dsh's own llm service, not here.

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

Every consumer reads providers and models through the merged view rather than from a file: the dsh loop resolves a session's model, the chat route resolves the primary model, the TTS registry builds engines, the usage ledger resolves a model's price, and the settings console renders the list — all from `getEffectiveProviders()` / `getEffectiveModelConfig()`. Writes go the other way: `addProvider` / `updateProvider` / `deleteProvider` update the in-memory store and project the row into the settings section and the credential store, which is what the stock dsh Models page renders and edits.

### When to choose it

Choose it when a consumer needs the effective provider/model list, a provider's `/models` probe, a models.dev catalog browse, or a usage/coding-plan query. Do not choose it to call a model (that is dsh's llm adapter), to persist a provider profile (the dsh settings section owns it), or to hold a key (the credential store does). The preset table is static data — a consumer that only needs picker rows imports `presets.js` and nothing else.

### Mount and configure

This is a plain workspace module, not a Cordis plugin: import the subpath a consumer needs (`@lucky/providers`, `/presets.js`, `/coding-plan.js`, `/usage-query.js`, `/usage-script.js`). The one call a host must make is `initProvidersBridge(getCtx)`, which runs from the dsh boot hook (`bootDshRuntime`) so a restarted host re-bridges exactly like the first boot; it throws when no host is available, because the section is the only runtime form.

The package takes no configuration of its own. What it reads and writes:

| Location | Role |
|---|---|
| dsh settings section `llm-pi-ai` | The durable provider profiles — endpoint, protocol, model rows, credential-ref name. The stock Models page edits this same section, and the bridge follows `settings/updated` for it. |
| dsh credential store | The provider key, under the conventional ref `<PROVIDER_ID>_API_KEY` (uppercased, non-alphanumerics collapsed to `_`) |
| `~/.lucky/config.json` → `models.providers` | Read-only seed merged at access time; the local store overrides it by key |
| `~/.lucky/config.json` → `providerUsage` | Per-provider usage-script configs, written by the providers route, not by this package |
| `~/.lucky/providers.json` | Legacy. Imported once into the section at first boot, then deleted — no fallback read path remains |

### What @lucky/providers gives you

- **The merged view.** `getEffectiveProviders()` merges, per key, the `config.json` seed → the in-memory store (wins) → the host's adapter-shipped routes (read-only rows, added only where no seed/local row shadows them). Every row carries `source: 'seed' | 'local' | 'default'`, which is what tells a UI which rows are editable. `getEffectiveModelConfig("provider/model")` resolves one model row and reports which provider and source it came from.
- **Capacity defaults at the choke point.** A row whose input includes `text` but declares no context window is filled with `DEFAULT_CONTEXT_WINDOW` (1,000,000) — dsh's own default — so no consumer invents its own fallback. The output budget is not filled: dsh reads a declared `maxTokens` as a per-request parameter, so the merged view leaves it to dsh rather than handing the console a value to write back (`DEFAULT_MAX_TOKENS` survives as the fill the projection withholds and the heal removes). Legacy protocol spellings (`anthropic-messages`, `openai`, `ollama`) are aliased to the cc-switch vocabulary here, so pre-migration rows keep working.
- **CRUD with write-through.** `addProvider(name, payload)` / `updateProvider(name, payload)` parse the payload through `ProvidersRecordSchema` (a `ZodError` on bad input, `Provider "x" already exists` on a duplicate), commit to memory, notify listeners, then project to the section + credential store. `deleteProvider(name)` unsets the section row.
- **Change notification.** `providersVersion()` is a monotonic mutation counter the API caches fold into their keys (the legacy file mtime is gone with `providers.json`); `onStoreChange(cb)` subscribes to programmatic writes and Models-page bridges alike.
- **The authenticated probe.** `fetchProviderModels(baseUrl, apiKey, api, apiKeyField)` tries `<base>/models`, retries `<base>/v1/models` when the base is not already a `/v1` path, parses `data[].id` (or `models[]`), and returns `{ok:true, models, resolvedBaseUrl}` or `{ok:false, error}` — it never throws, so the wizard can warn and fall back to manual entry. Auth headers follow the protocol: `Authorization: Bearer` (or `x-api-key` for an Anthropic provider whose `apiKeyField` is not `ANTHROPIC_AUTH_TOKEN`), `x-goog-api-key` for native Gemini, and no auth header at all when there is no key.
- **The catalog.** `fetchCatalog(baseUrl, adapter, signal)` normalizes models.dev, OpenAI and Anthropic sources into one shape; `fetchCatalogCached` adds a 1-hour in-memory TTL and single-flight (failures are never cached); `searchCatalog(catalog, query)` filters locally; `catalogToProvider(providerId, provider, modelId)` builds the add-form prefill (modalities, cost, context window, tool-call flag); `catalogDetail(source, providerId, modelId?)` assembles one provider preview, capped at 50 sibling models.
- **The preset table.** `PROVIDER_PRESETS` (the cc-switch port: id, endpoint, protocol, env-var hint, key field, brand art, category), `CURATED_MODELS` (the static fallback list per provider when a live probe fails), `getPreset(id)`, and `ROUTE_PRESET_ALIAS` (host route id → the curated preset carrying that route's brand facts).
- **Coding-plan quota.** `detectCodingPlanProvider(baseUrl)` maps a configured endpoint to one of eight providers by ordered substring; `getCodingPlanQuota(creds, signal)` queries it and returns `{success, tiers[], credentialStatus, credentialMessage, error, queriedAt}`. `codingPlanUsageFor(baseUrl)` returns the `usage_script` row (`templateType: 'token_plan'`, empty `code`) to seed on a freshly added provider so it queries with no setup.
- **Account balance.** `detectBalanceProvider(baseUrl)` maps a configured endpoint to one of six vendors by ordered substring; `getBalance(baseUrl, apiKey, signal)` queries that vendor's fixed balance endpoint with the provider's own key and returns usage rows directly.
- **Scripted usage.** `queryProviderUsage(provider, script, signal)` dispatches: the `token_plan` template is answered by the native coding-plan query, `balance` by the native balance query, and every other template runs the provider's own JS. `executeUsageScript` is the executor, with the URL validators (`validateBaseUrl`, `validateRequestUrl`, `isLoopbackHost`) and `UsageTransientError` separating retryable transport failures from on-screen deterministic ones.

### Observable success and failures

A provider row written through `addProvider` appears in the merged view immediately and, once projected, in the stock Models page; the key lands under its conventional ref, so a Models-page row resolves it without extra wiring. A Models-page edit appears in the store through the `settings/updated` handler — except when the row already matches the projection, which is skipped. Requests that reach a keyless local endpoint (ollama, LM Studio) still authenticate: the bridge seeds the placeholder `unused` under the provider's ref, because the pi-ai adapter rejects an empty key at call time.

A write that the settings section rejects is logged (`section write rejected`) and a credential write that keeps failing is logged (`credential write failed`); in both cases the in-memory store keeps the change until the next boot re-adopts the section. A corrupt `providers.json` logs a warning and imports nothing, then is deleted like any other. `refreshDshDefaults` failure logs at debug and leaves the previous snapshot in place rather than emptying the default rows.

Quota queries separate the two failure classes deliberately: a transport failure, timeout or interrupted body read throws, so the caller can retry and keep the last good value; a missing credential, unknown host, auth rejection, non-2xx or vendor business error comes back as `success: false` with its own message. `notFound` results carry no `queriedAt`. A Volcengine query needs the account's AccessKey ID/Secret, not the inference key, and reports "signature OK but nothing subscribed" separately from an auth failure.

Usage scripts never do I/O themselves: the script evaluates to `{request, extractor}`, the host sends the request and calls the extractor with the parsed response. Each evaluation runs in a worker thread with a 5-second CPU budget (a `node:vm` timeout for synchronous loops, worker termination as the backstop), the request timeout is clamped to 2–30 seconds, and the result is validated field-by-field before it leaves. The request URL must be HTTPS (loopback exempt) and share the base URL's host and port unless the template is `custom` — the SSRF guard. A malformed array element fails with its index in the message.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the store, the bridge and the queries are put together; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

The package holds one idea: dsh's settings section is the fact source, and lucky's store is a projection it can rebuild. Everything else follows. The store is a `Record<string, Provider>` plus a listener set; the bridge keeps it in sync in both directions — writes project into the section (credential first, then the section, because the section write is what wakes the adopt handler that resolves the credential by ref), and section changes are adopted back per provider.

The second idea is that the projection is lossy in one direction only: it carries a model row whole, so the fields pi-ai does not declare — a model's `output` modalities, its cost, its generation `url` — reach the section and come back on the next boot. The section's schemastery schema keeps keys it does not declare (dsh's pi-ai validator refuses only bad values of *declared* fields), which is what makes that possible; the row is minified only where pi-ai spells a field differently (`input` down to `text`/`image`, `effort` onto `reasoningEfforts`). What does stay memory-only is provider-level presentation — icon, category, website — which the projection never writes, so `adoptProfile` starts from the record already in memory and overlays the section, then re-appends the rows the projection drops (non-chat kinds). The effort round-trip is the same asymmetry: a declared `reasoningEfforts` dict (or `false`) maps back onto the schema's `effort` flag so re-projection is stable.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The store, the dsh settings/credential bridge, the merged view, CRUD, the `/models` probe, the models.dev catalog and its cache |
| [`src/section-profile.ts`](src/section-profile.ts) | The pure write-side projection: `chatRows`, `desiredProfile`, the pi-ai row/profile shapes, the credential-ref convention |
| [`src/presets.ts`](src/presets.ts) | The curated preset table, the curated model fallback lists, `getPreset`, `ROUTE_PRESET_ALIAS` |
| [`src/coding-plan.ts`](src/coding-plan.ts) | The eight coding-plan providers: detection, per-vendor response parsing, the Volcengine SigV4 signing, `getCodingPlanQuota` |
| [`src/balance.ts`](src/balance.ts) | The six balance vendors: detection, per-vendor response parsing, `getBalance` |
| [`src/usage-query.ts`](src/usage-query.ts) | The dispatcher — native coding-plan and balance queries vs. the provider's own script — and the usage-row shape |
| [`src/usage-script.ts`](src/usage-script.ts) | The script executor: variable substitution, URL validation, the worker + `node:vm` sandbox, result validation |
| [`src/balance.selfcheck.mts`](src/balance.selfcheck.mts) | `node:test` checks over the balance detection and parsers |
| [`src/coding-plan.selfcheck.mts`](src/coding-plan.selfcheck.mts) | `node:test` checks over the parsers and the Volcengine signature |
| [`src/usage-script.selfcheck.mts`](src/usage-script.selfcheck.mts) | `node:test` checks over substitution, the URL guards and result validation |

### The store and its durable home

`initProvidersBridge(getCtx)` takes one decision at boot: if `~/.lucky/providers.json` exists, it imports every provider into the section, projects it, and deletes the file (plus its `.bak`) — a one-time migration with no fallback read path left behind. Otherwise it adopts the section into memory. It then follows `settings/updated` for `llm-pi-ai`: keys that disappeared are dropped from the store, and a section row that differs from its own projection is adopted (a row whose projection matches is skipped, so the bridge does not fight its own writes). A separate handler refreshes the adapter-shipped snapshot on any *other* section change, and `llm/adapters-updated` refreshes it too.

Chat-capable row projection lives in `chatRows` (in `section-profile.js`): text input and text output only, `input` reduced to `text`/`image`, the row written whole (`output`/`cost`/`url` ride into the section), and an effort declaration attached — the shared level dict where the protocol's effort vocabulary is protocol-level (Responses `reasoning.effort`, Anthropic adaptive `effort`), `false` on the schema opt-out, and *nothing* on a local openai-completions endpoint (pi-ai ships no capability for those gateways, so "no claim" is the honest answer). `EFFORT_LEVELS` maps `off` to a null wire value — pi-ai reads an absent entry as "supported, send nothing".

`maxTokens` is the one filled capacity the projection withholds: dsh reads a declared `maxTokens` as that model's per-request default and sends it on every call, while a value it inherits (its catalog, then the route's `defaultMaxTokens`) stays a capability and is never sent. The 256,000 lucky fills is neither the model's real cap nor anyone's choice, so it is left to dsh — declaring it asked zhipu's coding endpoint (cap 131,072) for an output budget it refused, turning every turn into `400 INVALID_REQUEST`. A real cap — the catalog's, or one a person set — is still declared.

Because the declaration is a dict written into the section, drift is possible: the boot also runs a one-time heal that rewrites rows whose stored declaration is missing or stale, and leaves correct rows untouched. `effortsKey` gives an order-proof equality form, since dict key order carries no meaning.

### The merged view

`getEffectiveProviders()` reads `config.json`'s `models.providers` as seeds, overlays the store, then adds the adapter-shipped snapshot for ids nothing shadows. Two passes finish the job: a brand fallback (`getPreset(name)` art for a row that reached the view without an icon — the settings bridge carries no icon fields), then per-row capacity fill and api aliasing. Model-level merge follows ids: a store model overrides the same-id seed model field-by-field, and a store row with no models at all keeps the seed's list.

The adapter-shipped rows (`refreshDshDefaults`) are a snapshot, not a live read, because the merged view is synchronous for every consumer: registered routes come from the llm registry, the route's profile from the settings section named by its configurable-provider entry (walking `settingsPath`), its key from the credential store, and only presentation (art, homepage, category) from the curated preset. A snapshot that did not change does not bump the version.

### Catalog access

`fetchCatalog` takes `modelsdev | openai | anthropic` and normalizes either shape into a provider→models map; the `/v1/models`-style adapters carry ids only, so their entries have no pricing or window fields and the user fills them in. `fetchCatalogCached` keys one entry per `adapter:baseUrl` with `CATALOG_TTL_MS` (1 hour) and single-flight, because models.dev's dump is megabytes; a failed fetch is never cached. `catalogDetail` answers from the curated table for the `presets` adapter (no network) and from the cached dump otherwise, preferring the first absolute URL among each provider's doc/docs, website, and icon/logo fields.

### Usage queries and the script sandbox

The dispatcher is two native branches plus the script: `token_plan` goes to the coding-plan query (which reads the script's credential overrides when they are set), `balance` to the balance query (which reads the provider's own key — the modal hides the override fields for that template, matching cc-switch), and everything else runs the provider's script. Script values override the provider's own when non-empty, and the base URL is trimmed of its trailing slash so `{{baseUrl}}/path` never doubles it. The executor substitutes `{{apiKey}}` / `{{baseUrl}}` / `{{accessToken}}` / `{{userId}}` host-side — the placeholders never appear in a script that could exfiltrate them — then runs one worker per phase (`request`, then `response`). The worker source is a string, so the executor ships as one file with no build artefact beside it. A Chinese-language error string reaches the user verbatim for a rejected URL or a bad script result; those messages are the UI's contract.

The Volcengine path is a control-plane OpenAPI call signed with the account's AccessKey pair, and the signature deviates from standard SigV4 in three ways that must not be normalized away: an unsorted canonical-header list, an `HMAC-SHA256` algorithm string without the `AWS4` prefix, and a credential scope ending in `request`. The canonical query string is used verbatim for both the signature and the URL so the two cannot drift. Agent Plan is probed first and Coding Plan second, and a non-positive quota means "not subscribed" — which is how the fall-through is detected. `AFPDaily` is deliberately skipped, matching the vendor console.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Providers domain](../README.md) — how this package sits beside the TTS, usage and Live2D domains.
- [`api/routes/core/provider.ts`](../../api/server/src/routes/core/provider.ts) — the HTTP surface: list, catalog, catalog detail, sources, search, presets, CRUD, `/usage`, `/usage/test`, `/default`.
- [`api/routes/core/model.ts`](../../api/server/src/routes/core/model.ts) — `GET /api/v1/models`, served off the merged view and versioned by `providersVersion()`.
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts) — `Provider` / `Model` / `UsageScript` schemas, `TEMPLATE_TYPES`, `CODING_PLAN_PROVIDERS`, `PROVIDER_CATEGORIES`, `PROVIDER_API_KEY_FIELDS`.
- [`registry/index.ts`](../../registry/registry/src/index.ts) — the registry sources (`presets`, `modelsdev`, `openai`, `anthropic`) a catalog route resolves against.
- [`dsh/core/loop.ts`](../../dsh/core/src/loop.ts) — the consumer that resolves a model per session and writes the usage row.
- [`usage/usage/README.md`](../../usage/usage/README.md) — the ledger that stores what a resolved model costs.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. The model rows and credentials this package exposes are what dsh's llm adapter resolves at call time; the package itself adds no prompt, message, tool or model call.

#### KV Cache effect

None — nothing here reaches a request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when a provider row, a catalog browse or a quota query is a poor fit. They are current package constraints, not a task backlog.

- **The projection only carries chat rows** — pi-ai accepts text/image modalities, so a non-chat model row (tts / image / video / embedding) is never declarable in the section and exists only in the in-memory store. A cold boot rebuilds the store from the section, which is the only durable home there is.
- **`config.json`'s provider seed is dead weight** — nothing writes `models.providers` any more, and a seed row of the same id keeps an adapter-shipped route from appearing at all, since the snapshot only fills ids nothing else owns.
- **Two writers, one section** — a Models-page edit and a programmatic write both land in the store; the bridge skips adoption when a row already matches its projection, but a change made between a write and its projection can be adopted away.
- **Preset ids are lucky's, not upstream's** — the table deliberately keeps lucky's ids and icon names so a rename upstream never orphans a config, which means a blind re-sync from upstream would break the art or the id.
- **Zhipu Team is undetectable by URL** — it shares the personal plan's base URL and must be named explicitly (`codingPlanProvider: 'zhipu_team'`) with an organization and project id, or the query refuses with `not_found`.
- **Only eight coding plans are known** — `detectCodingPlanProvider` is an ordered substring scan; any other host answers `Unknown coding plan provider`, and a provider whose plan endpoint moves needs a rule here, not a config.
- **Catalog caching is per process and never invalidated** — one hour TTL per `adapter:baseUrl` with no public invalidation call, so a corrected upstream dump is only visible after the entry expires or the process restarts.
- **The package is subpath-only** — its manifest exports `./*.js` subpaths and no root entry, so a bare `@lucky/providers` import fails instead of silently resolving to nothing.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code.

- The module header in `providers.ts` still says the models.dev catalog is "fetched fresh per request — no cache"; `fetchCatalogCached` (1 h TTL, single-flight) is what the routes actually use, and the header is stale.
- The projection is the fragile half: a new model field has to travel through `chatRows` and come back in `adoptProfile`, not only exist in lucky's own schema — a field the projection skips is lost on the next cold boot, with nothing to notice it. Provider-level fields the projection never writes (icon/category/website) are still re-attached from memory at adoption.
- The `effort` round-trip and its one-time heal exist to keep the stored declaration and the projection in step; a change to `EFFORT_LEVELS` or to `effortDeclaration` should come with a look at whether the heal still converges.

</details>
