---
name: lucky-knowledge
description: Curate the character knowledge base under ~/.lucky/knowledge/<charId>/, including lore, worldview and example dialogues, and keep facts.json — the one document injected into every prompt — short and high-signal. Use when the user asks the agent to remember character background or to write down example dialogues.
---

# Knowledge base

The character's knowledge base is a directory of plain files the agent owns:
`~/.lucky/knowledge/<charId>/`, with `charId` defaulting to `lucky`. The memory
panel renders it, and one document from it is already in context.

## Files

| File | Role |
|---|---|
| `facts.json` | The only document injected into every system prompt |
| `worldview.md` | The persona's worldview, empty until the user authors one |
| `dialogues.jsonl` | Example dialogues, one JSON object per line |
| `<name>.md` | Any further reference document |
| `catalog.json` | The index the panel reads |

`catalog.json` is an array of entries; a file missing from it is invisible to
the panel even though it sits on disk:

```json
[
  {
    "id": "lucky-worldview",
    "name": "世界观设定",
    "uri": "knowledge://lucky/worldview.md",
    "docType": "md",
    "filePath": "lucky/worldview.md",
    "importedAt": 1730000000000
  }
]
```

`filePath` is relative to `~/.lucky/knowledge/`, `id` is unique per character,
`docType` is the extension without the dot.

## Write a document

1. Write the file under `~/.lucky/knowledge/<charId>/` with the write tool.
2. Add its `catalog.json` entry, keeping the existing entries and their
   `importedAt` stamps intact.
3. Leave prose the user wrote alone unless the change was requested: default
   content is seeded only when a file is missing, so edits are expected to
   survive.

Keep `facts.json` short — a handful of compact lines about the environment and
the character's standing facts. Long material belongs in a document the agent
reads on demand, not in the document every turn pays for.

## Read

Read the files directly; there is no query API. `facts.json` is already in
context — do not re-read it to quote it back. Notes about the current
conversation belong to the `memory` tool, not here: this base is character
material that outlives any one session.
