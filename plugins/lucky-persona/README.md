---
description: "Renders lucky's session-bound character card as a dsh system-prompt section — the persona binding, the Live2D vocabulary, and the persona variables a prompt can interpolate."
kind: "package-reference"
---

# @lucky/dsh-persona

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-persona` puts the character card of the session a turn belongs to in front of the model. It resolves the binding through lucky's persona facade — `config.json`'s `personas` map, read as `getSessionPersona(sid)` — renders the card as the `lucky:persona` system-prompt section, and appends the Live2D vocabulary the card carries: the persona's expression names and its emotion-vector labels, so the avatar's vocabulary is in context whether or not the prompt mentions it. Two more contributions ride the same card: the `lucky:persona-prompt` section carrying the user's own prompt (this plugin's `lucky-persona` dsh settings namespace), and the seven `persona_*` variables that prompt may interpolate. It owns no card on disk — `~/.lucky/characters/<id>/persona.json` is lucky's persona file, and this plugin only reads it, re-resolving on a watch so an edit lands on the next assembly.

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

It registers nothing itself — it mounts as one composition row on the dsh host, declared by the bundle patch:

```yaml
- id: lucky-persona
  name: '@lucky/dsh-persona'
```

The plugin declares `inject: ['systemPrompt', 'settings']` and takes no options (`Config` is an empty object): every value it renders comes from the persona files and from dsh's settings. Use it whenever a session should run in character — the card is what carries the persona's name, character text, traits and voice into the prompt, plus the vocabulary the Live2D tools act on. There is no per-session switch: a session with no binding resolves the default character, so the section is present for every turn the host runs.

| Card field | Where it renders |
|---|---|
| `name` | the identity line `You are roleplaying as: <name>` |
| `character` / `traits` / `voice` | the `## Character`, `## Personality Traits` and `## Voice` blocks, each only when the field has content |
| expressions | appended to the section as the `Available Expressions (call live2d_expression with the name)` block — flattened out of `live2d_config.expressions`, whether that is a flat array or a category map |
| emotion vector | appended as the `Emotion Vector Label (use inline in replies when natural)` block |
| click reactions | never the section — they are the `persona_click_actions` variable only, because the renderer fires them client-side |

The card is wrapped in `<persona>…</persona>` and ends with `Always stay in character.` after whichever optional blocks the persona has.

### The user prompt and its variables

The `lucky-persona` settings namespace holds `{ prompt: string }`, default `''`, registered with `applies: 'live'`. dsh resolves the schema default, the composition base and the user layer, and the plugin reads the value at every assembly, so a save applies to the next turn with no watcher of its own; the value lives in dsh's user document, and lucky keeps no copy. It renders as its own section right behind the card, and an empty value contributes nothing (dsh drops empty sections).

A prompt that wants the persona's own text interpolates these variables: `persona_name`, `persona_character`, `persona_traits`, `persona_voice`, `persona_expressions`, `persona_emotion_vector`, `persona_click_actions` — each a whole titled block or `''`, never `undefined`, because dsh's interpolation is strict. They come from the same per-session card the section rendered, so prompt and card can never disagree.

### Observable success and failures

A card edit on disk re-renders: `~/.lucky/characters` is watched recursively, so a `persona.json` write re-resolves every cached session, and `~/.lucky` is watched for the binding switch that a `config.json` write represents. A one-minute interval re-resolves bindings and cards as the backstop for a missed watcher event. A failure on either path logs a warn and keeps the card the assembly already has — the section never disappears over a read error.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how a card reaches a synchronous prompt provider; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **A synchronous provider over an asynchronous store.** dsh evaluates a section's text provider synchronously, so the card comes from a per-session cache; a miss serves the default card and kicks off the async read that corrects the next assembly, and no turn waits on file I/O.
- **Prewarmed at apply, not at first use.** The facade is resolved eagerly at apply — the on-disk default card first, then every config-bound session — so the first assembly after a restart already renders the session's own card.
- **The default is a probe, not a special case.** The default card resolves by asking the facade for a session id that can never be real (`__lucky_default__`), which is what makes "unbound session" and "deployment default" one code path.
- **Watches for immediacy, a timer for truth.** `fs.watch` gives an edit an immediate re-render; the interval covers the events a watcher misses, and the `~/.lucky` watcher is deliberately not filename-filtered, because an atomic write on Windows reports its temporary name as often as the target.
- **Failure stays soft.** An unreachable facade logs a warn and leaves the plugin on the fallback card, so a host-less dsh boot still renders a persona instead of failing the tree.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The whole plugin: card projection and rendering, the per-session cache, the facade loader, the watchers, and the section and variable registrations |

### Rendering and the cache

`toCard()` projects the facade's `Persona` onto the slice the prompt shows, defaulting every field rather than trusting the hand-editable file: a missing `live2d_config` yields no expressions, a non-array `emotionVector` an empty list. `renderCard()` builds the `<persona>` block, `variables()` renders the same fields as titled blocks, and `runtimeAppend()` appends the expression and emotion-vector blocks to the section — only when the persona has one.

`cardFor()` is the synchronous read the section and every variable share; `refresh()` re-resolves one session and keeps the default card on failure, `refreshAll()` re-resolves the cached set (a persona file edit) and `refreshBound()` the config-bound ids (a binding switch).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/persona`](../../packages/persona/persona/src/index.ts) — the facade this plugin renders from: `getSessionPersona`, `listPersonaBindings`, and the default seeded only when the file is missing.
- [`plugins/lucky-tools/src/persona.ts`](../lucky-tools/src/persona.ts) — the dsh-native registration of `edit_persona`, the model's way to change the card it is running under.
- [`@lucky/settings`](../../packages/settings/settings/src/schemas.ts) — the `Persona` and `ClickAction` shapes the card slice is projected from.
- [`plugins/lucky-knowledge`](../lucky-knowledge/src/index.ts) — the sibling section that resolves the same session→persona binding for the knowledge base.
- [Monorepo guide](../../CLAUDE.md) — where personas live under `~/.lucky/`, and which stores belong to dsh.

-----

<a id="model-experience"></a>
## Model Experience

### The persona prompt

#### What the model sees

Two system-prompt sections, assembled on every model step. `lucky:persona` at order 1, right after dsh's own deployment persona prefix, carries the `<persona>` block — identity line, the Character/Traits/Voice blocks the persona has, the in-character reminder — followed by the expression-name block and the emotion-vector block when the persona registers them. `lucky:persona-prompt` at order 2 carries the `lucky-persona` namespace's `prompt` value verbatim, nothing at all while it is empty, and it is where the `{{persona_*}}` variables resolve, from the same card the first section rendered. A session the cache has never seen renders the default character's card for that one assembly.

#### Token effect

The card's own text plus the two vocabulary blocks, plus the user prompt's own length and whatever its variables interpolate — on every step while each is set. Nothing truncates the card: what the persona file holds is what the model receives.

#### KV Cache effect

Both sections are assembled fresh each step from the same sources, so an unchanged card and prompt reproduce the same text. A persona edit, a binding switch or a prompt save changes text near the top of the system prompt, which invalidates the cached prefix from there on.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the card needs special care. They are current package constraints, not a task backlog.

- **The card can lag an edit by one interval, and a first-seen session renders the default once** — the sync provider reads the cache, which a `fs.watch` event or the one-minute timer fills; a miss serves the default card and fills asynchronously, so the assembly that first sees a session may not carry that session's card yet.
- **The facade is resolved through a dynamic import** — while `@lucky/persona` cannot be loaded, the plugin stays on the fallback card (`{ name: 'LUCKY' }`) and only logs a warn; the failure is invisible to the turn.
- **Card text is never truncated** — a persona with a long `character` field sends all of it on every step.
- **The binding store is `config.json`'s `personas` map** — an unbound session resolves through the session's own persona field and then the built-in default, so a wrong binding shows up as the wrong card rather than as an error; the prompt value is dsh's own, and lucky keeps no copy of it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Two things about this plugin invite a wrong edit. The first is the cache: it is what makes a synchronous provider possible, so any new prompt contribution has to read it through `cardFor()` rather than resolving the facade itself, or one step can render a card and a set of variables that disagree. The second is the prewarm — it exists for the single step a cold cache would render the fallback card for, and it is exactly what a "lazy is better" refactor would delete. The watches and the interval are a pair on purpose too: the interval is not a substitute for a missing feature but the backstop for watcher events that Windows drops under atomic writes.

</details>
