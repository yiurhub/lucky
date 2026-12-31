---
description: "Injects one character's knowledge base into the dsh prompt — the facts doc plus the catalog's doc list, per session, resolved from that session's persona binding."
kind: "package-reference"
---

# @lucky/dsh-knowledge

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-knowledge` injects the knowledge base of the character a session is playing. It registers the `lucky:knowledge` dynamic context, whose text is the `<knowledge>` block lucky's own knowledge renderer produces for that character: the content of the facts doc, plus a hint line naming every other cataloged doc with the path the model reads it by. `<charId>` is the session's persona binding, resolved the same way the persona card is, so a session playing another character renders that character's base. The base itself is a flat-file store under `~/.lucky/knowledge/<charId>/` and this plugin owns none of it — it re-reads through lucky's renderer whenever the knowledge tree or `~/.lucky/config.json` changes, so an edit on disk reaches the next turn with no second copy to keep in sync.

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
- id: lucky-knowledge
  name: '@lucky/dsh-knowledge'
```

The plugin declares `inject: ['systemPrompt']` and takes no options (`Config` is an empty object): which character's base a session carries is not a plugin setting but the session's persona binding.

### When to choose it

Use it to give a session a durable, hand-editable body of setting and factual context without turning it into a document store the prompt cannot afford: the session pays for the facts doc on every turn, and the remaining docs are only names it can read on demand with the read tool. A session whose character has no facts doc contributes nothing rather than an empty block.

### What the block contains

| Part | Source |
|---|---|
| the facts text | the character's cataloged `facts.json`, injected whole |
| the doc hint | the name of every other cataloged doc, rendered as the `read` path `~/.lucky/knowledge/<charId>/<name>` |

The whole thing is one `<knowledge>…</knowledge>` block, and the hint line is omitted when the catalog holds nothing else. Both parts come from `loadKnowledgeContext(charId)`, so the console's memory panel and this prompt render the same base from the same files.

### Observable success and failures

The context contributes nothing — not an empty block — when a character has no facts content, which is also the state after a render fails: a failed read keeps the block the assembly already had rather than blanking a base the user could still be editing. A boot where the persona facade never resolves leaves the default character's base in place and logs a warn.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how one character's base reaches a synchronous prompt provider; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **A synchronous provider over an asynchronous store.** dsh evaluates a context's text provider synchronously, so the block comes from a per-session mirror of the rendered text; a session the mirror has not seen renders the default character's base and kicks off the render that replaces it.
- **Prewarmed, unlike a lazy cache.** Every config-bound session is rendered eagerly at apply, alongside the default character's base, so a restarted host does not show the wrong base for a step.
- **Character identity is the persona binding.** The plugin resolves it through lucky's persona facade rather than keeping its own map, so a persona switch moves both the card and the base.
- **The store is read through its owner.** Rendering goes through lucky's knowledge renderer, which is what keeps the panel, the boot seeding and this prompt on one definition of the block.
- **Failure keeps the last good text.** An unreachable facade or an unreadable base logs a warn and changes nothing, so a transient read error costs freshness, not content.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The whole plugin: the per-session block mirror, the refresh pass, the lazy module resolution, and the context registration |

### The mirror and its refresh

`refresh()` walks every session in the persona binding map, renders each one's base, and then swaps the mirror in one step — but only if the effect is still alive, so a disposal mid-read cannot write into a dead tree. The default character's own base comes from the same pass, through a probe session id that can never be real. `fill()` renders one session on demand when the assembly meets an id the mirror does not hold. `fs.watch` watches the knowledge tree recursively and `~/.lucky` for `config.json` writes (admitting the atomic write's temp names), with a short debounce coalescing a burst of events; either watch repeats the whole pass, which is what makes an edit on disk — or a persona switch — land.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the plugin-level contract is not enough.

- [`@lucky/memory`](../../packages/memory/memory/src/knowledge.ts) — the knowledge side of the store: the catalog, `knowledgeGraph`, the `<knowledge>` rendering and the docs hint, and the seeding of the default character's base.
- [`@lucky/persona`](../../packages/persona/persona/src/index.ts) — the session→persona resolution this plugin keys the base off.
- [`plugins/lucky-persona`](../lucky-persona/src/index.ts) — the sibling section rendering the same character's card.
- [Memory graph API](../../packages/api/server/src/rpc/org.ts) — the `memory.graph` RPC method the console's panel renders, over these same files.
- [Bundle patch](../lucky-bundle/cordis.patch.yml) — the composition rows, including this plugin's.
- [Monorepo guide](../../CLAUDE.md) — the `~/.lucky/` layout, and which stores belong to dsh.

-----

<a id="model-experience"></a>
## Model Experience

### The knowledge block

#### What the model sees

A dynamic context named `lucky:knowledge` at order 118, rendering `<knowledge>` with the character's facts text, followed by `Available knowledge docs (use read tool: ~/.lucky/knowledge/<charId>/<name>): …` when the catalog holds docs besides the facts. The block is absent entirely for a character without facts content, and a deployment-level assembly with no session renders the default character's base.

#### Token effect

The facts doc's full text on every turn, plus one line of doc names. No cap is applied here, so the size of that doc is the size of this context.

#### KV Cache effect

dsh carries a context as a runtime-context snapshot rather than a system-prompt section, so an edit to the base moves that snapshot's text and leaves the system-prompt prefix alone.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the base needs special care. They are current package constraints, not a task backlog.

- **Only the facts doc is injected** — every other cataloged doc is a name in the hint, so the model has to read it with the read tool before it can use it.
- **No size cap** — whatever the facts doc holds is prompt text on every turn of that session.
- **The mirror is refreshed by file watches, debounced** — an edit on disk or a persona switch triggers a re-read shortly after the watcher event rather than mid-step; a session the mirror has not seen renders the default character's base until its own render lands. A filesystem that delivers no watch events does not refresh the mirror until the next boot.
- **One base per session** — the block is keyed by the session's persona binding, so a session cannot carry a second character's base.
- **A failed render is silent** — an unreachable persona facade or an unreadable base logs a warn and leaves the previous text, which means a persistent failure looks like a stale base rather than an error.
- **The base is rendered, not validated** — nothing here inspects the facts content, so whatever the JSON holds is what reaches the prompt.
- **The default character is resolved by a probe id** — an unbound session, and every deployment-level assembly, get the built-in default's base rather than nothing.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This plugin deliberately re-resolves the session→persona binding instead of asking the persona plugin what card it rendered, because the two run their own caches and a dsh context provider is synchronous, so there is no seam to read across. That means the two mirrors can disagree until the next watch event after a persona switch, and it is the accepted cost of not coupling the plugins. Two smaller things are worth keeping: the swap in `refresh()` is guarded by an alive check so a host teardown mid-read cannot repopulate the map, and the empty-string return from the renderer is what makes "no facts doc" mean "no block at all" — a change that made it return an empty wrapper would start paying tokens for nothing.

</details>
