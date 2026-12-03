---
description: "The config contract for lucky: the Zod schemas every surface validates against, the default document, the ~/.lucky paths, and the store that loads, watches and hot-reloads config.json."
kind: "package-reference"
---

# @lucky/settings

English | [中文](README.zh.md)

## Summary

`@lucky/settings` is where a lucky config shape is declared once. It hands the backend, the Electron client and the dsh plugins the same Zod schema (`LuckyConfigSchema` and the row schemas it is built from), the same default document (`createDefaultConfig()`), the same `~/.lucky` paths, and the same loaded singleton — together with the engine that migrates, merges, validates, expands `${VAR}`, caches by mtime plus env snapshot, self-heals from a corrupt file, and writes back atomically. Use it in any module that reads or writes user configuration. It is a library, not a plugin: it registers no ctx service, exposes no route, and mounts nothing into a composition.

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
import { CONFIG_VERSION } from '@lucky/settings';
import { loadConfig, writeConfig, getSessionPersona } from '@lucky/settings/store.js';

const cfg = loadConfig();          // ~/.lucky/config.json, migrated + merged + validated + expanded
cfg.api.port = 14521;
writeConfig(cfg);                  // stripped, env-ref-preserving, atomic
```

### When to choose it

Reach for this package whenever a module needs the user's configuration, the path it lives at, or a type for one of its rows — a route, a plugin, the desktop main process. Do not reach for it as a general store: permission state is dsh's own (`permission-presets` + its `permission` settings namespace), and per-session runtime state belongs to dsh's session log, not to `config.json`. The module that owns a *service* over these values (the provider store, the persona loader, the knowledge base) lives in its own package and imports this one for the schema, the defaults and the path.

### Mount and configure

There is no composition row — the package is imported by name. What it owns is `~/.lucky/config.json` (seeded complete on first run, snapshotted as `config.json.corrupt.<timestamp>.bak` if it ever fails to load), with secrets kept beside it in `~/.lucky/.env`.

| Section | Holds |
|---|---|
| `models.providers` | The provider map: base URL, key, API protocol, category, and each provider's model rows with their modality, cost and limits |
| `api.port` | The backend HTTP port |
| `defaults` | The TTS block (`primary`, plus the voice registry and each engine's voice and request-body template) and the working directory a new session starts in. No model key — the global default model is dsh's own (`ctx.agentDefaultModel`), and lucky keeps no copy |
| `compaction` | The token budget, summary cap, trigger threshold, blob externalisation size, cooldown and anti-thrash trips |
| `personas`, `sessionMeta`, `providerUsage` | The per-session bindings the session log cannot carry: persona id, conversation-list UI state, and a provider's coding-plan usage query |

External MCP servers are **not** lucky config: they live in the connected agent's own settings (dsh's `mcp-manager` profile entry). `McpServerSchema`/`McpServerSpec` remain here as the registry preview shape.

### What @lucky/settings gives you

- **The schemas** (`schemas.ts`) — `LuckyConfigSchema` plus the pieces it is composed of: `ModelSchema`, `ProviderSchema`, `ProvidersRecordSchema`, `PersonaSchema`, `McpServerSchema`, `UsageScriptSchema`, `ProviderMetaSchema`, and their inferred types `LuckyConfig`, `Model`, `Provider`, `Persona`, `PersonaCard`, `McpServerSpec`, `UsageScript`, `ProviderMeta`, `ClickAction`, `Live2DConfig`, `ExpressionRegistry`. The shared vocabularies ride along as constants: `PROVIDER_CATEGORIES`, `PROVIDER_API_KEY_FIELDS`, `CODING_PLAN_PROVIDERS`, `TEMPLATE_TYPES`, `NATIVE_USAGE_TEMPLATES`, `USAGE_SCRIPT_DEFAULTS`.
- **The defaults** (`defaults.ts`) — `createDefaultConfig()`, a factory returning a fresh mutable document, and `CONFIG_VERSION`.
- **The loaded document** (`store.ts`) — the live `config` singleton (reassigned in place by `loadConfig`), `loadConfig`, `reloadConfig`, `writeConfig`, `onConfigChange`, `ensureLuckyDir`, and the small derivations `getApiPort`, `getDefaultCwd`, `getSessionPersona`.
- **The engine** (`engine.ts`) — the pure transformations the loader is built from (`deepMerge`, `expandEnvVars`, `envRefSnapshot`, `explicitConfigPaths`, `stripDefaultValues`, `preserveEnvRefTemplates`, `cfgGet`, `coerceConfigVersion`, `deepEqual`), plus the two I/O primitives `atomicWriteJson` and `backupCorruptConfig`.
- **The env loader** (`env.ts`) — `loadDotenv` / `loadEnv` / `parseEnvValue` / `invalidateEnvCache` / `getEnvPath` for `~/.lucky/.env`.
- **The migrations** (`migrations.ts`) — the `Migration` shape, the ordered `MIGRATIONS` list and `runMigrations`.

### Observable success and failures

A first run with no `config.json` seeds a complete default document, so a new user sees every option rather than an empty file. Afterwards `loadConfig()` reads the file, runs migrations, deep-merges it over the defaults, validates with Zod, expands `${VAR}` against `process.env`, and caches the result against the file's mtime+size and a snapshot of every referenced env variable — a second call in the same process returns the cached singleton without touching the disk.

A file that does not parse or validate is copied to `config.json.corrupt.<YYYYMMDDHHMMSS>.bak`, logged once per signature, and never overwritten: the process keeps serving its last-known-good document, or freshly built defaults on a cold start. A save against an unparseable file throws instead of writing. Because a successful save strips keys whose values still equal the defaults, the file on disk stays a record of the user's overrides, not a dump of the current state; `configVersion` is always kept, and an expanded `${VAR}` value is swapped back to its template before writing, so plaintext secrets never land in the file. When the file changes on disk, a 2-second `watchFile` poll reloads it, calls every `onConfigChange` listener, and dispatches `config:changed` on the bus.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

Two decisions shape the package. First, **defaults provide and Zod validates** — `schemas.ts` is a pure validator and type source with no `.default()` fallbacks, and `createDefaultConfig()` is the one place a default value is written; the loader composes them. Second, the module is a **singleton with a cache**, not a service: `config` is a reassignable `let` that plugins read live, and the loader is a pure pipeline over `engine.ts` helpers so the interesting logic is testable without a filesystem.

Load: defaults → migrate → deep-merge → validate → `${VAR}` expand → mtime + env-snapshot cache → last-known-good fallback.
Save: preserve `${VAR}` templates → strip default-valued keys → atomic write.

The env snapshot exists because mtime and size cannot see a change that matters: a late `.env` load or an in-process key rotation leaves the file byte-identical while its `${VAR}` references would resolve differently, so the cache key includes the referenced variables' current values.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Barrel — the browser-safe contract: the schemas and the defaults. The node-side half (`store`, `engine`, `env`, `migrations`) is importable by subpath only |
| [`src/schemas.ts`](src/schemas.ts) | Every Zod schema and inferred type: model, provider, usage script, persona, Live2D config, MCP servers, the top-level config |
| [`src/defaults.ts`](src/defaults.ts) | `CONFIG_VERSION` and the `createDefaultConfig()` factory — the only source of default values |
| [`src/store.ts`](src/store.ts) | The loaded singleton, the load and save pipelines, the `watchFile` hot-reload, the corrupt-file recovery, and the small config derivations |
| [`src/engine.ts`](src/engine.ts) | Pure config transformations (merge, expand, env snapshot, explicit paths, default strip, env-ref restore, `cfgGet`, version coercion) plus `atomicWriteJson` and `backupCorruptConfig` |
| [`src/env.ts`](src/env.ts) | `~/.lucky/.env` parsing and shell-wins population of `process.env` |
| [`src/migrations.ts`](src/migrations.ts) | The ordered migration registry and `runMigrations` |

### Load and save

`loadConfig` short-circuits on a cached signature, seeds a full file when none exists, and otherwise parses, migrates, merges, validates and expands — committing the validated (pre-expansion) tree as the env-snapshot source so the `${VAR}` templates are still visible. Both failure points funnel into `recoverFromParseFailure`, which backs the file up, warns once per signature, and serves the last-known-good or defaults without writing.

`writeConfig` needs a readable raw file to do its job: it builds the preserve set from the paths the raw file explicitly carries, restores `${VAR}` templates where the value still matches (current, loaded-expanded, or re-expanded), strips the rest, stamps the version, and writes through `atomicWriteJson` — temp file, fsync, rename with backoff on transient Windows `EPERM`/`EBUSY`, falling back to a copy-over so a locked destination is never unlinked. The in-memory signature is dropped so the next load re-reads the new bytes.

### Migration policy

`runMigrations` applies every step whose `version` exceeds the file's stored `configVersion`, then stamps the current version. The version is coerced defensively (boolean, garbage or missing becomes 0), so a corrupted version field re-runs all steps harmlessly rather than skipping them; a step that throws is skipped, not fatal. Shipped steps are never edited — a new step is appended with a fresh version.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [settings/ family](../README.md) — where this package sits in its domain.
- [Permissions package](../../permissions/permissions/README.md) — the approval-rule store, which deliberately lives outside `config.json`.
- [home-paths package](../../util/home-paths/README.md) — the one derivation of `~/.lucky`, owned there rather than re-exported here.
- [Events package](../../util/events/README.md) — the bus `config:changed` is dispatched on.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. Config values reach a prompt only through the plugin rows that read them (the persona card, the memory notes, the knowledge base).

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when this package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **Zod validates, it does not provide** — parsing raw JSON with `LuckyConfigSchema` yields errors, not defaults; defaults exist only after `createDefaultConfig()` and the deep merge. A consumer that validates a partial object on its own gets none of them.
- **Hot reload is a 2-second poll, not an event** — `watchFile` on `config.json` sees a change only through mtime+size, and the env-snapshot check covers `${VAR}` drift; a rewrite that preserves both goes unseen until the next save or restart.
- **Unmodeled keys round-trip unvalidated** — provider rows and their `meta` are `.passthrough()`, so unknown or misspelled keys survive a load/save cycle instead of failing validation. That protects user data, and it also means a typo in those subtrees is silent.
- **Only explicit raw paths are preserved** — the strip pass keeps the paths the file already carried; a key that is absent from the file and equal to its default is written away (the next load supplies the default again).
- **A skipped migration step leaves the version stamped** — a step that throws is swallowed, and `runMigrations` still writes the current version, so a partial migration is not retried on the next load.
- **One document per process** — `config` is a module-level singleton; two modules in different processes, or a second copy of this package, each hold their own loaded document and reconcile only through the file.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This package is an architecture port of hermes' `config.py`: the pipelines, the env-ref preservation and the default strip keep the same shape, and the comments name the source function for each. Defaults used to be scattered across Zod `.default()` calls; they were hoisted into `createDefaultConfig()` so that "provide" and "validate" are separable, and the old bug where every load rewrote the user's file with merged defaults is why the loader now never writes back except the first-run seed.

</details>
