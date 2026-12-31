---
description: "Lucky's curated notes layer on dsh — the USER.md and per-session MEMORY.md files injected as a runtime context, plus the model-callable memory tool that edits them."
kind: "package-reference"
---

# @lucky/dsh-memory

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-memory` is the model-facing half of lucky's curated notes. It registers the `lucky:memory` dynamic context, whose text is a `<notes>` block holding the cross-session user profile and the session's own notes — each with its character budget spelled out in the header — and it registers the `memory` tool on `ctx.tools` with add / replace / remove semantics plus an atomic batch. The files ARE the store: `~/.lucky/memory/USER.md` holds the shared profile, `~/.lucky/memory/<sid>/MEMORY.md` one session's notes, both owned by `@lucky/memory`'s notes store and hand-editable, and both the same files the console's memory panel reads — nothing is mirrored into a second place that can drift. Session identity comes from dsh's own seams: the assembly's agent for the context, the initiating agent for the tool.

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
- id: lucky-memory
  name: '@lucky/dsh-memory'
```

The plugin declares `inject: ['systemPrompt', 'tools', 'toolCatalog']` and takes no options (`Config` is an empty object): the layout, the parser and the budgets live in lucky's notes store, so the plugin and the backend API read and write the same files the same way. Use it when an agent should remember across turns and across sessions — the notes are re-injected on every turn of their scope, while the model decides what is worth keeping. It is the curated layer, not a knowledge base: the shared profile is one file for the whole deployment, and the per-session notes belong to their session alone.

The plugin also registers its two tool rows with the tools plugin's `toolCatalog` service, non-toggleable: the console lists `memory` and `memory_search`, but lucky's tool store gates nothing here — the tools are registered unconditionally on every host boot.

| `memory` tool parameter | Meaning |
|---|---|
| `target` | `memory` (this conversation's own notes, 2200 content characters) or `user` (the profile every session shares, 1375); defaults to `memory` |
| `action` | `add` / `replace` / `remove` for a single operation |
| `content` | entry content, required for `add` / `replace` |
| `old_text` | a short unique substring identifying the whole entry a `replace` / `remove` targets |
| `operations` | a batch of `{action, content?, old_text?}` applied atomically in one call; the character limit is checked on the final result, so one call can free room and add |

The tool answers JSON: `ok`, `target`, `charCount`, `charLimit`, `entryCount`, `currentEntries` on a refusal, and a `note`. `reason` is one of `empty`, `not_found`, `ambiguous`, `limit`, `blocked` or `no-session` — an `add` that would pass the budget is rejected with the entries as they stand, so the model can reissue the change as one batch.

### Observable success and failures

A write goes to disk first and to the prompt mirror second, so a file the process cannot write throws and the tool reports the failure rather than pretending the note was saved. Content that trips the injection-pattern scan is refused on write; an entry that somehow reached the file anyway renders as `[BLOCKED: …]` in the prompt instead of its text. A call with no initiating session writes nothing and answers `no-session`, because per-session notes have no scope to land in.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the notes reach a synchronous prompt provider; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **The file is the store.** Nothing is cached as the source of truth: the store owns the layout (`USER.md`, `<sid>/MEMORY.md`), the parser (one bullet per line, headings and duplicates collapsing away) and the budgets, and the plugin only ever goes through it.
- **A synchronous provider over an asynchronous store.** dsh evaluates a context's text provider synchronously, so the prompt renders from an in-memory mirror of those files — seeded at apply, refreshed when the notes tree changes (`fs.watch` recursive on `~/.lucky/memory`, debounced, which is what lets a hand edit reach the next turn) and rewritten by every tool write.
- **Session identity comes from dsh, not from bookkeeping.** The context reads the assembly's agent; the tool reads the initiating agent, which dsh's loop attributes on every call, so one globally registered tool still knows which session it writes for.
- **One writer assumption.** The tool is the only writer the plugin owns, so the mirror is authoritative between syncs; the notes watcher is the only path by which an outside write becomes prompt text.
- **Failure stays soft.** A notes read that throws logs a warn and leaves the mirror as it was — the prompt loses freshness, never correctness.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The whole plugin: the prompt block, the mirror and its notes watch, the three single operations, the batch applier, the `memory` tool definition, and the catalog rows it publishes |

### The operations

Every operation renders the same shape: trim the input, refuse empty content, scan new content for injection patterns, match `old_text` against the entries. A match that hits more than one *distinct* entry is `ambiguous` rather than a guess, and no match is `not_found` — both answer with the current entries so the model can correct itself. `add` treats an already-present entry as a success with `duplicate — no change`; the batch skips such an add silently instead, since a batch is usually a consolidation.

The budget check is the same everywhere: the prospective entry list is measured and, when it passes, the whole scope is rewritten through the store. Over the budget, the plugin counts the failure and, from the fourth one inside a 90-second window, answers `terminal` with a note telling the model to stop retrying memory in this turn and save the fact later. The window is what keeps one stubborn turn from spending its calls on a full store.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`@lucky/memory`](../../packages/memory/memory/src/notes.ts) — the notes store behind every read and write here: the file layout, the parser, the budgets, and the cleanup that drops a deleted session's own notes.
- [`@lucky/util-core`](../../packages/util/core/src/scan.ts) — `hasInjectionPattern`, the scan a write is refused by and a read renders the placeholder from.
- [`plugins/lucky-knowledge`](../lucky-knowledge/src/index.ts) — the sibling context, injected from the same section of the prompt.
- [Memory graph API](../../packages/api/server/src/rpc/org.ts) — the `memory.graph` RPC method the console's panel renders, over these same files.
- [Monorepo guide](../../CLAUDE.md) — the `~/.lucky/` layout, and which stores belong to dsh.

-----

<a id="model-experience"></a>
## Model Experience

### The notes block

#### What the model sees

A dynamic context named `lucky:memory` at order 119, rendering a `<notes>` block: `# MEMORY (your personal notes)` with the session's entries, then `# USER (user profile)` with the shared ones, each header carrying its usage as a percentage of the budget and as raw characters. Nothing is contributed when both are empty, and an assembly with no session renders the profile alone.

#### Token effect

Every entry of both scopes, on every turn of their scope, plus the two headers — the budget is a character cap rather than a token cap, and it is the whole cost of the block. dsh carries a context as a runtime-context snapshot rather than a system-prompt section, so a note write moves that snapshot's text and leaves the system-prompt prefix alone.

### The memory tool

#### What the model sees

One tool, `memory`, with the parameter shape above and a description that states the targets, the batch-first guidance, the matching rule for `old_text`, and what to do when the store is full.

#### Token effect

One tool definition in every request while it is registered, plus the JSON result of each call. Append-only: the definition is fixed for the life of the registration, and results join the conversation as ordinary tool output.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the notes need special care. They are current package constraints, not a task backlog.

- **Hard character caps** — 2200 for a session's own notes and 1375 for the shared profile, measured on content characters; an add past the cap is rejected with the entries as they stand, and the batch is the way out because it is checked only on the final result.
- **The failure counter is per process, not per session** — four over-budget results inside 90 seconds (from any session) make the next one `terminal`, telling the model to stop retrying memory this turn.
- **A hand edit reaches the prompt after the notes watcher fires** — the context renders from the mirror, refreshed by a debounced `fs.watch` on `~/.lucky/memory`; the tool is the only writer that updates it immediately. A filesystem that delivers no watch events only refreshes the mirror on the next boot or tool write.
- **Content is scanned, not sanitised** — a write that trips the injection-pattern scan is refused outright; a blocked entry already on disk renders as the `[BLOCKED: …]` placeholder, and the model is told to remove it rather than act on it.
- **`memory` is per session by construction** — a call with no initiating session is refused (`no-session`) instead of falling back to a shared scope, and the cleanup that drops a deleted session's notes deliberately leaves the shared profile alone.
- **Registration is unconditional** — the tool is registered on every host boot, and dsh refuses a duplicate name within the same layer, so a second definition of `memory` there fails this plugin's apply rather than shadowing it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Watch the two numbers that look like one. The header a model reads is built from the rendered bullet text, while the budget the tool enforces is measured on the content characters, so a near-full block can show a count slightly above the limit the tool reports — they are different measurements of the same list, and neither is wrong. The second thing to keep is the single-writer assumption: the mirror is only as fresh as the last sync, and any new code path that writes notes without going through the persist path silently desynchronises the prompt until the watcher catches up. The fail counter is deliberately global rather than per session — it is a "this turn is burning calls" guard, not an accounting of any one session's store.

</details>
