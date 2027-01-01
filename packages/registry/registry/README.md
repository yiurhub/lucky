---
description: "The pluggable install sources behind lucky's settings search: skills, MCP servers and provider presets behind one search contract, with user overrides in ~/.lucky/registries.json."
kind: "package-reference"
---

# @lucky/registry

English | [中文](README.zh.md)

## Summary

`@lucky/registry` gives the settings window one search across every place a skill, an MCP server or a provider preset can come from. It ships a fixed list of built-in sources, lets the user disable them and add their own in `~/.lucky/registries.json`, fans a query out to the sources of one kind in parallel, and returns a deduplicated, trust-ranked hit list. Each source names an adapter that knows how to talk to it; the adapters themselves live elsewhere — skill adapters in `@lucky/skill`, the MCP and provider ones in this package — and installing a hit is deliberately not centralized: a skill installs through the skill module, an MCP server through the MCP route. The package is a search router plus its configuration, nothing more.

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

```ts
import { search, effectiveSources, listManageableSources, setManageableSources } from '@lucky/registry';

const { results, errors } = await search('skill', 'pdf');   // every enabled skill source, deduped
const sources = await effectiveSources('mcp');              // enabled built-ins + custom entries
const rows = await listManageableSources();                 // the manage-sources UI, both shapes side by side
```

### When to choose it

Use it wherever a query should span more than one source, or where the user's source list matters: the registry, skill and MCP routes, the provider presets search, and the skill module's install-by-name path. Reach for a single adapter directly when you already know the source. Do not look for the download here — the package resolves *where* something is, never *how* to write it to disk.

### Mount and configure

Nothing to mount; the sources are configured through the file the package owns, `~/.lucky/registries.json`:

```json
{
  "disabled": ["lobehub"],
  "custom": [{ "id": "my-hub", "kind": "skill", "name": "My hub", "baseUrl": "https://skills.example.com", "adapter": "skillsh" }]
}
```

| Field | Meaning |
|---|---|
| `disabled` | Built-in source ids the user turned off |
| `custom` | User-added sources — `id` and `baseUrl` are required, `adapter` defaults per kind, `enabled: false` persists a disabled custom source |

Built-in definitions are never persisted, so a source shipped in code always keeps its current `name` and `baseUrl`; a custom entry with the same `id` overrides nothing but sits alongside it in the effective list. `setManageableSources` reconciles the file from the UI's rows: built-ins only contribute their enabled flag, custom entries are stored without the `builtin` field (forced `false` on read) and keep `enabled: false` when the user turns them off (an absent flag reads as on), and `effectiveSources` leaves disabled customs out just like disabled built-ins.

### What @lucky/registry gives you

- **Search** — `search(kind, q)` returns `{ results, errors }`: every enabled source of that kind queried in parallel, deduplicated by `identifier`, higher trust rank winning.
- **Source resolution** — `effectiveSources(kind)` (what a search will actually query), `sourceBaseUrl(registryId?)` (the base URL a hub id resolves to, defaulting to the first built-in), and `resolveSkillAdapter(src)` (the skill adapter a custom source selected).
- **Source management** — `listManageableSources()` and `setManageableSources(rows)` for the settings window.
- **The catalogs** — `BUILTIN_SOURCES` (seven skill, two MCP and one provider source), `BUILTIN_MCP_ENTRIES` (the curated MCP servers shipped inline), and `ADAPTER_CATALOG`, the static adapter directory the UI renders its adapter picker from so the frontend list cannot drift from what the code supports.
- **The contracts** — `RegistrySource`, `RegistryHit`, `AdapterMeta`, `McpServerDetail`, `SearchOutcome`, `SearchSourceError`, `RegistryKind`, `McpAdapter`, `AnyAdapter`, and `TRUST_RANK`.
- **MCP detail** — `mcpOfficialDetail(src, id)` and `mcpCatalogDetail(id)` map a server onto the preview face; install writes through the MCP route into the agent layer, never into lucky's own config.

### Observable success and failures

A search with no enabled source returns an empty result set and no errors. A source that throws contributes nothing and appends a `{ registryId, source, message }` entry to `errors`; a source that stalls past its 15-second budget is aborted and appends the same entry with `timeout: true`, so callers can show per-source partial failures without dropping the other sources' hits. MCP results are filtered and ranked across sources: every query token must appear in the hit's name/id or in the description (short tokens must match a word prefix), exact and prefix name matches outrank name substrings, name matches outrank description-only hits, and higher trust breaks ties. Two hits with the same `identifier` collapse into the higher-trust one — `builtin` beats `trusted`, `trusted` beats `community`. Each MCP hit that resolved a connection spec carries it (`spec` + a `transport` label) and is installable; a hit with no resolvable remote or stdio package arrives without a spec, which is how the UI knows to hide its install button.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The package separates three things cheaply. A **source** is a row of configuration (id, kind, baseUrl, enabled, adapter). An **adapter** is the code that talks to it, selected by that row. And the **overrides** are a two-key file on disk. Everything else follows: search is a fan-out over sources, a new adapter is one entry in `ADAPTER_CATALOG` plus its implementation, and the UI's source list is derived rather than stored.

The default adapter per kind is applied at query time (`skillsh` for skills, `official` for MCP, `presets` for providers), so a source row without an adapter is still usable. Provider adapters beyond `presets` plug in through `registerRegistryAdapter`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Built-in sources, the adapter catalog, the curated MCP entries, the disk overrides, the fan-out `search`, and the MCP detail/install helpers |
| — | No runtime invariant companion is published; the disk file is read on each call and the module holds no in-memory cache to cross-check. |

### Search

`search` loads the effective sources for the kind, maps each to its adapter, and runs them via `Promise.allSettled` with a per-source timeout race that aborts the built-in HTTP adapters, so one slow or broken source cannot hold the call. Results are merged into a map keyed by `identifier`, replaced only by a strictly higher trust rank, and returned with the collected per-source error entries. MCP results also pass through the local relevance filter/ranker before being returned.

| Adapter | Kind | Where it queries |
|---|---|---|
| `github`, `skillsh`, `claude-marketplace`, `clawhub`, `lobehub`, `well-known`, `url` | skill | Implementations in `@lucky/skill`, imported dynamically |
| `official` | mcp | `{baseUrl}/v0/servers` — `version=latest`, server-name substring search (at least 3 chars, sends the longest query token), filtered locally by every token across name/id/description, capped at three pages of 100 |
| `catalog` | mcp | In-memory scored filter over `BUILTIN_MCP_ENTRIES` (name/id plus description; source URLs are ignored) |
| `presets` | provider | In-memory search over the presets published by the registered provider source plugin (name + baseUrl + models); no fallback table ships in the core |
| `openai`, `anthropic` | provider | Catalog-only `/v1/models` adapters: the `providers.providerCatalog` RPC method fetches them with `fetchCatalogCached` and filters locally with `searchCatalog`; `search('provider', …)` rejects them unless a plugin registers an adapter through `registerRegistryAdapter` |

### MCP spec derivation

`specFromOfficial` turns a registry server into a connection spec, preferring a remote endpoint over a package, and skipping an `sse`-only remote because the dsh MCP client speaks Streamable HTTP only. For a stdio package the command is taken from the package's own transport, then its `runtimeHint`, then the runner the package host implies (`npm` → `npx`, `pypi` → `uvx`); a server whose runner cannot be resolved yields no spec rather than a name-only entry.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [registry/ family](../README.md) — where this package sits in its domain.
- [Settings package](../../settings/settings/README.md) — the home path and the `mcpServers` map an install writes into.
- [Util core package](../../util/core/README.md) — the logger this package reports source failures through.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. A registry hit reaches the model only after it is installed, as a skill in the catalog or as an `mcp__<server>__<tool>` row.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the router is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **Provider search and the model catalog remain two paths** — `search('provider', …)` answers from the `presets` adapter (plugin-registered data, built-in fallback) plus plugin-registered adapters; a custom `openai` / `anthropic` source has no searchable index and is read by the `providers.providerCatalog` RPC method with `fetchCatalogCached` and `searchCatalog` instead. Future provider sources extend search through `registerRegistryAdapter`, not this package's source table.
- **No result cache** — every call re-queries every enabled source with a 15-second per-source budget; a slow or rate-limited source is paid for on each search, and there is no last-good list to fall back on.
- **Failures are reported, not retried** — a source that errors or times out contributes a per-source `SearchSourceError` (`timeout: true` on the deadline) and the caller still receives the other sources' hits; there is no automatic retry.
- **Trust is the only dedupe criterion** — among equal-trust duplicates the first source in configured order wins, and MCP relevance only ranks the already-deduplicated set.
- **Custom sources are unvalidated at write time** — `setManageableSources` drops a custom entry missing an `id` or `baseUrl` and forces `builtin: false`, but a nonsense `adapter` or an unreachable `baseUrl` is accepted and only shows up as a search error later.
- **Skill install is not here** — this package resolves a hit and its adapter; writing skill files and recording the install belongs to the skill module, and there is no shared install path for the three kinds.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The built-in set and the unified search are ports of hermes' source router (`skills_hub.py`); the trust rank, the per-source timeout and the dedupe rule keep that shape. `ADAPTER_CATALOG` exists because the settings window used to carry its own adapter list, which drifted from what the code could actually parse — the catalog is now the one place a new adapter is announced, and adding one means a row here, the adapter module, and the `SKILL_ADAPTERS` map entry for skills.

</details>
