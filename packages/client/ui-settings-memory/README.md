---
description: "The console's 记忆 page, contributed as a client plugin."
kind: "package-reference"
---

# @lucky/ui-settings-memory

English | [中文](README.zh.md)

## Summary

The console's 记忆 page, contributed as a client plugin. It presents lucky's
memory as the same L1 → L2 → L3 hierarchy used by TencentDB Agent Memory and its
Hermes integration:

- **L1 atoms** — individual memory-tool entries, USER profile entries and
  knowledge fact rows, each traceable back to its source text.
- **L2 scenes** — the source block that owns a group of atoms: the session's
  `MEMORY.md`, `USER.md`, a knowledge document, or the character facts file.
- **L3 profile/persona** — the cross-session USER profile and the bound
  character card.

The model lives in `src/memory/graph.ts` and is derived from the backend's
`GET /api/v1/memory/graph` payload. No second storage exists: the notes,
knowledge files and persona card remain the source of truth.

## UI

- The layer tabs are the page filter; selecting L1 shows atom labels, L2/L3
  stay as context.
- The SVG graph is a fixed 1000 × 640 hierarchy, not a force simulation: atoms
  sit under their scene, scenes support the profile/persona.
- The right rail is the readable index of the same graph; search and keyboard
  navigation select nodes without hunting the canvas.
- Motion is limited to hover/selection and the animejs count-up; reduced motion
  is respected.

## Files

| File | Role |
|---|---|
| `src/memory-panel.tsx` | Page shell, loader, layer tabs, index, detail sidebar |
| `src/memory/graph.ts` | L1/L2/L3 derivation, edge model, scene totals |
| `src/memory/brain-graph.tsx` | Layered SVG renderer and interactions |
| `src/memory-panel.module.css` | Token-only styling and responsive layout |
