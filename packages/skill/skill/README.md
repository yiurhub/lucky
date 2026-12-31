---
description: "Lucky's skill store and hub installer — the ~/.lucky/skills tree, multi-source fetch, install quarantine, and prompt loading — for maintainers wiring, auditing or extending how skills reach a model."
kind: "package-reference"
---

# @lucky/skill

English | [中文](README.zh.md)

## Summary

`@lucky/skill` owns the skill hub round-trip and the two roots lucky registers with the agent layer: `~/.lucky/skills/` (one directory per skill, `<name>/SKILL.md`) and the tree's `.agents/skills`. It fetches bundles from any of seven registry adapters (skills.sh by default), quarantines a bundle that would escape the install directory or smuggle prompt injection into its SKILL.md, seeds the default skill source on first boot (`initDefaultSkills`) through the agent layer's `ctx.skillStore.install`, and compares an installed skill against its recorded upstream bundle to detect and apply updates (`checkSkillUpdate`, `updateSkill`). Discovery, parsing, catalog and enable/disable/uninstall belong to the agent layer's skill service (`ctx.skillStore`, published by the lucky-skill plugin over dsh's registry). It includes no skill content of its own.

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

The console manages skills through the provider RPC layer (`skillStore.*`) and the settings panel: list, search (local and hub), preview, install, uninstall, toggle — every catalog read and store write goes through the engine's `ctx.skillStore` seam. The backend imports this package directly for the hub surface and the first-boot seed: the agent boot hook calls `initDefaultSkills(write)` with the contract seam's `skillStore.install`, and `@lucky/dsh-skill` registers the same directory on `ctx.skills` beside the engine's native rows.

### When to choose it

Use it when skills are installed through a hub and stored in lucky's own directory. When skills should come from a project directory or a dsh-native source instead, that is dsh's own discovery (`skill-filesystem` rows), which the lucky-skill plugin merges into `ctx.skillStore` read-only. Avoid adding a second skills root here: the store has exactly one (`USER_SKILLS_DIR`), and the engine's own registry is the place for anything else.

### Mount and configure

The dsh plugin row comes from the bundle patch:

```yaml
- id: lucky-skill
  name: '@lucky/dsh-skill'
```

Hub hosts are not configured here: a skill source is a `registry.*` source, resolved per call through `@lucky/registry`.

### What skill gives you

- **The roots.** `USER_SKILLS_DIR` and `PROJECT_SKILLS_DIR` — the two directories lucky registers with dsh's skill provider.
- **The hub.** `searchHub(query, baseUrl?)`, `downloadHub(id, baseUrl?)`, `install(hubId, registryId, store)`, `installSource(source, store)`, `initDefaultSkills(store)` — `store` is the agent contract's `AgentSkillStoreService`.
- **The update path.** `checkSkillUpdate(row)` re-fetches `row.upstream` through the same adapter and quarantine, then compares a content digest of the upstream bundle with the installed directory (`skillBundleDigest`, `skillDirDigest`); `updateSkill(name, origin, store)` fetches the upstream bundle and calls the store seam's `update()`. `install()` records the hub id and resolved registry source as the store's origin; `deriveSkillOrigin(source, name)` synthesizes `owner/repo/<skill>` for legacy sidecars that recorded only an `owner/repo` source. Hub search requests time out at 30s and downloads at 120s; an aborted or network-failed hub request is retried once before the failure surfaces to the caller.
- **The install pipeline.** `fetchSkillBundle(hubId, registryId?)` resolves the source adapter and runs the authoritative quarantine (path traversal + prompt-injection scan) before anything can be written; `install` / `installSource` / `initDefaultSkills` take the agent contract's `AgentSkillStoreService` (`@lucky/agent-contract`) and call its `install()` — the agent implementation layer owns the store write. A store adapter receives only already-quarantined files.
- **The adapters.** `SKILL_ADAPTERS` and the `SkillSourceAdapter` contract from `@lucky/skill/sources/index.js` and `/sources/types.js`.

### Observable success and failures

An install either lands a complete directory or refuses: a bundle whose file path resolves outside the install directory, or whose SKILL.md matches an injection pattern, fails quarantine and nothing is written; an existing directory is never overwritten (uninstall first).

An update check compares the installed directory's files with the upstream bundle's files, ignoring the `.skill-source.json` sidecar and normalizing SKILL.md frontmatter so a local enable/disable toggle is not mistaken for an upstream change. A managed skill with a recorded upstream id — or a legacy sidecar whose `source` is exactly two clean `owner/repo` segments, from which `deriveSkillOrigin` synthesizes `owner/repo/<name>` — is checked; hand-written, native rows and non-hub sources (URLs, local paths, tarballs, deeper ids) report no update and make no network call. Updating replaces the whole directory through the store seam, keeping the recorded install time, provenance and enabled state.

The catalog the model reads and the console lists is dsh's, not this package's: `plugins/lucky-skill` mounts `@deepseek-ai/dsh-skill-filesystem` over the two roots, `ctx.skillStore` serves dsh's registry (invocation policy, enable/disable, detail body, uninstall), and dsh's `tool-skill` renders the `<available_skills>` index and serves the per-skill body. What lives here is the hub round-trip, the quarantine and the first-boot seed.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the store's shape, the adapter dispatch and the prompt path; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

- **The directory is the store.** `~/.lucky/skills/<name>/SKILL.md` is what a user can read, edit and delete by hand; nothing is mirrored into a second format that can drift. The sidecar `.skill-source.json` records only what the file cannot carry (where it came from, when, and the upstream id + registry source an update re-fetches).
- **One fetch, one gate, one writer contract.** `fetchSkillBundle` is the only path from a hub id to files, and it quarantines before returning, so no store adapter has to reimplement the security scan. The final write goes through the agent contract's `AgentSkillStoreService.install` (dsh's implementation lives in `@lucky/dsh-skill`).
- **Adapters are the only source vocabulary.** `@lucky/registry` and this package both import `SKILL_ADAPTERS`, so adapter selection is never duplicated and a new source is one module plus one map entry.
- **Quarantine before any write.** Both checks run over the whole bundle before the first byte lands, so a hostile bundle leaves no partial directory behind.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The two roots, hub search/download, authoritative fetch + quarantine, bundle write, default bootstrap, update digest/check/replace |
| [`src/frontmatter.ts`](src/frontmatter.ts) | SKILL.md frontmatter split by dsh's provider rules |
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

`fetchSkillBundle` resolves a hub id through its source adapter and refuses the whole bundle if a path escapes the install directory or a SKILL.md matches an injection pattern; `install()` then hands the quarantined files to the agent contract's `store.install(name, files, source, origin)` (dsh's implementation re-checks containment, writes the files and the `.skill-source.json` sidecar). `updateSkill()` uses the same fetch gate and calls `store.update(name, files, source, origin)`. The lucky-skill plugin registers both roots on dsh's `ctx.skills` and publishes dsh's registry as `ctx.skillStore` — through the default preset's standing scope, since a scope-less read would miss native discovery contributions — and never writes the engine's native rows.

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

The index is dsh's, not this package's. dsh's `tool-skill` renders the `<available_skills>` list from `ctx.skills` and serves each body through the `skill` tool; the plugin registers the roots that provider scans, and the console's toggle writes the same frontmatter switch (`disable-model-invocation`) through `ctx.skillStore`.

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
- **Updates need a usable origin** — hand-written, engine-native and non-hub sources (URLs, local paths, tarballs, deeper ids) report no update; legacy `owner/repo` sidecars are derived at read time, not rewritten to disk. An update replaces the whole skill directory from upstream and preserves only enabled state and install metadata.
- **Hub ids are positional** — `install()` derives the skill's directory name from the last path segment of the hub id, and `downloadHub` rejects anything that is not exactly `owner/repo/slug`.
- **The agent-facing catalog is not built here** — this package supplies the hub and the roots; the listing the model reads is dsh's `ctx.skills`, whose own `catalogDescriptionMaxLength` (500 by default) is where a description gets truncated.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. The package's entry is `src/index.ts` (`@lucky/skill`); its further modules are subpath imports.

</details>
