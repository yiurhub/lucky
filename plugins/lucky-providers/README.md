---
description: "dsh adapter for lucky's engine-neutral provider seam: projects dsh's llm-pi-ai settings profiles, credential store and registered llm routes as AgentProvidersService (ctx.providers); owns no store of its own."
kind: "package-reference"
---

# @lucky/dsh-providers

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-providers` is the dsh implementation of `AgentProvidersService`. dsh already owns the durable provider facts: the web profile's `@deepseek-ai/dsh-llm-pi-ai` row stores one profile per route in its settings section, keys live in the credential store under conventional refs, and the llm registry registers the adapter-shipped routes (`deepseek-official`, for one). This plugin publishes that state as `ctx.providers` and writes edits back through the same seams — credential first, then the section — so lucky's console (and any future engine adapter's consumers) reads and writes one engine-neutral shape. It owns no store of its own.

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

The bundle patch mounts it as the `lucky-providers` row; nothing else is required. It waits for the llm registry and the config services (`inject: ['llm', 'settings', 'credentials']`) and provides `ctx.providers`.

| Method | dsh operation |
|---|---|
| `list()` | the pi-ai section's configured profiles (models + credential-resolved keys) plus `ctx.llm.listProviders()` / `listConfigurableProviders()` / `listModels()` for routes the section does not configure; shipped rows are `readOnly: true` |
| `add(row)` / `update(id, row)` | writes the credential through `setStoredCredential`, then `ctx.settings.mutate` on the pi-ai row's namespace at `providers.<id>`; also maintains lucky's sidecar for the rows the section cannot carry |
| `remove(id)` | the same write with an empty profile: the section row is unset and the conventional ref keeps the `unused` placeholder, exactly as today's delete |
| `setApiKey(id, value)` | writes only the credential under `deriveKeyRef(id)` |
| `watch(listener)` | fans out `settings/document-updated` (pi-ai namespace only), `llm/adapters-updated` and `credentials/record-updated`; each re-reads `list()` and notifies |

The settings namespace is the adapter's fixed `llm-pi-ai` constant (`@deepseek-ai/dsh-llm-pi-ai` registers it itself); a profile row's own id is a composition detail and is not the settings key.

### When to choose it

Use it whenever dsh is the connected agent — the default. A different agent adapter implements the same `AgentProvidersService` and no console code changes.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

- **dsh owns the durable facts.** No provider store is created here. Profiles live in the pi-ai section (what the stock Models page edits), keys in the credential store, and the adapter-shipped routes in the llm registry; the plugin only projects them.
- **The projection is one-way and testable without a host.** `section-profile.ts` turns a lucky-shaped provider into the section's pi-ai profile (model rows travel whole, `input` reduced to `text`/`image`, `effort` onto `reasoningEfforts`) and pins the round trip in `section-profile.selfcheck.mts`.
- **The sidecar covers the section's blind spot.** pi-ai carries chat rows only, so non-chat models (tts / image / video / embedding), a provider whose models are all non-chat, and provider-level art live in `~/.lucky/provider-models.json`. The plugin writes that file; `@lucky/providers` reads it as a merge source. The write happens before the section write so the adoption the section write triggers already sees those rows.
- **One boot re-heals the projection.** Profiles whose stored `reasoningEfforts` declaration no longer matches the projection are rewritten, and a profile that names no credential ref gets the non-empty `unused` placeholder pi-ai requires at call time. Correct rows are untouched.
- **Structural service faces.** The plugin reads `ctx.get('llm' | 'settings' | 'credentials')` through small local interfaces, so it stays independent of the dsh package versions it runs under.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) — the `AgentProvidersService` contract this implements.
- [`@lucky/providers`](../../packages/providers/providers/README.md) — the console-side snapshot, merged view and CRUD that consume this seam.
- [`@lucky/dsh-mcp`](../lucky-mcp/src/index.ts) — the sibling adapter for the MCP seam, same shape.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly: the projected profiles and keys are what the pi-ai adapter resolves at call time. This plugin adds no tool and no prompt text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The section must be the adapter's.** The plugin writes the fixed `llm-pi-ai` namespace; a deployment that renames the settings namespace in dsh needs the same constant here.
- **Section writes are best-effort.** A rejected section write is logged and the key still lands; the next boot re-reads whatever the section carries.
- **Shipped routes are read-only.** They exist in no store, so the console cannot edit or delete them; a configured profile of the same id shadows one.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The projection in `section-profile.ts` is the fragile half: a new model field has to travel through `chatRows` and come back through `list()`'s model projection, not only exist in lucky's own schema — a field the projection skips is lost on the next cold boot. `EFFORT_LEVELS` / `effortDeclaration` changes should come with a look at whether the boot heal still converges.

</details>
