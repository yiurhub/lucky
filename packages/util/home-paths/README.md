---
description: "The single derivation of lucky's user-data root (~/.lucky), shared by every package that needs a path under it."
kind: "package-reference"
---

# @lucky/home-paths

English | [中文](README.zh.md)

## Summary

`@lucky/home-paths` answers one question and answers it in one place: where does lucky keep the user's files? `getLuckyDir()` returns the current user's home directory joined with `.lucky`. Every other module — the config store, the logger, the plan store, the skill and MCP stores — builds its paths from that result, so a home that ever moves moves once. It computes a string and nothing else: it creates no directory, reads no environment variable, and has no dependency of its own.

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

```ts
import { getLuckyDir } from '@lucky/home-paths';
import { join } from 'node:path';

const configPath = join(getLuckyDir(), 'config.json');
```

### When to choose it

Use it for any path under the user store, and only for those. Nothing else belongs here: a subdirectory's name, a file's format and the decision to create it stay with the module that owns that store, and `@lucky/settings` re-exports this function so a config-facing module needs one import instead of two.

### What it gives you

- **`getLuckyDir()`** — the absolute path of lucky's user-data root: the operating-system home joined with `.lucky`. Synchronous, pure, and cheap enough to call per use.

### Observable success and failures

It cannot fail. On a normal machine it returns a path that exists, because the first writer creates the root; an embedder that needs the directory to exist calls the store's own ensure step (`ensureLuckyDir` in `@lucky/settings`) rather than a helper here.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

One function, one source of truth. The value is derived per call from `os.homedir()` and a literal `.lucky` segment, with no caching and no configuration — the point is that a reader can see the whole rule in the implementation, not that it is configurable.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `getLuckyDir` — the only export |
| — | No runtime invariant companion is published; the module holds no state, event or cache, so there is nothing to cross-check at runtime. |

### Why the split exists

The root is read by the backend, the dsh plugins and the Electron client's main process, and each of them must agree with the others about where a file lives — a duplicated `join(homedir(), '.lucky')` in a plugin would silently drift the moment the rule changed. dsh keeps the same split in its own `util/home-paths`, which is where the package layout comes from.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [util/ family](../README.md) — the three library packages in this domain.
- [Settings package](../../settings/settings/README.md) — the main consumer, which re-exports `getLuckyDir` and builds every config path from it.
- [Util core package](../core/README.md) — the logger and plan store, both of which place their files under this root.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the helper is not the right tool. They are current constraints, not a task backlog.

- **No override** — the root is always the operating-system home plus `.lucky`. There is no environment variable and no explicit argument, so a test, a portable install or a second profile cannot point lucky at another directory without changing the process's home.
- **Nothing else is provided** — unlike its dsh counterpart, this package offers no display form, no tilde expansion, no cache subdirectory and no watch-path canonicalization. A caller needing any of those writes it at the point of use.
- **It does not create the directory** — every consumer is responsible for ensuring the root exists before writing; there is no ensure helper here.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The package exists as its own leaf precisely so that packages which only need a path (`@lucky/util-core`'s logger, for instance) do not have to depend on the config contract. If the root ever needs to become configurable, that change lands here and nowhere else — which is the property worth keeping.

</details>
