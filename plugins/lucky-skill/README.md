---
description: "Mounts dsh's filesystem skill provider over lucky's two skill roots — ~/.lucky/skills and the tree's .agents/skills — under the provider name lucky, for maintainers debugging discovery or refresh."
kind: "package-reference"
---

# @lucky/dsh-skill

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-skill` contributes roots, not skills: it mounts dsh's own `@deepseek-ai/dsh-skill-filesystem` provider over the two directories lucky owns — `~/.lucky/skills`, where the hub installs, and the `.agents/skills` root lucky's own tree carries — and registers it on `ctx.skills` under the provider name `lucky`. Discovery, `SKILL.md` frontmatter parsing, invocation policy and the catalog watch are all dsh's, which is the point: the catalog dsh discovers is exactly the one lucky's hub installs into, with no second scanner to keep in sync. It also publishes the engine-neutral skill store lucky's console reads and writes (`ctx.skillStore`): one merged catalog of lucky's filesystem rows and the registry's engine-native rows, with lucky's rows as the only writable side. It ships no skill content, no tool and no route, and its `Config` is empty — the roots are resolved in code.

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

The bundle patch mounts it as the `lucky-skill` row pointing at `@lucky/dsh-skill`, and the row takes no options. `inject: ['skills']` is the whole dependency: dsh resolves the skill registry before `apply` runs, and the provider is mounted onto that registry.

### The provider it mounts

`apply` resolves the provider module and hands it a fully explicit config — a direct `ctx.plugin` bypasses the Schemastery defaults the config loader would otherwise apply, so every field is filled here:

| Field | Value | Effect |
|---|---|---|
| `providerName` | `lucky` | The name the provider registers under on `ctx.skills`, and how a catalog row says where it came from |
| `includeDefaultRoots` | `false` | No project or user roots: the preset's own filesystem row already covers those |
| `customSkillDirs` | lucky's roots | The two directories below, scanned at the custom rank |
| `watch` | `true` | Adds, renames, deletes and frontmatter edits reach the next catalog without a restart |
| `watchUsePolling` | `false` | Native filesystem events, no polling fallback |
| `watchStabilityThresholdMs` / `watchPollIntervalMs` | `200` / `100` | The write-settle window and the poll interval |
| `watchMaxProjects` | `128` | Watch fan-out cap |
| `watchFollowSymlinks` | `true` | A symlinked skill root is followed |

### The skill store it publishes

`apply` also registers a cordis service named `skillStore` implementing `AgentSkillStoreService`, so the skills route and any other consumer talk to one shape instead of dsh internals:

| Method | Behavior |
|---|---|
| `list(options?)` | Rows straight from dsh's registry (`ctx.skills` under the default preset's standing scope). Rows whose directory lies under `~/.lucky/skills` are `managed: true` (source/installedAt plus `upstream` from the `.skill-source.json` sidecar, or derived from a legacy `owner/repo` source plus the skill name via `deriveSkillOrigin`); every other row is `managed: false`. The engine's invocation policy is the enabled flag. |
| `get(name, options?)` | One row plus `content` — dsh's loaded skill body. Placeholder expansion belongs to the model-load path, not this read. |
| `install(name, files, source?, origin?)` | Writes an already-quarantined bundle — `@lucky/skill`'s `fetchSkillBundle` runs the authoritative path-traversal and prompt-injection gate before any adapter's `install` is called. The write re-checks path containment defensively and writes the `.skill-source.json` sidecar (including the upstream id/registry when given). |
| `update(name, files, source?, origin?)` | Replaces an installed skill from an already-quarantined bundle: stages the files, swaps the directory, keeps the recorded install time, provenance and enabled state, then triggers the catalog refresh. |
| `remove(name)` | Deletes the skill's directory. |
| `setEnabled(name, enabled)` | Rewrites the skill's own `disable-model-invocation` frontmatter, preserving every other key. |
| `watch(listener)` | Subscribes to the registry's `skills/change` and returns the disposer. |

The native share is read straight from the registry on each list; the route's own mtime cache covers the panel, so no disk snapshot is kept.

### The roots

| Root | Source | Meaning |
|---|---|---|
| `~/.lucky/skills` | `USER_SKILLS_DIR` | The canonical user root — the only directory lucky's hub install and uninstall path touches |
| the tree's `.agents/skills` | `PROJECT_SKILLS_DIR` | The skills lucky's own deployment ships, at dsh's project-agents location above the app package |

A skill is a directory bundle `<name>/SKILL.md` or a flat `<name>.md` at the top level of a root; nested `SKILL.md` files are not discovered. The frontmatter rules are dsh's: required `name` and `description`, optional `whenToUse`, `metadata`, `disable-model-invocation` and `user-invocable`.

### Observable success and failures

A skill under either root appears in the catalog `ctx.skills` merges, tagged with the `lucky` provider, and loads by name. Editing a skill body needs no invalidation — every load re-reads the file — while adding, renaming or deleting a skill, or editing its frontmatter, triggers a refresh for the next step. A file with invalid frontmatter is skipped with a warning by dsh, so the model catalog shows no per-skill diagnostic. A programmatic write through `ctx.skillStore` changes the file on disk; install, update and remove additionally emit the provider's `fs/observed` signal so the RPC resolves after catalog invalidation and the caller's next list sees the change immediately without waiting for the filesystem watcher. Nothing in this package writes an engine-native skill, and a delete, toggle or update on one is refused by the route with a read-only message.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains why the roots are resolved where they are; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **Roots, not a registry.** Everything the model reads about a skill — its frontmatter, its invocation policy, when it is invalidated — belongs to dsh's provider. Duplicating any of that here would give lucky a second catalog to keep synchronized with the one the model actually reads. The store service projects that catalog; it does not scan for skills of its own.
- **One writable side.** `install`, `update`, `remove` and `setEnabled` write `~/.lucky/skills` themselves (the bundle writer is this package's `writeSkillBundle`), so every write reaches the model through the provider's watcher. Engine-native rows are read-only — the service never writes another provider's skill.
- **Two roots, one provider.** Both directories ride a single provider instance, so they share its watch and its identity; a consumer that needs to tell them apart cannot.
- **Resolved in TypeScript, not in the patch.** A `!!js` expression in the composition patch sees the loader context and the Node globals, not lucky's own home helper — deriving `~/.lucky` a second time in YAML is exactly the duplicate this plugin exists to avoid.
- **Additive to the global layer.** The row sits in the global layer, where the registry merges it under the preset's own provider; `includeDefaultRoots: false` is what keeps it from re-registering the roots the preset already covers.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin row: the provider mount with its root config, the `ctx.skillStore` service, and the native row cache |

### Why the tree's own skills need this row

dsh resolves its project-agents root against the session's workspace — and for lucky's own tree, the session's project is never lucky's tree. The skills the deployment ships would therefore be discovered only when a session happened to run inside it, which is never. Making that directory a root of lucky's own is what gives those skills to every session in every workspace; the root is resolved by walking up from the app package, so a run that isn't a deployment carries no such root and the directory is simply dropped from the config.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the row's contract is not enough.

- [`@lucky/skill`](../../packages/skill/skill/README.md) — the hub behind the user root: hub search and download and the quarantine-checked fetch; the store write lives in this plugin.
- [bundle patch](../lucky-bundle/cordis.patch.yml) — the row that mounts this plugin, and the rest of lucky's dsh surface.
- [Monorepo guide](../../CLAUDE.md) — where the skills root lives on disk and how the skill domain is laid out.

-----

<a id="model-experience"></a>
## Model Experience

### The skill catalog

#### What the model sees

Indirectly: this plugin adds no prompt text. The skills under its roots join the catalog dsh's model-facing consumer renders — a skill's name and its description, with the description length capped by that consumer — and the full instructions arrive only when the model loads one by name. A skill carrying `disable-model-invocation: true` stays out of the model-facing catalog entirely.

#### Token effect

One catalog entry per skill, plus the loaded body when a skill is loaded. The catalog is durably delivered and replacements are appended wholesale, so the definitions stay stable until a root actually changes; an empty root costs nothing.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what this row cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **The provider name is a contract** — consumers distinguish lucky-owned skills from other providers' by the `lucky` name, so renaming it silently reclassifies every skill it serves.
- **Nothing is configurable from the patch** — the roots and the watch settings are code, and the row's `Config` is empty; a different root means editing this plugin.
- **The two roots are indistinguishable downstream** — both are custom roots of the same provider, so a catalog entry does not say which one supplied it.
- **Only the user root is writable** — `install`, `update`, `remove` and `setEnabled` reach `~/.lucky/skills` alone; a skill the tree carries is managed by the deployment, not the panel.
- **The native snapshot can lag a registry change** — a `skills/change` event drops it, but with no console open nothing subscribes to that event, so a row set can wait out the five-minute TTL before the next read rebuilds it.
- **The second root is deployment-only** — it is found by walking up from the app package, so a script or a test that is not a deployment carries no tree root at all.
- **Watching is native-events only** — polling is off, so a filesystem that does not deliver change events leaves the catalog stale until the next restart.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This note is working context and is explicitly non-authoritative — shipped behavior lives in the sections above and in the code. `includeDefaultRoots: false` is what keeps this row from double-registering the preset's roots, so a change to the preset's own filesystem row (or to which layer this row lives in) can silently drop a root rather than surface an error. The provider config mirrors dsh's field names one for one; a rename upstream is a compile-time miss at best and a silently defaulted watch at worst, which is why every field is filled explicitly instead of spread from a partial.

</details>
