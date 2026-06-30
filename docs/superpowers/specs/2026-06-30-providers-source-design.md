# Providers Source Panel — Design

## Purpose
Replace hand-edited `~/.lucky/config.json` provider list with a UI panel.
Two add paths: catalog browse (models.dev) and manual (cc-switch style).
Both LLM and TTS engines flow through the same form, same store.

## Architecture
Approach A: read-time merge via accessor.

- `loadConfig()` unchanged — reads `config.json` only, schema unchanged.
- New `getEffectiveProviders()` in `src/services/providers.ts` returns
  `config.models.providers ∪ providers.json`. providers.json wins on conflict.
- Four call sites switch to the new accessor: `createLLM` (`agents/index.ts`),
  `getModelConfig` / `getProviderConfig` (`config/index.ts`),
  `/api/v1/models` route.

## New files

### `src/services/providers.ts`
- `loadLocalStore()` — read `~/.lucky/providers.json` (missing → `{}`,
  corrupt → log warning, treat as `{}`, do NOT overwrite).
- `getEffectiveProviders()` — merge view (cached, invalidated on
  providers.json file change).
- `getEffectiveProvider(name)` / `getEffectiveModelConfig(id)` — single lookups.
- `addProvider(spec)` / `updateProvider(name, spec)` / `deleteProvider(name)` —
  validate via zod, write `providers.json` atomically, invalidate cache.
- `fetchCatalog()` — `GET https://models.dev/api.json`, no cache.
- `searchCatalog(query, catalog)` — local case-insensitive filter.
- Protocol inference table (hardcoded, 5 rows):
  ```
  anthropic   → "anthropic-messages"
  ollama      → "ollama"
  openai      → "openai"
  google      → "openai"
  <default>   → "openai"
  ```

### `src/api/routes/providers.ts`
- `GET /` — list effective providers + per-provider source flag
  (`"seed"` from config.json / `"local"` from providers.json).
- `GET /catalog?q=` — fetch models.dev + filter.
- `POST /` — add (body validated as ProviderSchema).
- `PUT /:name` — update.
- `DELETE /:name` — remove.
- `POST /:name/default` — set `defaults.model.primary` to `"<name>/<modelId>"`.

## Schema change
`ProviderSchema` gains optional `displayName?: string`. Existing `icon?` covers
the icon field. No other schema changes.

## On-disk layout
```
~/.lucky/providers.json
{
  "providers": {
    "<name>": { ...ProviderSchema }
  }
}
```
Same `models: array` shape as config.json for trivial merge.

## Hot-reload
providers.json has its own `watchFile` in `providers.ts` (parallel to
config.json's existing watcher). Invalidates the in-memory store cache,
next accessor call re-reads.

## Catalog add path
1. User clicks "Browse Catalog".
2. Frontend calls `GET /api/v1/providers/catalog`.
3. Backend fetches models.dev (no cache), filters by `q` if any, returns.
4. User picks a model row → opens Add form pre-filled with:
   baseUrl (`provider.api`), api (inference table), model.{id, name, input,
   cost, contextWindow, maxTokens}. Empty: apiKey, displayName, icon.

## Manual add path
"Add Custom" button → same form, all fields empty. User types name,
baseUrl, api protocol selector (openai / anthropic-messages / ollama),
apiKey, icon (file picker), one or more model rows.

## TTS handling
- Add form has `input` selector: `text` (LLM) | `tts` (TTS engine).
- TTS entries: `input: ["tts"]`, `url` required, no cost/window/maxTokens.
- LLM entries: `input: ["text"]`, cost/window/maxTokens optional.
- TTS route engine list re-points to effective providers filtered by
  `input: ["tts"]`. TTS UI swaps its existing engine form for the unified
  form (same visual language as LLM panel).

## Default model after add
"Set as default model" toggle on the form (default unchecked). On submit,
if checked, also update `defaults.model.primary` to `"<name>/<modelId>"`.

## Co-existence with config.json
- `config.json.providers` = read-only seed for the panel.
- `~/.lucky/providers.json` = user-managed, panel full CRUD here.
- Merge: providers.json wins on provider-name conflict. Per-model merge
  on the models array — same provider + same model id → providers.json
  version wins.
- Panel shows a "Locked" badge for entries sourced from config.json;
  edit/delete buttons disabled on those rows.

## Error handling
- providers.json corrupt → log warning, treat as `{}`, do NOT overwrite.
- models.dev fetch fail (4xx/5xx/network) → return
  `{ results: [], error: "..." }`, panel shows
  "Catalog unavailable, use Add Custom instead".
- Schema validation fail on add/update → 400 with zod issues, do NOT write.

## Testing
No test runner in repo (per CLAUDE.md). Manual verification:
- `npm run typecheck` clean.
- Add from catalog → providers.json written → effective view contains it.
- Add custom → same path.
- Edit/delete round-trips.
- Catalog fetch 4xx/5xx → graceful error in response.
- providers.json corrupt → graceful fallback to empty store.
- LLM `createLLM()` picks up provider from providers.json.
- TTS engine selection picks up from providers.json.