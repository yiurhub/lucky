---
name: lucky-tts
description: Manage how the agent speaks — the text-to-speech engines it can use, which voice each engine speaks with, the voices a provider offers, and whether an engine streams PCM as it speaks or hands over one whole file. Use when the user asks for a different speaking voice, to add, change or remove a TTS engine, to make speech start sooner, to see or edit the voices a provider offers, to synthesize a line, or when a character turns out silent or sounds like the wrong voice.
---

# Text to speech

Two things, and no third: an **engine** is the thing that actually synthesizes —
either an `input: ["tts"]` model row on a provider that also carries a `url`, or
an explicit JSON descriptor under `defaults.tts.engines` routed to a registered
provider plugin channel — and a **voice** is one of the names that engine can
speak with. The engine's row carries the voice it speaks with; the voices
themselves come from its provider's list. The default TTS plugin registers two
channels: `edge` (the credential-free built-in engine, default config ships
`engines.edge.provider = "edge"`) and `http` (Bearer POST to an engine `url`).

The active engine is `defaults.tts.primary` in `~/.lucky/config.json`. Which
engine and voice a particular character uses is **not** here — that is the
character's own card, so "make this character sound different" is a
`lucky-character` edit, not a TTS one.

Every call below is a provider-layer method RPC: `POST
http://127.0.0.1:14521/api/<namespace>/<method>` with the Typert wire envelope
`{"rpcId":"","payload":{"args":{"input":{...}}}}`. A successful answer is
`{"type":"server-response","rpcId":"","result":{"ok":true,"value":...}}`; a
refusal still answers HTTP 200, with `result.ok: false` and the reason in
`result.error.message`.

## Look before you change anything

```
# Every engine, which one is active, and the providers an engine can be added to.
curl -sS -X POST http://127.0.0.1:14521/api/tts/listEngines \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{}}}}'

# Every provider's voices at once — the user's own list while they have one,
# the built-in table otherwise. Add "providerId":"edge" to ask for one provider alone.
curl -sS -X POST http://127.0.0.1:14521/api/tts/listVoices \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{}}}}'
```

`listEngines` answers `result.value = {active, engines, providers}` —
`providers` is where an engine may be registered — and each engine row is `id`,
`displayName`, `providerId`, `modelId`, `url?`, `voice?` (the voice the
**engine** names, absent when it names none — a character's own `ttsVoice`
overrides it per session) and `preset?` (the request body template it posts).
The built-in Edge engine's id is the bare `edge`; provider-backed engines use
`<providerId>/<modelId>`, and an explicit JSON descriptor uses its own key
under `defaults.tts.engines`.

`listVoices` with no `providerId` answers `result.value = {voices: {<providerId>:
[...]}}` — every provider that still has one, so a provider drops out of this
view once its last voice is deleted. With one it answers `{providerId, voices:
[...]}`.

## An engine

```
# Add one. `url` is the synthesis endpoint; `voice` and `preset` are optional.
curl -sS -X POST http://127.0.0.1:14521/api/tts/createEngine \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"providerId":"<providerId>","modelId":"<modelId>","displayName":"Acme TTS","url":"https://api.example.com/tts","voice":"default","setActive":true}}}}'

# Change one — including the voice it speaks with. `displayName` is required on
# every update; `setActive` promotes it; an omitted `voice` leaves the current
# one alone, an empty one clears it.
curl -sS -X POST http://127.0.0.1:14521/api/tts/updateEngine \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"providerId":"<providerId>","modelId":"<modelId>","displayName":"Edge TTS","voice":"zh-CN-YunxiNeural","setActive":true}}}}'

curl -sS -X POST http://127.0.0.1:14521/api/tts/deleteEngine \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"providerId":"<providerId>","modelId":"<modelId>"}}}}'
```

`createEngine` answers `result.value = {ok, engineId, active, engines}`,
`updateEngine` `{ok, engine, engines, active}` and `deleteEngine` `{ok, active,
engines}`.

Adding an engine adds a model row to the provider (`input: ["tts"]`, the `url`
you sent), which the default `http` channel discovers as
`<providerId>/<modelId>`. If the provider does not exist yet, pass its `baseUrl`
(with `apiKey` / `api` as needed) on the create; otherwise register it with the
`lucky-providers` skill first. Deleting the active engine makes the backend fall
back to another one rather than leaving nothing active.

### JSON-defined engines

`defaults.tts.engines` in `~/.lucky/config.json` maps an engine id to
`{ provider, displayName?, url?, options? }`. `provider` selects the channel a
TTS provider plugin registered; `options` is that channel's own JSON. Explicit
rows override discovered engines with the same id. A descriptor whose channel is
not registered is skipped with a warning and synthesis of it reports
`Unknown TTS engine`.

```
{
  "defaults": {
    "tts": {
      "primary": "acme-voice",
      "engines": {
        "acme-voice": {
          "provider": "http",
          "url": "https://api.example.com/tts",
          "options": {
            "preset": { "input": "{{text}}", "voice": "{{voice}}", "model": "{{model}}" },
            "response": { "type": "json", "path": "data.audio", "encoding": "base64" }
          }
        }
      }
    }
  }
}
```

The `http` channel reads its bearer key from the effective provider store, named
by the prefix of an engine id (`<providerId>/<modelId>`); for a descriptor keyed
by another id, pair it with a matching provider row or use a channel plugin that
supplies its own credentials. `edge` requires no key and accepts any descriptor
id with `"provider": "edge"`.

### Response decoding

`options.response` declares how the response body becomes audio, for every HTTP
engine the same way — nothing is sniffed from the content type or JSON shape:

- `{ "type": "audio" }` — the default: the response body is the audio bytes and
  streams through untouched.
- `{ "type": "json", "path": "data.audio", "encoding": "base64" }` — parse the
  response as JSON, take the string at the dot-separated `path` and decode it
  with `hex` or `base64`. A non-JSON body or a missing/non-string field fails
  loud with the provider, model and path.

An unknown option (including the removed `audioPath` / `audioEncoding`) or a
malformed `response` fails engine construction, so the descriptor is skipped
with a logged error until corrected.

### The preset

`preset` is the engine's request body template: the JSON tree is rendered with
`{{name}}` placeholders and that rendered value is POSTed as the request body
exactly — no flat request fields are merged on top and no `model` field is
injected. Declare `"model": "{{model}}"` in the preset when the provider needs
the model id.

Available variables: `text`, `voice`, `model` (the model id), and `speed`,
`volume` and `pitch` when the synthesis request supplies them. A placeholder
that is the whole string keeps the variable's JSON type (a number stays a
number, a boolean stays a boolean, an object/array stays structured); a
placeholder inside a longer string is stringified. Objects and arrays are
templated recursively.

Placeholders name: `{{text}}`, `{{voice}}`, `{{speed}}`, `{{volume}}`,
`{{pitch}}`, `{{model}}`. Spaces inside the braces are allowed (`{{ text }}`).
Literal delimiters are escaped with a backslash: `\{{` renders a literal `{{`,
`\}}` a literal `}}`, and `\\` a literal `\` (in JSON strings double the
backslash, e.g. `"\\{{text}}"`). A missing/unknown variable (including an
optional input the caller did not send) or a malformed/unclosed placeholder
fails loud — the placeholder is never left in the body.

```
curl -sS -X POST http://127.0.0.1:14521/api/tts/updateEngine \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"providerId":"<providerId>","modelId":"<modelId>","displayName":"Acme TTS","preset":{"input":"{{text}}","voice":"{{voice}}","model":"{{model}}","speed":"{{speed}}","stream":false}}}}}}'
```

Leave the preset out and the flat `{ text, voice, speed?, volume?, pitch? }`
body goes instead, carrying only the fields the request supplied (no `model`
field); send `{}` to clear a template an engine no longer needs. Neither an
engine's `voice` nor its `preset` is a persona's business — a character names
its engine and its voice, and the engine decides how the request is shaped.
The built-in `edge` engine is the exception to all of it: it reads `speed` and
nothing else — no preset, no volume, no pitch.

### Streaming

An engine can deliver PCM as it is produced instead of one whole file, which is
what lets playback start before the sentence finishes. The choice is per engine —
`stream` on its row, beside the voice and the preset it keeps in the same config:

```
curl -sS -X POST http://127.0.0.1:14521/api/tts/updateEngine \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"providerId":"edge","modelId":"edge","displayName":"Microsoft Edge TTS","stream":"transcode","rate":24000,"channels":1}}}}'
```

- `pcm` — the provider already answers raw PCM; ask it to in the `preset`, since
  shaping that request is yours.
- `transcode` — the provider answers a container (edge answers MP3) and the
  server decodes it on the way out. `rate`/`channels` are the format the PCM
  ends in — 24000 and 1 when the row names neither.
- `stream: ""` clears it, and the engine goes back to whole-file delivery.

A streaming engine answers `audio/pcm; rate=<rate>; channels=<channels>` —
interleaved s16le — where every other engine keeps answering its own container.
The window plays PCM as it arrives and decodes anything else whole, so a row
that streams is a latency choice, never a requirement.

```
# What this machine can run, which decoder is selected, and whether an install
# is in flight
curl -sS -X POST http://127.0.0.1:14521/api/tts/getDecoders \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{}}}}'

# Choose one — a decoder this machine cannot run is refused
curl -sS -X POST http://127.0.0.1:14521/api/tts/setDecoder \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"selected":"ffmpeg"}}}}'

# Fetch and install ffmpeg (runs in the background; `installing` is the progress)
curl -sS -X POST http://127.0.0.1:14521/api/tts/installFfmpeg \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{}}}}'
```

`wasm` is bundled and always available, and it is the default. `ffmpeg` is a
binary that has to be installed first — refusing an unavailable decoder
(`decoder "ffmpeg" is not available`) is the point: a decoder the machine cannot
run is never selected. `installFfmpeg` answers `{started: true}` when the
download began, or `{ok: true}` when it was already installed. If `ffmpeg` is
selected and its binary is missing anyway, the engine's own bytes answer instead
(whole-file playback) and the log carries `tts stream transcode unavailable`.

## Voices

A provider's voice list is its built-in table until the user writes one of
their own, after which their list *is* the list. A write stores the resolved
list, so removing or renaming a built-in shadows the table from then on rather
than being refused; adding an id the list already carries is refused with
`Voice "<id>" already exists`.

```
curl -sS -X POST http://127.0.0.1:14521/api/tts/addVoice \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"providerId":"edge","id":"zh-CN-XiaoxiaoNeural","name":"晓晓"}}}}'

# Rename one, or give it a description. An omitted field is left as it was.
curl -sS -X POST http://127.0.0.1:14521/api/tts/updateVoice \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"providerId":"edge","voiceId":"zh-CN-XiaoxiaoNeural","name":"晓晓","description":"温暖女声"}}}}'

curl -sS -X POST http://127.0.0.1:14521/api/tts/deleteVoice \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"providerId":"edge","voiceId":"zh-CN-XiaoxiaoNeural"}}}}'
```

An add needs `providerId`, `id` and `name`; an edit takes `providerId`,
`voiceId`, and `name` / `description`, either one omitted to leave it as it was.
Each write answers `result.value = {ok, providerId, voices}` — the list as it
stands afterwards. A removal rewrites the list and nothing else: an engine or a
character still naming that voice keeps naming it, so the next synthesis sends
an id the provider no longer has and fails — re-point them yourself, and tell
the user which voice went.

## Speak a line

```
curl -sS -X POST http://127.0.0.1:14521/api/tts/synthesize \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"text":"今晚八点开会，记得准时。","voice":"zh-CN-XiaoxiaoNeural"}}}}'
```

The answer's `result.value` is `{base64, contentType}`, not raw audio bytes —
decode `base64` to get the audio (e.g. `jq -r '.result.value.base64' | base64 -d
> /tmp/line.mp3`); `contentType` names the container (`audio/mpeg` for the usual
engines). `text` is required (up to 5000 characters); `speed` (0.5–2), `volume`
(0..1) and `pitch` (-20..20) are optional. `voice` overrides the resolution for
this one call — omit it and the voice is the session character card's, else the
engine's, else the provider's first built-in. Pass `sessionId` to speak through
the engine that session's character names; without it the active engine
answers. This is what the gateway's own voice replies ride, so a voice that
fails here fails there too.

## When something is wrong

- Invalid input — `result.ok: false` with the reason in `result.error.message`
  (`Invalid request`, or the synthesis resolving no engine (`No TTS engine is
  configured`), no voice (`No voice for engine "<id>" — set one on the engine or
  on the persona card`), or an engine id nothing is registered under (`Unknown
  TTS engine: <id>` — a `defaults.tts.primary` whose model row lost its `url`
  or whose JSON descriptor names an unregistered plugin channel)).
- Unknown target — `result.ok: false` with `Provider "<providerId>" not found — pass
  baseUrl to create it` on a create whose provider does not exist and carries no
  `baseUrl`; `Model "<modelId>" not found in provider "<providerId>"` on an
  update or delete naming a row the provider does not have; `Provider
  "<providerId>" not found` on a delete of a missing provider; or `Voice
  "<voiceId>" not found` on a voice edit or delete. An `updateEngine` onto a
  provider that does not exist is the exception: it answers success with an
  `engine` of `undefined` and writes nothing, so read the engine back rather
  than the `ok` flag.
- Conflict — `result.ok: false` when the model id is already taken on that
  provider (`Model "<modelId>" already exists in provider "<providerId>"`, by
  any model row, not only a TTS one), when that voice id is already in the
  provider's list (`Voice "<id>" already exists`), or when the provider store
  refused the write.
- Synthesis failed past the engine's own checks — `result.ok: false` with
  the provider's refusal (`TTS <providerId> <modelId> <status>: <body>`), a
  missing or placeholder key (`TTS <providerId>: provider apiKey 未配置 …`), an
  empty answer (`TTS <providerId>: empty response body`), a preset template
  error (`TTS <providerId> <modelId>: Template variable "<name>" is missing`),
  a JSON response that did not parse or lacked the configured field
  (`TTS <providerId> <modelId>: response is not JSON` /
  `response has no audio at "<path>"`), or the built-in engine's own transport
  failure — that message is the package's. A malformed HTTP descriptor
  (`HTTP TTS engine option ...`, e.g. an old `audioPath`/`audioEncoding` or a
  bad `response`) is logged when engines rebuild and leaves that engine
  unregistered (`Unknown TTS engine`).
- **A character says nothing at all** — either nothing is active
  (`defaults.tts.primary` empty and the card names no engine), or nothing names
  a voice: the card's `ttsVoice` and the engine's own are both empty and the
  provider offers no voices to fall back to. A voice id the engine does not
  have is not silence — the provider answers the error. A card whose
  `ttsEngine` names an engine that is gone is not silence either: the turn
  falls back to the active engine and only sounds wrong. The card's `voice`
  field is **not** a voice id — it is the `## Voice` speaking-style block the
  model reads; the id is `ttsVoice`.
