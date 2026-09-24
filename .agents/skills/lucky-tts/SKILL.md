---
name: lucky-tts
description: Manage how the agent speaks — the text-to-speech engines it can use, which voice each engine speaks with, the voices a provider offers, and whether an engine streams PCM as it speaks or hands over one whole file. Use when the user asks for a different speaking voice, to add, change or remove a TTS engine, to make speech start sooner, to see or edit the voices a provider offers, to synthesize a line, or when a character turns out silent or sounds like the wrong voice.
---

# Text to speech

Two things, and no third: an **engine** is one `input: ["tts"]` model row on a
provider that also carries a `url` — the thing that actually synthesizes — and a
**voice** is one of the names that engine can speak with. The engine's row
carries the voice it speaks with; the voices themselves come from its
provider's list. The one engine that is not a row at all is the built-in `edge`.

The active engine is `defaults.tts.primary` in `~/.lucky/config.json`. Which
engine and voice a particular character uses is **not** here — that is the
character's own card, so "make this character sound different" is a
`lucky-character` edit, not a TTS one.

## Look before you change anything

```
# Every engine, which one is active, and the providers an engine can be added to.
curl -sS http://127.0.0.1:14521/api/v1/tts/engines

# Every provider's voices at once — the user's own list while they have one,
# the built-in table otherwise. `?providerId=edge` asks for one provider alone.
curl -sS http://127.0.0.1:14521/api/v1/tts/voices
```

`engines` answers `{active, engines, providers}` — `providers` is where an
engine may be registered — and each engine row is `id`, `displayName`,
`providerId`, `modelId`, `url?`, `voice?` (the voice the **engine** names, absent
when it names none — a character's own `ttsVoice` overrides it per session) and
`preset?` (the request body template it posts). The built-in engine's id is the
bare `edge`; every other id is `<providerId>/<modelId>`.

`voices` with no `providerId` answers `{voices: {<providerId>: [...]}}` — every
provider that still has one, so a provider drops out of this view once its last
voice is deleted. With one it answers `{providerId, voices: [...]}`.

## An engine

```
# Add one. `url` is the synthesis endpoint; `voice` and `preset` are optional.
curl -sS -X POST http://127.0.0.1:14521/api/v1/tts/engines \
  -H 'Content-Type: application/json' \
  -d '{"providerId":"<providerId>","modelId":"<modelId>","displayName":"MiniMax Speech",
       "url":"https://api.example.com/tts","voice":"female-shaonv","setActive":true}'

# Change one — including the voice it speaks with. `displayName` is required on
# every update; `setActive` promotes it; an omitted `voice` leaves the current
# one alone, an empty one clears it.
curl -sS -X PUT http://127.0.0.1:14521/api/v1/tts/engines/<providerId>/<modelId> \
  -H 'Content-Type: application/json' -d '{"displayName":"Edge TTS","voice":"zh-CN-YunxiNeural","setActive":true}'

curl -sS -X DELETE http://127.0.0.1:14521/api/v1/tts/engines/<providerId>/<modelId>
```

`201` answers `{ok, engineId, active, engines}`, `PUT` answers
`{ok, engine, engines, active}` and `DELETE` `{ok, active, engines}`.

Adding an engine adds a model row to the provider (`input: ["tts"]`, the `url`
you sent), so the provider has to exist first — register it with the
`lucky-providers` skill if it does not. Deleting the active engine makes the
backend fall back to another one rather than leaving nothing active.

### The preset

`preset` is the engine's request body template: what it POSTs to its provider.
Inside it, `:text`, `:voice`, `:speed`, `:volume` and `:pitch` are replaced with
the resolved values at synthesis time — a placeholder that fills a whole string
keeps the value's type (a number stays a number), one inside a longer string is
interpolated, and a name with no value is left as written so a typo surfaces in
the provider's own error.

```
curl -sS -X PUT http://127.0.0.1:14521/api/v1/tts/engines/<providerId>/<modelId> \
  -H 'Content-Type: application/json' \
  -d '{"displayName":"MiniMax Speech","preset":{"text":":text","stream":false,
       "voice_setting":{"voice_id":":voice","speed":":speed","vol":":volume"}}}'
```

Leave it out and the flat `{ text, voice, speed?, volume?, pitch? }` body goes
instead, which is what every provider that accepts one understands; send `{}`
to clear a template an engine no longer needs. `model` is injected from the
model id either way, and with a preset the flat fields still ride at its top
level, so a template shapes everything *else* — the nesting, the extra fields —
rather than renaming what the request already carries. Neither an engine's
`voice` nor its `preset` is a persona's business — a character names its engine
and its voice, and the engine decides how the request is shaped. The built-in
`edge` engine is the exception to all of it: it reads `speed` and nothing else —
no preset, no volume, no pitch.

### Streaming

An engine can deliver PCM as it is produced instead of one whole file, which is
what lets playback start before the sentence finishes. The choice is per engine —
`stream` on its row, beside the voice and the preset it keeps in the same config:

```
curl -sS -X PUT http://127.0.0.1:14521/api/v1/tts/engines/edge/edge \
  -H 'Content-Type: application/json' \
  -d '{"displayName":"Microsoft Edge TTS","stream":"transcode","rate":24000,"channels":1}'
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
curl -sS http://127.0.0.1:14521/api/v1/tts/decoders

# Choose one — a decoder this machine cannot run is refused with a 400
curl -sS -X PUT http://127.0.0.1:14521/api/v1/tts/decoders \
  -H 'Content-Type: application/json' -d '{"selected":"ffmpeg"}'

# Fetch and install ffmpeg (runs in the background; `installing` is the progress)
curl -sS -X POST http://127.0.0.1:14521/api/v1/tts/decoders/ffmpeg/install
```

`wasm` is bundled and always available, and it is the default. `ffmpeg` is a
binary that has to be installed first — the `400` is the point: a decoder the
machine cannot run is never selected. If `ffmpeg` is selected and its binary is
missing anyway, the engine's own bytes answer instead (whole-file playback) and
the log carries `tts stream transcode unavailable`.

## Voices

A provider's voice list is its built-in table until the user writes one of
their own, after which their list *is* the list. A write stores the resolved
list, so removing or renaming a built-in shadows the table from then on rather
than being refused; adding an id the list already carries is the one `409`.

```
curl -sS -X POST http://127.0.0.1:14521/api/v1/tts/voices \
  -H 'Content-Type: application/json' \
  -d '{"providerId":"edge","id":"zh-CN-XiaoxiaoNeural","name":"晓晓"}'

# Rename one, or give it a description. An omitted field is left as it was.
curl -sS -X PUT http://127.0.0.1:14521/api/v1/tts/voices/<providerId>/<voiceId> \
  -H 'Content-Type: application/json' -d '{"name":"晓晓","description":"温暖女声"}'

curl -sS -X DELETE http://127.0.0.1:14521/api/v1/tts/voices/<providerId>/<voiceId>
```

An add needs `providerId`, `id` and `name`; an edit takes `name` and
`description`, either one omitted to leave it as it was. Each write answers
`{ok, providerId, voices}` — the list as it stands afterwards (`201` on the
add). A removal rewrites the list and nothing else: an engine or a character
still naming that voice keeps naming it, so the next synthesis sends an id the
provider no longer has and fails — re-point them yourself, and tell the user
which voice went.

## Speak a line

```
curl -sS -X POST http://127.0.0.1:14521/api/v1/tts \
  -H 'Content-Type: application/json' \
  -d '{"text":"今晚八点开会，记得准时。","voice":"zh-CN-XiaoxiaoNeural"}' -o /tmp/line.mp3
```

The response is audio bytes (`audio/mpeg`), not JSON. `text` is required (up to
5000 characters); `speed` (0.5–2), `volume` (0..1) and `pitch` (-20..20) are
optional. `voice` overrides the resolution for this one call — omit it and the
voice is the session character card's, else the engine's, else the provider's
first built-in. Pass `sessionId` to speak through the engine that session's
character names; without it the active engine answers. This is what the
gateway's own voice replies ride, so a voice that fails here fails there too.

## When something is wrong

- `400` — the write body failed validation (the response lists the fields), or
  the synthesis resolved no engine (`No TTS engine is configured`), no voice
  (`No voice for engine "<id>" — set one on the engine or on the persona card`),
  or an engine id nothing is registered under (`Unknown TTS engine: <id>` — a
  `defaults.tts.primary` whose model row has since lost its `url`).
- `404` — the add named a provider that does not exist, the update or delete
  named a model row that provider does not have, or no such voice exists. A
  `PUT` onto a **provider** that does not exist is the exception: it answers
  `200` with an `engine` of `undefined` and writes nothing, so read the engine
  back rather than the status.
- `409` — the model id is already taken on that provider (by any model row, not
  only a TTS one), that voice id is already in the provider's list, or the
  provider store refused the write.
- `500` — synthesis failed past the engine's own checks: the provider refused it
  (`TTS <providerId> <modelId> <status>: <body>`), its key is missing or still
  the placeholder (`TTS <providerId>: provider apiKey 未配置 …`), it answered
  nothing usable (`TTS <providerId>: empty response body`), or the built-in
  engine's own transport failed — that message is the package's.
- **A character says nothing at all** — either nothing is active
  (`defaults.tts.primary` empty and the card names no engine), or nothing names
  a voice: the card's `ttsVoice` and the engine's own are both empty and the
  provider offers no voices to fall back to. A voice id the engine does not
  have is not silence — the provider answers the error. A card whose
  `ttsEngine` names an engine that is gone is not silence either: the turn
  falls back to the active engine and only sounds wrong. The card's `voice`
  field is **not** a voice id — it is the `## Voice` speaking-style block the
  model reads; the id is `ttsVoice`.
