---
description: "Lucky's two prompt-facing stores — the curated notes files and the flat-file knowledge base — for maintainers wiring, reading or migrating what an agent remembers."
kind: "package-reference"
---

# @lucky/memory

English | [中文](README.zh.md)

## Summary

`@lucky/memory` owns the two stores that feed an agent's prompt. The curated notes are markdown files under `~/.lucky/memory` — `USER.md` for the cross-session profile, `<sid>/MEMORY.md` for one session's own notes — read as single-line bullet entries with a per-scope character budget. The knowledge base is the flat-file tree under `~/.lucky/knowledge/<charId>/`, whose `facts.json` is the only document injected into the system prompt; every other cataloged doc is listed by name for on-demand reading. The files ARE the store: hand-editable, read by the console's memory panel, and never mirrored into a dsh storage domain. It includes no model-facing tool and no prompt section — those live in the consuming plugins.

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

Two dsh plugins and two backend call sites consume it. `@lucky/dsh-memory` renders the notes as a `<notes>` prompt context and registers the `memory` tool; `@lucky/dsh-knowledge` renders the knowledge facts as a `<knowledge>` context; the memory method (`memory.graph` on the provider RPC surface) joins notes, knowledge and persona cards for the console panel; and `bootstrap/setup.ts` calls `initKnowledge()` as its `knowledge` boot phase. Because parsing, budgeting and paths live here, the plugin and the backend read and write the same files the same way.

### When to choose it

Use it whenever something must read or write these files — a new prompt section, a new panel, a migration. Do not add a second parser or a second path constant: one owner keeps every reader on the same layout, and a divergence here silently changes what the model remembers.

### Mount and configure

The dsh plugin rows come from the bundle patch:

```yaml
- id: lucky-knowledge
  name: '@lucky/dsh-knowledge'

- id: lucky-memory
  name: '@lucky/dsh-memory'
```

There is nothing to configure. The character budgets and the directory layout are code, not config — they are not runtime-variable, and a knob for them would be a knob nobody turns.

### What memory gives you

- **The notes store.** `Target` (`'memory' | 'user'`), `ENTRY_LIMITS`, `NOTES_DIR` (the notes root), `notesFile(target, sid)`, and the entry-level API: `readEntries`, `writeEntries`, `readAllEntries`, `parseEntries`, `renderEntries`, `serializeEntries`, `entriesChars`.
- **The knowledge base.** `knowledgeGraph(charId?)`, `loadKnowledgeContext(charId?)`, `initKnowledge()` and `ensureDefaultKnowledge`.
- **The seed content.** `DEFAULT_FACTS`, `DEFAULT_WORLDVIEW_MD` and `DEFAULT_DIALOGUES_JSONL` from `default-knowledge.ts` — defaults as data, so the seeding logic holds no inline text.

### Observable success and failures

A missing notes file reads as an empty list, never an error — the first `add` through the memory tool creates it. `readEntries` collapses blank lines, headings and duplicates, so a hand-edit cannot double an entry, and an entry containing a newline re-serializes with that newline collapsed to a space, because an entry is one bullet by definition.

Writing the user profile creates `~/.lucky/memory/` on demand; writing a session's notes creates that session's directory. `initKnowledge()` creates the base and seeds the three default documents **only when each file is missing** — a doc the user has edited is never overwritten, and a catalog entry is added only for a file that was actually written, so an existing `importedAt` stays put. Other character ids are never touched.

`loadKnowledgeContext(charId)` returns `''` when the facts document is empty or unreadable, and the plugin then contributes no prompt text at all — an unconfigured knowledge base costs nothing. When facts exist, the rendered block is `<knowledge>…</knowledge>` with the fact content plus a one-line hint listing the other docs by name and their read path.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the on-disk shapes and the seeding rules; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

- **The file is the store.** No index, no database, no mirror. A user can `cat` their notes, and a hand-edit reaches the next turn because the readers re-read the files.
- **Entries are lines.** The whole notes API is a line-level split and rejoin, which is what makes a hand-edited file indistinguishable from a tool-written one.
- **Defaults are data.** `default-knowledge.ts` holds the seed text, so the seeding logic in `knowledge.ts` is pure mechanism and the content is a value someone can change without reading the code path.
- **Paths are computed once.** Every path derives from `getLuckyDir()`, so a changed lucky home moves both stores together.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Barrel — re-exports the notes store, the knowledge base and the seed defaults |
| [`src/notes.ts`](src/notes.ts) | Notes files, the entry parser/renderer pair, the per-scope budgets, and the all-scopes read the prompt mirror seeds from |
| [`src/knowledge.ts`](src/knowledge.ts) | The knowledge catalog, the facts renderer, and the seeding path |
| [`src/default-knowledge.ts`](src/default-knowledge.ts) | The three default documents seeded into a fresh install |

### Layout and budgets

`notesFile('user', '')` is `~/.lucky/memory/USER.md`; `notesFile('memory', sid)` is `~/.lucky/memory/<sid>/MEMORY.md`. `ENTRY_LIMITS` caps the memory scope at 2,200 characters and the user scope at 1,375 — the limits the memory tool enforces, and the denominators the prompt block renders as percentages.

The knowledge base is `~/.lucky/knowledge/<charId>/` with a `catalog.json` index of `{id, name, uri, docType, filePath, importedAt}` entries. `knowledgeGraph(charId)` reads every cataloged file and splits the one whose path ends in `facts.json` out of the general docs; `loadKnowledgeContext` keeps only that facts content for the prompt.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`plugins/lucky-memory`](../../../plugins/lucky-memory/src/index.ts) — the `<notes>` prompt context, the `memory` tool, the injection quarantine and the mirror refresh.
- [`plugins/lucky-knowledge`](../../../plugins/lucky-knowledge/src/index.ts) — the `<knowledge>` prompt context and its refresh timer.
- [`@lucky/api-server`](../../api/server/src/rpc/org.ts) — the `memory.graph` RPC method, the console panel's read.
- [memory domain README](../README.md) — the family map.
- [Root README](../../../README.md) — the monorepo layout and the on-disk `~/.lucky/` tree.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `@lucky/dsh-memory` and `@lucky/dsh-knowledge`, which own the prompt sections and the tool.

### The notes block

#### What the model sees

A `<notes>` block holding up to two titled sections — `MEMORY (your personal notes)` for the assembling session and `USER (user profile)` for the cross-session profile — each with a usage percentage, its character count and its limit, followed by the bullets. A deployment-level assembly with no session renders the profile alone; an empty store renders no block at all. An entry matching an injection pattern renders as a quarantine placeholder instead of its content.

#### Token effect

The notes text enters the assembled prompt on every turn of that scope. The budget caps keep it bounded by construction.

#### KV Cache effect

Unchanged notes reproduce identical text. A tool write, a hand-edit reaching the refresh, or a quota percentage change alters the next assembled system message and its reusable prefix.

### The knowledge block

#### What the model sees

A `<knowledge>` block containing the facts document, followed by a one-line hint listing the other cataloged docs by name and their read path. Empty facts render nothing.

#### Token effect

The facts text plus the doc-name hint enter every assembled prompt.

#### KV Cache effect

Stable while the facts document is unchanged; editing it changes the prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what this package cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **Budgets are code, not config** — `ENTRY_LIMITS` is a constant; changing a limit is a code change, and the prompt percentages move with it.
- **Only facts reach the prompt** — every other document is a name in a hint line; reading one means the model issuing a read against `~/.lucky/knowledge/<charId>/<name>`.
- **Notes are pruned only through the callers** — `forgetSessionNotes(sid)` and `pruneSessionNotes(keep)` delete session note directories (session delete, agent removal and the boot prune call them), but the knowledge catalog never drops an entry: nothing in this package deletes one.
- **Entries are single-line** — a newline inside an entry collapses to a space on serialize, so multi-line notes are not representable.
- **One character's base per call** — `loadKnowledgeContext(charId = 'lucky')` renders exactly one character's facts; the knowledge plugin passes the session's own persona binding, so the default applies only to a caller that names no character.
- **The notes parse is textual** — duplicate detection is exact string equality after trimming; two entries that differ only in punctuation both survive.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. The memory plugin's mirror is the only writer of the notes text it renders, so a write and a timer refresh can interleave; the tool's persist path updates the mirror after the disk write for exactly that reason.

</details>
