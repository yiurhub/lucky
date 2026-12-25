---
name: lucky-knowledge
description: Curate a character's knowledge base under ~/.lucky/knowledge/<charId>/ — lore, worldview and example dialogues — and keep facts.json, the one document injected into every turn, short and high-signal. Use when the user asks the agent to remember character background or to write down example dialogues.
---

# Knowledge base

A character's knowledge base is a directory of plain files the agent owns:
`~/.lucky/knowledge/<charId>/`. `<charId>` is the **session's persona** — the id
bound in `~/.lucky/config.json`, else the persona the session itself carries,
else the default one. Different characters keep separate bases; the session's
own base is the one in context and the one the memory panel shows.

## Files

| File | Role |
|---|---|
| `facts.json` | The only document injected into every turn |
| `worldview.md` | The character's worldview, empty until the user authors one |
| `dialogues.jsonl` | Example dialogues, one JSON object per line |
| `<name>.md` | Any further reference document |
| `catalog.json` | The index both readers go through — the panel's and the prompt's |

`catalog.json` is an array of entries, and the panel is not the only thing
reading it: the system prompt's `<knowledge>` block is assembled from the same
list. A file missing from it is invisible to the panel; a `facts.json` missing
from it (or unreadable at the path its entry names) takes the whole block with
it — the list of document names the block carries is appended only once facts
were found — and nothing along that path reports the loss:

```json
[
  {
    "id": "<charId>-worldview",
    "name": "世界观设定",
    "uri": "knowledge://<charId>/worldview.md",
    "docType": "markdown",
    "filePath": "<charId>/worldview.md",
    "importedAt": 1730000000000
  }
]
```

`filePath` is relative to `~/.lucky/knowledge/` — that is what both readers
load. `name` and `docType` are what the panel displays (`docType` is a free
label; the seeded documents use `markdown`, `jsonl` and `json`). `id` is unique
per character, `uri` is the entry's own name for the document and is read by
nobody, and `importedAt` is bookkeeping — keep all three as they are.

## Write a document

1. Write the file under `~/.lucky/knowledge/<charId>/` with the write tool.
2. Add its `catalog.json` entry, keeping the existing entries and their
   `importedAt` stamps intact. Only the default character's base is ever
   seeded, so for any other one the directory and its `catalog.json` are yours
   to create.
3. Leave prose the user wrote alone unless the change was requested: a seeded
   file is written only when it is missing, so edits to those survive.

Keep `facts.json` short — a handful of compact lines about the character and the
environment it stands in. Long material belongs in a document the agent reads on
demand, not in the document every turn pays for.

## Read

Read the files directly — the panel's read of the same base is the provider RPC
method `memory.graph` (`POST http://127.0.0.1:14521/api/memory/graph` with body
`{"rpcId":"","payload":{"args":{"input":{"session":"<id>"}}}}`), not a tool.
Only `facts.json` is already in context, with the cataloged documents' names
beside it; their bodies are not, so read the one you are answering from instead
of quoting the facts back. Notes about the current conversation belong to the
`memory` tool, not here: this base is character material that outlives any one
session.
