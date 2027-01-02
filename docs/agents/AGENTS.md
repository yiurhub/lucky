# AGENTS.md — The documentation standard

This file defines lucky's documentation structure, writing rules, and maintenance duties. It mirrors dsh's `docs/AGENTS.md` in scope and tone, adjusted to lucky's two documentation trees.

## Two trees

| Tree | Audience | Language | Built? |
|---|---|---|---|
| `docs/guide`, `docs/api`, `docs/examples`, `docs/reference` | plugin authors (inside the console's 插件开发 page) | zh-CN | yes — native manifest (`pnpm build:docs`) |
| `docs/agents/` + root `AGENTS.md` | coding agents and maintainers working on the repository itself | English | no — outside `docs/site.json` |
| `README.md` + `README.zh.md` in every package/app/domain | package consumers and maintainers | en + zh pair | no |

Do not mix the trees: plugin-author content goes in the markdown docs tree (`docs/site.json` defines its navigation); repository-internal design and process material goes in `docs/agents/`; package-specific facts live in that package's README pair and are linked, never restated.

## Document structure

Each document owns one subject. Describe its own subject at the detail a reader needs and name child topics by purpose only; link to the owning child document for lower-level detail. A reference may be exhaustive about its own subject. Keep testing mechanisms and fixtures at the lowest owning level.

Classify every document as a tutorial or a reference. Tutorials follow an ordered path to an outcome and introduce only what each step needs. References define a lookup scope and current behavior without a teaching sequence.

## Writing rules

- One home per fact. If a fact changes, exactly one document owns it; other documents link to that home instead of copying it.
- Current-state prose. Describe what the code does now, never the history of how it got there.
- One physical line per paragraph in Markdown sources (no hard wraps mid-paragraph); tables and lists are fine.
- Use direct, concrete terms. Name the actual thing (`response fields`, `JSON validation`, `ESM exports`) before reaching for `shape`, `boundary`, or `contract`; keep `contract` for obligations callers and implementers rely on, and `boundary` for a literal process, wire, security, or lifecycle edge.
- State behavior, failure modes, timing, ownership, and safe-use constraints. Do not narrate control flow, restate code, or preserve review history.
- Every command, path, and API name must exist in the repository. Verify by reading the source before writing it down.
- Code blocks use language fences (`ts`, `sh`, `yaml`, `json`); shell snippets assume the repo root unless a `cd` is shown.

## README pairs and hashes

Every package (`packages/*/*`), app (`apps/*`), built-in plugin (`plugins/*`), and domain directory carries `README.md` and `README.zh.md` in dsh's section format (purpose, surface, behavior, configuration) plus `README.i18n.yaml`. After editing either side, bring the other along and re-record both blob hashes:

```sh
git hash-object packages/<domain>/<name>/README.md packages/<domain>/<name>/README.zh.md
```

Put the two hashes into the `README.md:` and `README.zh.md:` lines of `README.i18n.yaml`.

## Docs accompany code

A surface change updates, in the same change: the owning README pair (+ hashes), JSDoc on changed exports, and — when architecture, a plugin contract, or a user-visible behavior changed — the owning `docs/agents/*.md` or plugin-author markdown page. Mechanical or local edits need no extra document.

## Where to put what

| Topic | Home |
|---|---|
| Repository layout, commands, build/release pipeline | `docs/agents/development.md` |
| System design: layers, contracts, data flow, on-disk layout | `docs/agents/architecture.md` |
| Tests, fixtures, environments, verification | `docs/agents/testing.md` |
| Tokens, CSS modules, system components, motion | `docs/agents/web-styling.md` |
| Cordis Context/Service/effect model for lucky plugins | `docs/agents/cordis-primer.md` |
| Engineering rules (general/backend/frontend) | `docs/agents/core-guidelines/` |
| Failure-mode checklists by surface | `docs/agents/defensive-patterns/` |
| Step-by-step change recipes | `docs/agents/cookbook/` |
| Plugin-author guide (zh-CN site) | `docs/guide/`, `docs/api/`, `docs/examples/`, `docs/reference/` |
| Package-specific API and facts | that package's `README.md` / `README.zh.md` |
