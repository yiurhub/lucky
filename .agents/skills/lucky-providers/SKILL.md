---
name: lucky-providers
description: Add, change or remove a model provider (its base URL, API key and models) and make one of its models the global default. Use when the user asks to add a provider or an API key, to see which providers or models exist, to find a provider or a model in the catalog, to switch the default model, or to check or configure a provider's quota.
---

# Providers

A provider is one row — a name you choose, the API it speaks, its base URL and
key, and the models that key can reach. A row written through these methods is
projected into the connected agent's provider store (dsh's `llm-pi-ai` settings
section and credential store), and that projection is what survives the next
boot. **Only the chat half of a row goes into `llm-pi-ai`**: the provider needs
at least one chat model (`text` in `input`, and `output` starting with `text`)
and an `api` pi-ai speaks (`openai_chat`, `openai_responses`, `anthropic`,
`gemini_native`) for that projection. The rest of the row — non-chat models,
presentation facts and the usage query — rides the adapter's own `extras`
settings field, so a tts-, image-, video- or embedding-only host survives a
restart too. A chat-capable row whose `api` pi-ai cannot serve fails the write
loud rather than vanishing later. The models a session can run are the rows
inside providers — there is no separate catalog to register into. You address a
provider by its name, which is the id every method uses.

Each call is a provider-layer method RPC: `POST
http://127.0.0.1:14521/api/<namespace>/<method>` with the Typert wire envelope
`{"rpcId":"","payload":{"args":{"input":{...}}}}`. A successful answer is
`{"type":"server-response","rpcId":"","result":{"ok":true,"value":...}}`; a
refusal still answers HTTP 200, with `result.ok: false` and the reason in
`result.error.message`.

The key is config, not a secret the API hides: **the list method hands it back
in the clear** (`apiKey` on every row). Never quote a provider response into a
reply, a file or a message, and never print a key. Ask the user for one only
when you are writing it; read it back only to round-trip `providers.updateProvider`,
which replaces the whole row.

## Look before you write

```
# Every provider, with the live global default. `defaultModel` is dsh's own
# selection, not a lucky copy.
curl -sS -X POST http://127.0.0.1:14521/api/providers/listProviders \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{}}}}'

# The models a session can actually run — chat-capable rows only, so a
# tts/image-only entry never shows up here.
curl -sS -X POST http://127.0.0.1:14521/api/model/list \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{}}}}'
```

The list answers `result.value = {providers, defaultModel}`. Each provider row
carries `id`, `displayName`, `baseUrl`, `api`, `apiKey`, `models[]` and a
`source` (`local` — the engine's provider seam, editable / `default` — a route
dsh's own adapters ship, read-only); an icon is served from
`/media/providers/<source>/<slug>` through the row's `iconUrl`. A model row is
`id`, `name`, `input[]` and whatever optional limits it declares. `model.list`
answers `{defaultModel, models}`, one row per chat-capable model as
`{id: "<provider>/<modelId>", provider, displayName, contextWindow, maxTokens}`
— that `<provider>/<modelId>` id is what the session-model method takes.

To find one you do not have yet:

```
curl -sS -X POST http://127.0.0.1:14521/api/providers/searchProviders \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"q":"<text>"}}}}'

curl -sS -X POST http://127.0.0.1:14521/api/providers/providerPresets \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{}}}}'

curl -sS -X POST http://127.0.0.1:14521/api/providers/providerCatalog \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"q":"<text>","source":"<id>","offset":0,"limit":60}}}}'

curl -sS -X POST http://127.0.0.1:14521/api/providers/catalogDetail \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"provider":"<id>","model":"<id>"}}}}'

curl -sS -X POST http://127.0.0.1:14521/api/providers/providerSources \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{}}}}'
```

`providerPresets` is the quick-fill table for the known hosts (id, base URL, the
API it speaks, its curated models); `searchProviders` fans out across every
enabled source and needs at least two characters; `providerCatalog` is the same
fan-out paginated (`{results, total}`), its rows carrying the `api` a write
needs and a `baseUrl` that a catalog row usually leaves **empty** —
a write refuses an empty one, so fill it in from the provider's own docs;
`catalogDetail` is the hub's preview of one provider or model;
`providerSources` is which catalogs are enabled, which is what `source` in the
catalog input filters on. `source` and `model` are optional on `catalogDetail`.

## Add one

The name and the provider row are both fields of the input:

```
curl -sS -X POST http://127.0.0.1:14521/api/providers/addProvider \
  -H 'Content-Type: application/json' \
  -d '{
        "rpcId": "",
        "payload": {
          "args": {
            "input": {
              "name": "<name>",
              "provider": {
                "baseUrl": "https://api.example.com/v1",
                "apiKey": "<the key the user gave you>",
                "api": "openai_chat",
                "displayName": "Example",
                "models": [{ "id": "example-large", "name": "Example Large", "input": ["text"] }]
              }
            }
          }
        }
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
  copy of one is refused.
- A recognised coding-plan host gets its quota query configured for you;
  anything you send in `meta.usage_script` wins over that.

The answer's `result.value` is `{ok: true, provider}` on success; a taken name
or an invalid row arrives as `result.ok: false` with the reason in
`result.error.message` (`Provider "<name>" already exists`, `Invalid provider
payload`).

## Change or remove one

```
curl -sS -X POST http://127.0.0.1:14521/api/providers/updateProvider \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"name":"<name>","provider":{ …the same body shape… }}}}}'

curl -sS -X POST http://127.0.0.1:14521/api/providers/removeProvider \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"name":"<name>"}}}}'
```

`updateProvider` replaces the row with what you send — the same body shape, all
four required fields included — so read it first and send back everything the
user did not ask you to change, the key you read back with it. An omitted usage
script is left alone rather than cleared. `removeProvider` answers
`result.value = {ok: true}`.

**Deleting drops the key and every model row under it**, and any session still
bound to one of those models stops resolving. Confirm with the user first, and
say which models you are about to take away.

## The default model

```
curl -sS -X POST http://127.0.0.1:14521/api/providers/setDefaultProvider \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"name":"<name>","modelId":"<model id inside that provider>"}}}}'
```

It answers `result.value = {ok: true, primary}`. This is the **global** default:
what a session runs when it has no model of its own. It goes through dsh's own
selection, so a pick made in dsh's interface and a pick made here are the same
value. A single session's own model is a different thing — that is the
console's session list, not this method.

## Quota

```
curl -sS -X POST http://127.0.0.1:14521/api/providers/providerUsage \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"name":"<name>"}}}}'
```

A `result.value` with `success: false` is the provider refusing, the account
being out of quota, **or no usage query being configured at all** (`用量查询未启用`,
the usual one) — still a successful RPC (`result.ok: true`) — read the value. A
transport failure arrives as `result.ok: false`.

The query runs the provider's saved usage script. To see the one a provider
carries — a coding-plan host gets one configured when it is added — read the
row's `meta.usage_script` from the list; the two write methods are the console's:

```
# Try a script that has not been saved yet — it runs with the provider's own
# key and base URL unless the script you send carries its own
curl -sS -X POST http://127.0.0.1:14521/api/providers/testProviderUsage \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"name":"<name>","script":{ …the usage script… }}}}}'

# Persist one
curl -sS -X POST http://127.0.0.1:14521/api/providers/saveProviderUsage \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"name":"<name>","script":{ …the usage script… }}}}}'
```

## When something is wrong

- Invalid input — `result.ok: false` with the reason in `result.error.message`
  (`Invalid provider payload`, `Missing ?name= query param`, `Invalid usage
  script`).
- Unknown provider name on `removeProvider` / `setDefaultProvider` /
  `providerUsage` / `testProviderUsage` / `saveProviderUsage` — `result.ok: false`
  with `Provider "<name>" not found`. List them and use the exact one. A
  `default`-source row is listed but is not a store row, so its `removeProvider`
  is refused too. `updateProvider` is the exception: it never refuses an unknown
  name, it **creates** that provider — a typo'd name quietly adds a row instead
  of failing, so read the list back when you meant to edit.
- A taken name on `addProvider` — `result.ok: false` with `Provider "<name>"
  already exists`; `updateProvider` to change it instead.
- A model the user expects is missing from `model.list` — either its row
  declares an `input` without `text`, or its provider is not in the list at all.
- A quota card that never loads — the provider carries no usage script (only a
  recognised coding-plan host gets one for free), or its answer came back
  `success: false`.
