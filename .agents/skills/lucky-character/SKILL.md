---
name: lucky-character
description: Create, edit or remove a character (a persona) — its identity, personality, speaking voice and Live2D assets — and bind a session to it, so that session speaks as that character. Use when the user asks for a new character, another persona, to change how one talks or sounds, to list the characters that exist, to delete one, or to switch who the agent is playing.
---

# Characters

A character is a `persona.json` under `~/.lucky/characters/<id>/`, plus whatever
assets its Live2D model and avatar need. `<id>` is kebab-case
(`^[a-z0-9][a-z0-9_-]*$`, up to 64 characters) and is also the id of the
character's knowledge base (`~/.lucky/knowledge/<id>/` — see the
`lucky-knowledge` skill).

Go through the backend API rather than writing `persona.json` by hand: the write
path validates the payload and drops the read caches, so the console and the
running sessions see the change at once.

Every call below is a provider-layer method RPC: `POST
http://127.0.0.1:14521/api/<namespace>/<method>` with the Typert wire envelope
`{"rpcId":"","payload":{"args":{"input":{...}}}}`. A successful answer is
`{"type":"server-response","rpcId":"","result":{"ok":true,"value":...}}`; a
refusal still answers HTTP 200, with `result.ok: false` and the reason in
`result.error.message`.

## Create

```
curl -sS -X POST http://127.0.0.1:14521/api/personas/create \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"id":"<id>","name":"<display name>","character":"<system prompt text>"}}}}'
```

`id` and `name` are required; everything else is optional. `id` is also the
character's directory name. The answer's `result.value` is `{ok, id, persona}`
with the card as stored, and refuses an id that already exists (`result.ok:
false`, message `persona already exists: <id>`) — use the update method
instead. To see what exists: `POST /api/personas/list` with input `{}` answers
`result.value = {personas}`, each row the card plus `hasAvatar`; a row with
`hasAvatar` true serves its PNG at `GET /media/personas/<id>/avatar`.

| Field | Role |
|---|---|
| `name` | Display name |
| `character` | The character definition, injected as the persona card |
| `traits` | Personality traits, one line each |
| `voice` | Speaking style — prose the model reads, **not** an engine voice id |
| `ttsEngine` | The TTS engine this character speaks through; absent follows the active one |
| `ttsVoice` | The engine voice id it is spoken with; absent follows that engine's own voice |
| `backstory` | Longer background |
| `emotionVector` | Inline emotion tags the character may write, e.g. `(laughs)` |
| `live2d_model` | Model path relative to `~/.lucky/live2d/` |
| `live2d_config` | Model behaviour: expressions, click reactions, idle actions |

`live2d_model` and `live2d_config` drive the desktop pet; a character with
neither still works in text.

## Edit

```
curl -sS -X POST http://127.0.0.1:14521/api/personas/update \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"id":"<id>","name":"...","traits":["..."]}}}}'
```

`id` selects the character and `name` is required on every update; the rest of
the input carries only the fields to change, and a field left out keeps the
value on disk. `live2d_config` is the exception — it is replaced whole, so send
the sibling keys you mean to keep. It answers `result.value = {ok, id, persona}`
with the merged card; an unknown id answers `result.ok: false` with
`Persona not found`.

The avatar image has its own write method and its own media route.
`personas.setAvatar` takes a base64 PNG data URL — the renderer's Live2D head
close-up — as `dataUrl`, which lands as `characters/<id>/avatar.png` (the
card's own `avatar` field is that file's name, not the image):

```
curl -sS -X POST http://127.0.0.1:14521/api/personas/setAvatar \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"id":"<id>","dataUrl":"data:image/png;base64,<...>"}}}}'

curl -sS http://127.0.0.1:14521/media/personas/<id>/avatar -o avatar.png
```

The HTTP `GET` on the media path serves the PNG (`404` when the character has
none).

## Remove

```
curl -sS -X POST http://127.0.0.1:14521/api/personas/deletePersona \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"id":"<id>"}}}}'
```

It answers `result.value = {ok: true}` (an unknown id answers `result.ok: false`
with `Persona not found`). This removes the character's whole directory — the
card, its avatar and anything else under `characters/<id>/`. The knowledge base is separate and
survives: it lives under `~/.lucky/knowledge/<id>/`. Sessions bound to it fall
back to the default persona. Confirm with the user first, and say which
character you are about to delete.

## Bind a session

A session plays one character at a time, and the switch is two independent
steps. Both are needed when the user says "switch to <character>" — one picks
the conversation, the other picks who speaks in it.

**1. Make the session the active one.** Everything the user sees — the pet
window, the console, the chat input — follows the backend's active-session
flag, so a conversation that is not active is not the one being talked to:

```
# Which session is active now, and which ones exist
curl -sS -X POST http://127.0.0.1:14521/api/sessions/active \
  -H 'Content-Type: application/json' -d '{"rpcId":"","payload":{"args":{"input":{}}}}'
curl -sS -X POST http://127.0.0.1:14521/api/sessions/list \
  -H 'Content-Type: application/json' -d '{"rpcId":"","payload":{"args":{"input":{}}}}'

# Switch
curl -sS -X POST http://127.0.0.1:14521/api/sessions/bind \
  -H 'Content-Type: application/json' -d '{"rpcId":"","payload":{"args":{"input":{"id":"<sid>"}}}}'
```

`sessions.active` answers `result.value = {id}`; `sessions.list` answers
`result.value = {object: "list", data: [...]}`; `sessions.bind` answers
`{ok: true, activeId}` and refuses an unknown id with `result.ok: false`,
message `Session not found`.

Every open window follows within a beat — the backend announces the move, and
each client re-reads from it. Say which session you switched to; the user may
have more than one in front of them.

**2. Bind the character to that session.** The binding lives in
`~/.lucky/config.json`, and it is per session — rebinding one leaves the others
alone:

```
curl -sS -X POST http://127.0.0.1:14521/api/sessions/setPersona \
  -H 'Content-Type: application/json' -d '{"rpcId":"","payload":{"args":{"input":{"id":"<sid>","persona":"<id>"}}}}'
```

The card is re-assembled on the next turn, so a rebind needs no restart. A
session with no binding — or one whose bound character has been deleted — uses
the default persona. `sessions.getPersona` with input `{"id":"<sid>"}` answers
`result.value = {sessionId, persona}` with the whole record, and it succeeds for
any session id at all: an unknown id reads exactly like an unbound one, so it
cannot confirm a session exists. Both refusals belong to `sessions.setPersona`
(`result.ok: false`): `Session not found` for a session that does not exist,
`Persona "<id>" not found` for a persona id that does not.

Switching the active session changes which conversation the user is in — the
chat input, the Live2D window and any running turn belong to the NEW session
afterwards. Confirm before doing it mid-turn.

## Knowledge

Give the new character its own base under `~/.lucky/knowledge/<id>/` before the
binding, so its first turn already carries it — the `lucky-knowledge` skill owns
that layout. Notes about a conversation belong to the `memory` tool instead;
this is character material that outlives any one session.
