---
description: "Lucky's persona store and its edit tool — character files under ~/.lucky/characters, the session binding map, and the card the prompt is built from — for maintainers wiring, editing or migrating a character."
kind: "package-reference"
---

# @lucky/persona

English | [中文](README.zh.md)

## Summary

`@lucky/persona` owns the character files: one `persona.json` per character under `~/.lucky/characters/<id>/`, seeded from `DEFAULT_PERSONA` only when the default `lucky` file is missing, together with a bundled pixel-art default avatar (`avatar.png`) derived from the lucky icon. It resolves which persona a session renders (through `config.json`'s `personas` map, the only binding store), lists and caches the on-disk set, and exposes the `edit_persona` implementation the model calls to change the current character in place. It includes no prompt section and no registration — the dsh plugins own both — and it does not manage Live2D models: the default persona binds none, models are user-installed under `~/.lucky/live2d/`, and `live2d_config` rides along untouched because the renderer drives the model from it.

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

Consumers are the persona lifecycle RPC methods (`personas.*`, with avatar bytes still served at `/media/personas/:id/avatar`), the memory-graph method's card anchors, the `chat.send` RPC (which resolves a session's card), the turn entry (`@lucky/dsh-core/loop.ts`, which warms the persona on a turn), and the two dsh plugins that own the prompt surface and the tool registration.

### When to choose it

Use it for anything that reads or writes a character file or a session's persona binding. Do not add a second binding store: `config.json`'s `personas` map is the single source of truth.

### Mount and configure

The dsh plugin row comes from the bundle patch:

```yaml
- id: lucky-persona
  name: '@lucky/dsh-persona'
```

There is no persona-adjacent settings namespace: the operator's own instructions are dsh's `$DSH_HOME/AGENTS.md`, loaded and rendered by dsh itself, and lucky keeps no copy of them.

### What persona gives you

- **The character store.** `DEFAULT_PERSONA`, `ensureDefaultPersona()`, `writePersona(persona)`, `listPersonas()`, `getPersona(id)`.
- **The default persona and avatar.** `DEFAULT_PERSONA` carries the `lucky` identity, `ttsVoice`, `avatar: 'avatar.png'` and the default Live2D renderer config — no model binding. Seeding copies the bundled `assets/default-avatar.png` (256×256 pixel art) to `~/.lucky/characters/lucky/avatar.png`.
- **How a character sounds.** The card carries both halves: `ttsVoice` (the engine voice id it is spoken with) and `ttsEngine` (the engine it speaks through, absent meaning the global `config.defaults.tts.primary`). The card's `voice` field is not part of this — it is the `## Voice` block, prose about how the character talks that the prompt carries for the model to read. `TtsService.synthesizeVoice` (the `tts` Cordis service) reads the pair off the card, and `tts.synthesize` resolves the engine the same way for the pet's playback — so the pair travels with the character rather than with a conversation, and nothing else in lucky resolves a speaking voice.
- **The binding.** `setSessionPersona(sid, pid)`, `getSessionPersona(sid)`, `getSessionPersonaIds(sids, bindings?)`, `listPersonaBindings()`.
- **The tool.** `editPersonaTool` from `@lucky/persona/edit-persona.tool.js` — the `edit_persona` definition, registered on `ctx.tools` by the `@lucky/dsh-tools` plugin's `src/persona.ts`.

### Observable success and failures

`getPersona('lucky')` seeds the default file and its pixel avatar on first ask, so a fresh install always has a card and an avatar image; every other id is only ever read. On an existing install `ensureDefaultPersona()` keeps the user's card: when the `avatar` field is empty (the legacy auto-grab default) it installs the bundled pixel avatar and records `avatar: 'avatar.png'`; a missing avatar file behind an explicit `avatar` field is re-seeded; an explicitly set avatar is never overwritten; and a `live2d_model` still pointing at the former bundled `lucky/model` binding is removed. `writePersona` writes atomically (a temp file renamed into place), so a partial write cannot corrupt a character. `setSessionPersona` refuses an id that has no on-disk persona and returns `false`; on success it rewrites the binding map, reloads config and dispatches the session-metadata event that redraws the session list.

`edit_persona` edits the *current* persona, resolved from the invoking session — never a new one. With no persona attached to the session it returns an error rather than bootstrapping; with a persona that has no file it says so. The `id` is not a writable field, so the model cannot move a character to a different directory, and `live2d_model` / `live2d_config` are carried through unchanged.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the cache, the binding resolution order and the lazy seed; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

- **Strict lazy seeding with safe migrations.** The default file is written only when it genuinely does not exist — an empty file, or one identical to what would be written, is the user's choice and is left alone. An existing `lucky` card with no `avatar` field gets the bundled pixel avatar (replacing a legacy auto-grab `avatar.png` and recording the field); a missing avatar file is re-seeded; an explicit avatar is preserved; and the removed legacy `lucky/model` binding is dropped. Rolling out a changed default means deleting the file.
- **mtime-keyed, per file.** The persona list caches on each `persona.json`'s own mtime, not the directory's: on Windows an in-place edit does not touch the parent directory's mtime, so a directory key would serve a stale card forever.
- **One binding store.** `config.json`'s `personas` map, written and re-read through the config module. The dsh session log cannot carry the binding, and no twin needs to exist for it to apply on the session's next turn.
- **The facade is the seam.** The dsh plugin loads this module dynamically and projects it onto a card slice, so the file layout is known in exactly one place.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The store: default seed and avatar, safe migrations, atomic write, mtime cache, lookup, binding resolution |
| [`src/edit-persona.tool.ts`](src/edit-persona.tool.ts) | The `edit_persona` tool: session→persona resolution, patch merge with `id` preserved, write-back |
| [`src/watch.ts`](src/watch.ts) | The chokidar watcher on `~/.lucky/characters` — drops the cache and dispatches `personas:changed` for edits this process did not make |
| [`assets/default-avatar.png`](assets/default-avatar.png) | The 256×256 pixel-art default avatar copied on seed (rendered by [`scripts/generate-default-avatar.mjs`](../../../scripts/generate-default-avatar.mjs)) |

### Resolution order

`getSessionPersona(sid)` reads the binding map first; a bound session resolves that persona, falling back to `DEFAULT_PERSONA` if the file has since disappeared. An unbound session falls back to the dsh session's own `config.persona`, then the literal `lucky` — so a dsh-native session and a lucky session explicitly bound to `lucky` render the same card, which is what keeps restarts and newly created agents consistent. `getSessionPersonaIds(sids, bindings?)` resolves the same `.id` for a whole list in one persona scan and one concurrent session-record read, preserving the binding → session-record → `lucky` order.

### The file

`DEFAULT_PERSONA` carries the identity (`id: 'lucky'`, name `LUCKY`), `ttsVoice`, `avatar: 'avatar.png'` and an empty Live2D config with the two runtime defaults the renderer needs (`idleTriggerMs`, `lipSyncParam`). Expressions, idle motion groups and click actions start empty because the frontend persona config owns them at runtime. It carries no `live2d_model` binding: models are user-installed under `~/.lucky/live2d/` and bound per character when one is available. The avatar asset resolves through `new URL('../assets/default-avatar.png', import.meta.url)`, which points at the package's `assets/` from both `src/` and the built `lib/`, and the package's `files` list publishes `assets/**` so deployed backends carry it.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`plugins/lucky-persona`](../../../plugins/lucky-persona/src/index.ts) — the `lucky:persona` section and the watchers that keep the card current.
- [`plugins/lucky-tools/src/persona.ts`](../../../plugins/lucky-tools/src/persona.ts) — the `ctx.tools` registration of `edit_persona`; the pending-call card hints it draws come from `@lucky/tools`.
- [`@lucky/api-server`](../../api/server/src/rpc/org.ts) — the `personas.*` lifecycle handlers (including the avatar write); the avatar bytes route lives in `routes/org/persona.ts`.
- [`@lucky/settings`](../../settings/settings/src/schemas.ts) — `Persona`, `PersonaCard`, `Live2DConfig` and `ClickAction`.
- [persona domain README](../README.md) — the family map.

-----

<a id="model-experience"></a>
## Model Experience

### The character card

#### What the model sees

`@lucky/dsh-persona` renders the card every model step, not once per session: an identity line, then optional Character, Personality Traits and Voice blocks, the in-character reminder, and — appended below — the Live2D vocabulary the persona declares (expression names and emotion-vector labels) so the model knows them whether or not the prompt mentions them. Click reactions stay out; the renderer fires those client-side on touch.

#### Token effect

The card text enters every assembled prompt for that session. The vocabulary append is bounded by what the persona declares.

#### KV Cache effect

Unchanged card text retains an identical prefix. A persona edit or a binding switch changes the next assembled system message from the changed block onward.

### The edit_persona tool

#### What the model sees

`edit_persona` takes any subset of `name`, `character`, `traits`, `voice`, `ttsEngine`, `ttsVoice`, `emotionVector`; omitted fields are left untouched, and the result names the persona and the changed fields. It errors out when the session has no persona, and it cannot touch `live2d_config`.

#### Token effect

One tool definition plus its result line. The edited card changes the next assembly's prompt.

#### KV Cache effect

An edit that changes the card changes the reusable prefix from the first changed block; an edit that only touches a field the card never renders (for example `ttsVoice`, which is a synthesis fact and not prompt text) leaves the prompt text identical.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what this package cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **One entry, subpaths beside it** — the package's entry is `src/index.ts`, imported as `@lucky/persona`; every further module stays a subpath import (`@lucky/persona/edit-persona.tool.js`).
- **The tool cannot author a persona** — `edit_persona` only edits a persona already bound to the session; creating one is the `personas.create` RPC method's job.
- **Two fields are unreachable from the tool** — `backstory` and `avatar` are part of the persona file and the `personas.*` RPC methods, but not of the edit tool's schema.
- **`live2d_config` is carried, not edited** — the tool preserves it verbatim, so expressions, idle motion groups and click actions can only be changed by hand or through the renderer.
- **A deleted character dir strands its bindings** — `setSessionPersona` validates on write, but a persona removed later leaves its binding in `config.json`, and the session falls back to the default card silently.
- **The list cache is mtime-keyed** — `writePersona` clears it explicitly and a chokidar watcher on `~/.lucky/characters` clears it on any `persona.json` add/change/unlink, so the only stale window is a write that lands before the watcher has come up (it starts with the first persona, not with the process).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. `@lucky/dsh-persona` loads the persona facade by dynamic import, so a change to the module's export shape breaks it at runtime, not at typecheck; the `@lucky/dsh-tools` module that registers the tool (`src/persona.ts`) imports it statically. The default avatar lives at the package root (`assets/`) so `../assets/...` resolves the same file from `src/` and the built `lib/`; keep runtime assets at the package root rather than inside `src/`, since the build emits `lib/` one-to-one from source files.

</details>
