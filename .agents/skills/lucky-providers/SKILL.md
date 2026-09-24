---
name: lucky-providers
description: Add, change or remove a model provider (its base URL, API key and models) and make one of its models the global default. Use when the user asks to add a provider or an API key, to see which providers or models exist, to find a provider or a model in the catalog, to switch the default model, or to check or configure a provider's quota.
---

# Providers

A provider is one row — a name you choose, the API it speaks, its base URL and
key, and the models that key can reach. `~/.lucky/config.json` seeds it; a row
written through this API is projected into dsh's settings store, and that
projection is what survives the next boot. **Only the chat half of a row
travels**: the provider needs at least one chat model (`text` in `input`, and
`output` starting with `text`) and an `api` pi-ai speaks (`openai_chat`,
`openai_responses`, `anthropic`) — its other model rows stay in memory with it.
A tts-, image-, video- or embedding-only host, or one whose `api` is outside
that set, is accepted and works until the restart, and is gone after it. The
models a session can run are the rows inside providers — there is no separate
catalog to register into. You address a provider by its name, which is the id
every route uses.

The key is config, not a secret the API hides: **the list route hands it back
in the clear** (`apiKey` on every row). Never quote a provider response into a
reply, a file or a message, and never print a key. Ask the user for one only
when you are writing it; read it back only to round-trip a `PUT`, which
replaces the whole row.

## Look before you write

```
# Every provider, with the live global default. `defaultModel` is dsh's own
# selection, not a lucky copy.
curl -sS http://127.0.0.1:14521/api/v1/providers

# The models a session can actually run — chat-capable rows only, so a
# tts/image-only entry never shows up here.
curl -sS http://127.0.0.1:14521/api/v1/models
```

The list answers `{providers, defaultModel}`. Each provider row carries `id`,
`displayName`, `baseUrl`, `api`, `apiKey`, `models[]` and a `source` (`seed` —
from `config.json`, read-only / `local` — the dsh settings store, editable /
`default` — a route dsh's own adapters ship). A model row is `id`, `name`,
`input[]` and whatever optional limits it declares. `/api/v1/models` answers
`{defaultModel, models}`, one row per chat-capable model as
`{id: "<provider>/<modelId>", provider, displayName, contextWindow, maxTokens}`
— that `<provider>/<modelId>` id is what the session-model route takes.

To find one you do not have yet:

```
curl -sS 'http://127.0.0.1:14521/api/v1/providers/search?q=<text>'
curl -sS http://127.0.0.1:14521/api/v1/providers/presets
curl -sS 'http://127.0.0.1:14521/api/v1/providers/catalog?q=<text>[&source=<id>&offset=0&limit=60]'
curl -sS 'http://127.0.0.1:14521/api/v1/providers/catalog/detail?provider=<id>[&model=<id>]'
curl -sS http://127.0.0.1:14521/api/v1/providers/sources
```

`presets` is the quick-fill table for the known hosts (id, base URL, the API it
speaks, its curated models); `search` fans out across every enabled source and
needs at least two characters; `catalog` is the same fan-out paginated
(`{results, total}`), its rows carrying the `api` a write needs and a `baseUrl`
that a models.dev-sourced row usually leaves **empty** — a write refuses an
empty one, so fill it in from the provider's own docs; `catalog/detail` is the
hub's preview of one provider or model; `sources`
is which catalogs are enabled, which is what `source=<id>` filters on.

## Add one

The name is a **query parameter** and the row is the body:

```
curl -sS -X POST 'http://127.0.0.1:14521/api/v1/providers?name=<name>' \
  -H 'Content-Type: application/json' \
  -d '{
        "baseUrl": "https://api.example.com/v1",
        "apiKey": "<the key the user gave you>",
        "api": "openai_chat",
        "displayName": "Example",
        "models": [{ "id": "example-large", "name": "Example Large", "input": ["text"] }]
      }'
```

- `baseUrl`, `apiKey`, `api` and `models` are all required — `apiKey` may be
  empty for a keyless local host (ollama, LM Studio), never omitted.
- `api` is the **wire protocol** id (`openai_chat`, `anthropic`, …) — it decides
  how the request is shaped, not who the vendor is.
- `models` needs at least one row, and every row needs `input` (`text`, `tts`,
  `image`, `audio`, `video`, `embedding`). A model without `text` in `input`
  will not be selectable as a chat model.
- `contextWindow`, `maxTokens` and a per-model `url` are optional. `cost`, when
  you send one, needs all four numbers (`input`, `output`, `cacheRead`,
  `cacheWrite`) — a catalog preview leaves the cache pair out, so a straight
  copy of one is a `400`.
- A recognised coding-plan host gets its quota query configured for you;
  anything you send in `meta.usage_script` wins over that.

`201` with `{ok: true, provider}` on success, `409` when the name is taken.

## Change or remove one

```
curl -sS -X PUT http://127.0.0.1:14521/api/v1/providers/<name> \
  -H 'Content-Type: application/json' -d '{ …the same body shape… }'

curl -sS -X DELETE http://127.0.0.1:14521/api/v1/providers/<name>
```

`PUT` replaces the row with what you send — the same body shape, all four
required fields included — so read it first and send back everything the user
did not ask you to change, the key you read back with it. An omitted usage
script is left alone rather than cleared.

**Deleting drops the key and every model row under it**, and any session still
bound to one of those models stops resolving. Confirm with the user first, and
say which models you are about to take away.

## The default model

```
curl -sS -X POST http://127.0.0.1:14521/api/v1/providers/<name>/default \
  -H 'Content-Type: application/json' -d '{"modelId":"<model id inside that provider>"}'
```

This is the **global** default: what a session runs when it has no model of its
own. It goes through dsh's own selection, so a pick made in dsh's interface and
a pick made here are the same value. A single session's own model is a
different thing — that is the console's session list, not this route.

## Quota

```
curl -sS http://127.0.0.1:14521/api/v1/providers/<name>/usage
```

An answer with `success: false` is the provider refusing, the account being out
of quota, **or no usage query being configured at all** (`用量查询未启用`, the
usual one) — still HTTP 200 — read the body. A `502` is the transport.

The query runs the provider's saved usage script. To see the one a provider
carries — a coding-plan host gets one configured when it is added — read the
row's `meta.usage_script` from the list; the two write routes are the console's:

```
# Try a script that has not been saved yet — it runs with the provider's own
# key and base URL unless the script you post carries its own
curl -sS -X POST http://127.0.0.1:14521/api/v1/providers/<name>/usage/test \
  -H 'Content-Type: application/json' -d '{ …the usage script… }'

# Persist one
curl -sS -X PUT http://127.0.0.1:14521/api/v1/providers/<name>/usage \
  -H 'Content-Type: application/json' -d '{ …the usage script… }'
```

## When something is wrong

- `400` — the body failed validation; the response carries the field list.
- `404` on `DELETE` / `default` / `usage` — no provider by that name. List them
  and use the exact one. A `default`-source row is listed but is not a store row,
  so its `DELETE` is a `404` too. `PUT` is the exception: it never refuses an
  unknown name, it **creates** that provider — a typo'd name quietly adds a row
  instead of failing, so read the list back when you meant to edit.
- `409` on `POST` — the name already exists; `PUT` to change it instead.
- A model the user expects is missing from `/api/v1/models` — either its row
  declares an `input` without `text`, or its provider is not in the list at all.
- A quota card that never loads — the provider carries no usage script (only a
  recognised coding-plan host gets one for free), or its answer came back
  `success: false`.
