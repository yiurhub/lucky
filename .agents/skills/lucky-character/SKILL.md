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

## Create

```
curl -sS -X POST http://127.0.0.1:14521/api/v1/personas \
  -H 'Content-Type: application/json' \
  -d '{"id":"<id>","name":"<display name>","character":"<system prompt text>"}'
```

`id` and `name` are required; everything else is optional. `id` is also the
character's directory name. The route answers `{ok, id, persona}` with the card
as stored, and refuses an id that already exists (409) — use the update route
instead. To see what exists: `GET /api/v1/personas` answers `{personas}`, each
row the card plus `hasAvatar`.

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
curl -sS -X PUT http://127.0.0.1:14521/api/v1/personas/<id> \
  -H 'Content-Type: application/json' -d '{"name":"...","traits":["..."]}'
```

`name` is required on every update; the rest of the body carries only the fields
to change, and a field left out keeps the value on disk. `live2d_config` is the
exception — it is replaced whole, so send the sibling keys you mean to keep. It
answers `{ok, id, persona}` with the merged card.

The avatar image is its own route. Its body is a base64 PNG data URL — the
renderer's Live2D head close-up — which lands as `characters/<id>/avatar.png`
(the card's own `avatar` field is that file's name, not the image):

```
curl -sS -X PUT http://127.0.0.1:14521/api/v1/personas/<id>/avatar \
  -H 'Content-Type: application/json' -d '{"dataUrl":"data:image/png;base64,<...>"}'

curl -sS http://127.0.0.1:14521/api/v1/personas/<id>/avatar -o avatar.png
```

`GET` on that path serves the PNG (`404` when the character has none).

## Remove

```
curl -sS -X DELETE http://127.0.0.1:14521/api/v1/personas/<id>
```

This removes the character's whole directory — the card, its avatar and
anything else under `characters/<id>/`. The knowledge base is separate and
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
curl -sS http://127.0.0.1:14521/api/v1/sessions

# Switch
curl -sS -X POST http://127.0.0.1:14521/api/v1/sessions/<sid>/bind \
  -H 'Content-Type: application/json' -d '{}'
```

Every open window follows within a beat — the backend announces the move, and
each client re-reads from it. Say which session you switched to; the user may
have more than one in front of them.

**2. Bind the character to that session.** The binding lives in
`~/.lucky/config.json`, and it is per session — rebinding one leaves the others
alone:

```
curl -sS -X POST http://127.0.0.1:14521/api/v1/sessions/<sid>/persona \
  -H 'Content-Type: application/json' -d '{"persona":"<id>"}'
```

The card is re-assembled on the next turn, so a rebind needs no restart. A
session with no binding — or one whose bound character has been deleted — uses
the default persona. `GET` on the same path answers `{sessionId, persona}` with
the whole record, and it answers `200` for any session id at all: an unknown id
reads exactly like an unbound one, so it cannot confirm a session exists. Both
`404`s belong to the `POST` — one for a session that does not exist, one for a
`persona` id that does not.

Switching the active session changes which conversation the user is in — the
chat input, the Live2D window and any running turn belong to the NEW session
afterwards. Confirm before doing it mid-turn.

## Knowledge

Give the new character its own base under `~/.lucky/knowledge/<id>/` before the
binding, so its first turn already carries it — the `lucky-knowledge` skill owns
that layout. Notes about a conversation belong to the `memory` tool instead;
this is character material that outlives any one session.
