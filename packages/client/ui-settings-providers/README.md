---
description: "The console page for managing LLM and TTS providers, model definitions, request-body and usage-query templates, and the global default model."
kind: "package-reference"
---

# @lucky/ui-settings-providers

English | [中文](README.zh.md)

## Summary

Manage the providers the agent and speech engines use, as cards grouped by capability. Pick the global default chat model or the active speech engine in one click, add providers manually or from the catalog, and edit endpoints, API key and auth field, models, costs, reasoning levels and request-body JSON presets. Discover available models from an endpoint, fill a provider from local cc-switch presets, and configure a per-provider usage query script with the same template validation.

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

The page is registered as the console's `providers` page (`order: 80`, icon `nav-models`) and mounts only in the console window. The header carries a filter, refresh, "Add manually" and "Browse catalog" (the shared hub search over provider catalog sources, with preview and pick). Each card lists the provider's models grouped by capability — chat, speech synthesis, image, video, audio and embeddings — and steps between groups with the controls under the brand icon. Chat model pills set the global default model (`provider/modelId`); TTS model pills set the active global speech engine. Image, video, audio and embedding rows are listed for reference only. A card with `source: 'local'` is editable by clicking it and deletable; seed providers are read-only and carry a default badge. When a usage script is enabled, a usage footer renders on the card and the gear opens its usage-query settings.

The add/edit modal validates two template editors through the shared `@lucky/util-core/template.js` engine. The request-body preset editor must hold a JSON object and every string leaf is checked as a template: `{{text}}`, `{{voice}}`, `{{speed}}`, `{{volume}}`, `{{pitch}}` and `{{model}}` are placeholders, while `\{{`, `\}}` and `\\` escape literals. The usage-query script editor checks its script with `{{apiKey}}`, `{{baseUrl}}`, `{{accessToken}}` and `{{userId}}` placeholders and the same escape rules. Unclosed placeholders and invalid names surface localized diagnostics with the JSON field path and a 1-based character position while editing, and block saving until fixed.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`providers-panel.tsx` reads `providers.listProviders` and `tts.engines`; default-model changes go through `providers.setDefaultProvider` (dsh's global default) and speech-engine promotion through `tts.updateEngine` with `setActive: true`, both refreshed from the list response. `provider-add-modal.tsx` handles custom, catalog (`catalogPick`) and edit modes in one form: models carry kind-derived input/output modalities, cost, context and output limits, a generation URL, streaming (`off` / `pcm` / `transcode`) with sample rate and channels for TTS, reasoning levels (`reasoningEfforts`) validated against the API protocol, and the JSON request-body preset. `discoverProviderModels` fills the candidate list from the endpoint with search and select-all; `provider-preset-selector.tsx` lists local cc-switch presets (search, original/name sort) and fills the whole form on pick. `template-support.ts` wraps `inspectPreset` and `validateTemplateTree` into `PresetInspection` with a field count and diagnostic, and `templateDiagnosticText` / `presetDiagnosticText` localize the position; the usage script modal calls `validateTemplate` on the script and blocks save when enabled and invalid. The API-format, category and auth-field option lists and their labels come from the provider source through `providers.providerFormConfig` (`useProviderFormConfig` in `form-config.ts`); with no source, they fall back to the store's contract ids. The API address and API key fields are clearable, and a clearable password field shows the clear and reveal controls side by side. The models strip reports its state through `ChannelStatusTag`, and a model's kind renders as a `Badge`.

`usage-query.ts` is the usage-query data layer following cc-switch's query semantics: `providerUsageConfig` returns the provider source's extracted templates, detector tables and display strings; the script modal seeds its script by saved value, coding-plan or balance detector on the base URL, or the general template; `useProviderUsage` runs the backend script with a bounded two-at-a-time fan-out, keeps the last good value for ten minutes on transient failures, drops it on deterministic failures (auth, 4xx), and only the row holding the default model polls on its `autoQueryInterval`.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Console page registration (`providers`, order 80) |
| [`src/providers-panel.tsx`](src/providers-panel.tsx) | Provider cards, default model and speech engine selection, catalog modal |
| [`src/providers/provider-add-modal.tsx`](src/providers/provider-add-modal.tsx) | Add/edit/catalog form, model discovery, preset and reasoning editors |
| [`src/providers/provider-preset-selector.tsx`](src/providers/provider-preset-selector.tsx) | cc-switch preset grid with search and sort |
| [`src/providers/form-config.ts`](src/providers/form-config.ts) | Form vocabulary query hook (`providerFormConfig`: wire formats, categories, auth slots) |
| [`src/providers/template-support.ts`](src/providers/template-support.ts) | Preset JSON/template inspection and localized diagnostics |
| [`src/providers/usage-query.ts`](src/providers/usage-query.ts) | Usage config cache, seeding, last-good policy, bounded fan-out |
| [`src/providers/usage-script-modal.tsx`](src/providers/usage-script-modal.tsx) | Per-provider usage-query editor and template validation |
| [`src/providers/usage-footer.tsx`](src/providers/usage-footer.tsx) | Usage readout rendered on a provider card |
| [`src/providers/locales.ts`](src/providers/locales.ts) | `providers` namespace messages (zh/en) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page mounts through.
- [@lucky/providers](../../providers/providers/README.md) — provider presets, catalog and usage extraction on the backend.
- [@lucky/settings](../../settings/settings/README.md) — config schema and hot-reloaded settings store.
- [@lucky/util-core](../../util/core/README.md) — the shared `{{name}}` template engine behind the editors.
- [@lucky/ui-settings-tools](../ui-settings-tools/README.md) — the shared hub search and source management used by the catalog.

-----

<a id="model-experience"></a>
## Model Experience

Directly: provider entries, model definitions, the global default model, request-body templates and reasoning levels determine which model answers a turn and how its request is shaped; TTS models define the speech engines available to personas.

#### KV Cache effect

Changing the default model or a model's request-body template changes the request route or payload, so prompt prefix reuse holds only while the model and its request shape stay unchanged.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Seed providers (`source: 'default'`) are read-only: their cards are not editable or removable, and only local providers can be edited or deleted.
- Only chat rows are selectable as the global default model and only TTS rows as the active speech engine; image, video, audio and embedding rows are informational.
- Provider presets, the add-provider form vocabulary and the usage-query configuration come from a locally installed cc-switch; without it the preset picker shows the custom fallback, the form falls back to the store's contract ids and the usage modal reports the missing configuration.
- Template validation diagnoses placeholder syntax only; it does not verify that a placeholder name is meaningful for the target template type.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
