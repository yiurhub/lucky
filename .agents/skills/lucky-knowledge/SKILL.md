---
name: lucky-knowledge
description: Curate a character's knowledge base under ~/.lucky/knowledge/<charId>/ — lore, worldview and example dialogues — and keep facts.json, the one document injected into every turn, short and high-signal. Use when the user asks the agent to remember character background or to write down example dialogues.
---

# Knowledge base

A character's knowledge base is a directory of plain files the agent owns:
`~/.lucky/knowledge/<charId>/`. `<charId>` is the **session's persona id** — the
binding in `~/.lucky/config.json`; a session with no binding uses the default
persona. Different characters keep separate bases; the session's own base is the
one in context and the one the memory panel shows.

## Files

| File | Role |
|---|---|
| `facts.json` | The only document injected into every turn |
| `worldview.md` | The character's worldview, empty until the user authors one |
| `dialogues.jsonl` | Example dialogues, one JSON object per line |
| `<name>.md` | Any further reference document |
| `catalog.json` | The index the panel reads |

`catalog.json` is an array of entries; a file missing from it is invisible to
the panel even though it sits on disk:

```json
[
  {
    "id": "<charId>-worldview",
    "name": "世界观设定",
    "docType": "markdown",
    "filePath": "<charId>/worldview.md",
    "importedAt": 1730000000000
  }
]
```

`filePath` is relative to `~/.lucky/knowledge/` — that is what the panel loads.
`name` and `docType` are what it displays (`docType` is a free label; the seeded
documents use `markdown`, `jsonl` and `json`). `id` is unique per character and
`importedAt` is bookkeeping — keep both as they are.

## Write a document

1. Write the file under `~/.lucky/knowledge/<charId>/` with the write tool.
2. Add its `catalog.json` entry, keeping the existing entries and their
   `importedAt` stamps intact.
3. Leave prose the user wrote alone unless the change was requested: default
   content is seeded only when a file is missing, so edits survive.

Keep `facts.json` short — a handful of compact lines about the character and the
environment it stands in. Long material belongs in a document the agent reads on
demand, not in the document every turn pays for.

## Read

Read the files directly; there is no query API. The base is already in context —
do not re-read it to quote it back. Notes about the current conversation belong
to the `memory` tool, not here: this base is character material that outlives
any one session.
