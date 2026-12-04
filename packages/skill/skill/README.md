---
description: "Lucky's skill store and hub installer — the ~/.lucky/skills tree, multi-source fetch, install quarantine, and prompt loading — for maintainers wiring, auditing or extending how skills reach a model."
kind: "package-reference"
---

# @lucky/skill

English | [中文](README.zh.md)

## Summary

`@lucky/skill` owns `~/.lucky/skills/` — one directory per skill, `<name>/SKILL.md` with YAML frontmatter and a markdown body. It lists and parses the store, installs bundles fetched from any of seven registry adapters (skills.sh by default), quarantines a bundle that would escape the install directory or smuggle prompt injection into its SKILL.md, and renders a skill's body with the base-directory prefix and the skill-scoped placeholders. It is the store the engine's skill seam (`ctx.skillStore`, published by the lucky-skill plugin) serves beside the engine's own native skill rows; the model-facing catalog itself is dsh's. It includes no skill content of its own and no discovery outside this root.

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

The store is managed through the HTTP layer (`/api/v1/skills`) and the settings panel: list, search (local and hub), preview, install, update, uninstall, toggle. The backend imports it directly — `bootstrap/setup.ts` calls `initDefaultSkills()` as its `skills` phase, the skills route reads and writes through the engine's `ctx.skillStore` seam, and `@lucky/dsh-skill` registers the same directory on `ctx.skills` beside the engine's native rows.

### When to choose it

Use it when skills are installed through a hub and stored in lucky's own directory. When skills should come from a project directory or a dsh-native source instead, that is dsh's own discovery (`skill-filesystem` rows), which the lucky-skill plugin merges into `ctx.skillStore` read-only. Avoid adding a second skills root here: the store has exactly one (`USER_SKILLS_DIR`), and the engine's own registry is the place for anything else.

### Mount and configure

The dsh plugin row comes from the bundle patch:

```yaml
- id: lucky-skill
  name: '@lucky/dsh-skill'
```

Hub hosts are not configured here: a skill source is a `/api/v1/registry` source, resolved per call through `@lucky/registry`.

### What skill gives you

- **The store.** `USER_SKILLS_DIR`, `list()`, `get(name)`, `exists(name)`, `search(keyword)`, plus the integrity pair `verify(name)` / `verifyAll()` — directory, SKILL.md, validated frontmatter, and the source sidecar.
- **The hub.** `searchHub(query, baseUrl?)`, `downloadHub(id, baseUrl?)`, `install(hubId, registryId?, write?)`, `installSource(source, write?)`, `initDefaultSkills()`, `update(name)`, `uninstall(name)`.
- **The install pipeline.** `fetchSkillBundle(hubId, registryId?)` resolves the source adapter and runs the authoritative quarantine (path traversal + prompt-injection scan) before anything can be written; `install` / `installSource` take the final write as a callback, defaulting to lucky's own store. A store adapter receives only already-quarantined files.
- **The bundle writer.** `writeSkillBundle(name, files, source)` — the default write callback: re-checks path containment defensively, then writes the files plus the `.skill-source.json` sidecar.
- **Prompt helpers.** `preprocessSkillContent(content, skillDir?, sessionId?)`, `validate(content)`.
- **The toggles.** `setDisabled(name, enabled)` rewrites the skill's own `disable-model-invocation` frontmatter — the provider's switch, so the state reads the same on every surface — and `InstalledSkill.enabled` reports it.
- **The adapters.** `SKILL_ADAPTERS` and the `SkillSourceAdapter` contract from `@lucky/skill/sources/index.js` and `/sources/types.js`.

### Observable success and failures

An install either lands a complete directory or refuses: a bundle whose file path resolves outside the install directory, or whose SKILL.md matches an injection pattern, fails quarantine and nothing is written; an existing directory is never overwritten (uninstall first). A lenient parse means a SKILL.md with a missing or malformed frontmatter still lists — the name falls back to the directory name and the description to the first non-heading line — while `verify()` reports the frontmatter problem as an integrity issue rather than hiding the skill.

A disabled skill is invisible to the model — the provider filters it from the index and the skill tool's loader never serves its body. A `modelInvocable: false` entry is filtered the same way. The engine seam's `get()` returns the parsed SKILL.md body verbatim, exactly as the detail view has always shown it; placeholder substitution belongs to the model-load path, not this read.

The catalog the model reads is dsh's, not this service's: `plugins/lucky-skill` mounts `@deepseek-ai/dsh-skill-filesystem` over the skills root, and dsh's `tool-skill` renders the `<available_skills>` index and serves the per-skill body. What lives here is the hub round-trip and the on-disk store — install writes files, the provider's watcher picks them up, and `frontmatter.ts` applies the provider's own parsing rules so both sides agree on what a skill is.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the store's shape, the adapter dispatch and the prompt path; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

- **The directory is the store.** `~/.lucky/skills/<name>/SKILL.md` is what a user can read, edit and delete by hand; nothing is mirrored into a second format that can drift. The sidecar `.skill-source.json` records only what the file cannot carry (where it came from, when).
- **One fetch, one gate, one default writer.** `fetchSkillBundle` is the only path from a hub id to files, and it quarantines before returning, so no store adapter has to reimplement the security scan. The final write is a callback: `writeSkillBundle` is the default that lands files in this store, while an engine adapter passes its own writer. Native rows belong to the engine's registry and are merged read-only by the plugin; lucky's own rows always win a name collision.
- **Adapters are the only source vocabulary.** `@lucky/registry` and this package both import `SKILL_ADAPTERS`, so adapter selection is never duplicated and a new source is one module plus one map entry.
- **Quarantine before any write.** Both checks run over the whole bundle before the first byte lands, so a hostile bundle leaves no partial directory behind.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Store scan and parse, hub search/download, authoritative fetch + quarantine, bundle write, integrity checks, default bootstrap |
| [`src/frontmatter.ts`](src/frontmatter.ts) | SKILL.md frontmatter by dsh's provider rules — the split, the lenient field fallbacks, the invocation switch |
| [`src/sources/index.ts`](src/sources/index.ts) | The `SKILL_ADAPTERS` map — the single dispatch table for every source |
| [`src/sources/types.ts`](src/sources/types.ts) | `SkillAdapter` discriminator, `SkillBundle`, and the `SkillSourceAdapter` contract |
| [`src/sources/skillsh.ts`](src/sources/skillsh.ts) | skills.sh-compatible hub: `/api/search`, `/api/download/<owner>/<repo>/<slug>` |
| [`src/sources/github.ts`](src/sources/github.ts) | Multi-vendor GitHub skill taps via the Contents API, with trust ranking per repo |
| [`src/sources/claude-marketplace.ts`](src/sources/claude-marketplace.ts) | `.claude-plugin/marketplace.json` indexes; fetch delegates to the GitHub adapter |
| [`src/sources/clawhub.ts`](src/sources/clawhub.ts) | ClawHub: slug search, version download, SKILL.md only |
| [`src/sources/lobehub.ts`](src/sources/lobehub.ts) | LobeHub agent marketplace, converting each agent JSON into a SKILL.md on the fly |
| [`src/sources/well-known.ts`](src/sources/well-known.ts) | `.well-known/skills/index.json` discovery from a URL query |
| [`src/sources/url.ts`](src/sources/url.ts) | A direct SKILL.md URL, redirect-guarded, plus its referenced support files |
| [`src/sources/support-files.ts`](src/sources/support-files.ts) | The allowlisted `references/templates/scripts/assets/examples` reference scan, fail-closed on traversal |

### The store and its write path

`list()` scans the registered roots (one: `USER_SKILLS_DIR`), taking a root-level `SKILL.md` and every `<child>/SKILL.md`, parsing each leniently and deduplicating by name with the earliest root winning. `fetchSkillBundle` resolves a hub id through its source adapter and refuses the whole bundle if a path escapes the install directory or a SKILL.md matches an injection pattern; `install()` then hands the quarantined files to its writer, which defaults to `writeSkillBundle` — a defensive containment re-check, the files, and the `.skill-source.json` sidecar. The lucky-skill plugin publishes these rows beside the engine's own skill registry as `ctx.skillStore` — through the default preset's standing scope, since a scope-less read would miss native discovery contributions — and never writes the engine's rows.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`plugins/lucky-skill`](../../../plugins/lucky-skill/src/index.ts) — the `ctx.skills` registration, the `ctx.skillStore` service and the filesystem watcher.
- [`@lucky/registry`](../../registry/registry/src/index.ts) — source resolution (`effectiveSources`, `sourceBaseUrl`, `resolveSkillAdapter`) and the cross-source search this package installs from.
- [`@lucky/util-core`](../../util/core/src/scan.ts) — `hasInjectionPattern`, the quarantine scan.
- [skill domain README](../README.md) — the family map.
- [Root README](../../../README.md) — the monorepo layout and the backend/desktop/dsh split.

-----

<a id="model-experience"></a>
## Model Experience

### The available-skills index

#### What the model sees

The index is dsh's, not this package's. dsh's `tool-skill` renders the `<available_skills>` list from `ctx.skills` and serves each body through the `skill` tool; this package decides what files that provider finds and what each one's frontmatter says. A skill whose frontmatter carries `disable-model-invocation` is filtered out of the index by the provider — the same switch `setDisabled` writes.

#### Token effect

The index text enters the assembled prompt; the per-skill body enters only when the skill tool loads it, and stays in that tool result.

#### KV Cache effect

Unchanged skills reproduce an identical index. Adding, removing, or re-describing a skill changes the listing text and the reusable prefix from the first changed entry.

### Loaded skill bodies

#### What the model sees

A loaded skill arrives as a tool result: a `Base directory for this skill: <dir>` prefix, then the body with `${CLAUDE_SKILL_DIR}` and `${CLAUDE_SESSION_ID}` expanded. A disabled or non-model-invocable skill loads as `null` — the same outcome as a missing one.

#### Token effect

The full body is retained in the tool result until compaction.

#### KV Cache effect

Append-only; a newly loaded body follows the reusable request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what this package cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **One entry, subpaths beside it** — the package's entry is `src/index.ts`, imported as `@lucky/skill`; every further module stays a subpath import (`@lucky/skill/sources/types.js`).
- **One root only** — the store is exactly `~/.lucky/skills`; project-local or user-directory discovery is dsh's `skill-filesystem`, merged read-only into `ctx.skillStore` as unmanaged rows. The skills lucky's own tree carries (`.agents/skills` above the app package) reach the model as a second root of that same provider (`PROJECT_SKILLS_DIR`).
- **Install refuses rather than repairs** — an existing directory, a quarantine hit, or an empty hub reply all abort the install; there is no merge, diff, or partial-install mode.
- **Hub ids are positional** — `install()` derives the skill's directory name from the last path segment of the hub id, and `downloadHub` rejects anything that is not exactly `owner/repo/slug`.
- **The agent-facing catalog is not built here** — this package supplies the store and the body loader; the listing the model reads is dsh's `ctx.skills`, whose own `catalogDescriptionMaxLength` (500 by default) is where a description gets truncated.
- **Native-registry reads are best-effort** — a failing registry read logs and falls back to this store, so a dsh-native skill can be missing from the panel for a turn without any visible error.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. The package's entry is `src/index.ts` (`@lucky/skill`); its further modules are subpath imports.

</details>
