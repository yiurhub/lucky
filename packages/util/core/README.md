---
description: "The shared cross-cutting helpers lucky's backend and its dsh plugins both import: the process logger, the prompt-injection scan, buffer decoding, abort deadlines, the app-package locator, the OS browser handoff, and one small primitive."
kind: "package-reference"
---

# @lucky/util-core

English | [中文](README.zh.md)

## Summary

`@lucky/util-core` holds the small helpers that more than one tree needs and that nothing else owns: the pino-based process logger, the prompt-injection pattern scan that guards memory notes and skill installs, the GBK-aware buffer decoder, the abort-deadline combinator, the app-package locator, the OS browser handoff, and one one-function primitive (array comparison). Import it by name from a route, a package or a plugin and the same logger, path or pattern applies everywhere. It is deliberately a bundle rather than a service: it registers nothing on `ctx`, holds no singleton beyond the logger's file destination, and carries no domain semantics.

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
import logger from '@lucky/util-core';                    // default export IS the logger factory
import { installProcessLog } from '@lucky/util-core';
import { hasInjectionPattern } from '@lucky/util-core/scan.js';
import { decodeBuffer } from '@lucky/util-core/bash/decode.js';
import { appPackageJson } from '@lucky/util-core/app-paths.js';

const log = logger('registry');                            // records carry scope:"registry"
installProcessLog({ category: 'shutdown', events: ['SIGINT', 'SIGTERM'], fatal: false });
```

### When to choose it

Reach for it when a helper is needed by both the backend and a plugin, or by several packages that must agree. Do not put domain logic here: a helper that knows about skills, personas, sessions or providers belongs in that package, and a helper that two sibling packages share belongs in the package that owns the concept. The barrel and the subpaths are equivalent — the subpath forms exist so a plugin can pull one function without loading pino.

### Configure

The logger reads its level and destination from the environment; nothing is written to `~/.lucky/config.json`.

| Variable | Default | Effect |
|---|---|---|
| `LUCKY_LOG_LEVEL` | `warn` | pino level for every logger this package creates |
| `LUCKY_LOG_STDOUT` | unset | `1` sends records to stdout (pretty-printed outside production) instead of the log file |
| `LUCKY_WORKER_LOG_FILE` | unset | Routes records to that file — the cluster/worker escape hatch |

### What @lucky/util-core gives you

- **The logger** (`logger.ts`) — the default export (`logger(name)` → a pino instance whose records carry `scope: "<name>"`), the named `ScopedLogger` type, `scoped(instance, name)` — the only way to bind a scope, because pino concatenates a child's bindings rather than replacing them — `logOptions(level)` for a process that keeps its own destination, `fileLogger(name, path)` for a caller-owned rotating file, `installProcessLog(opts)` to wire `process` events into a category-named log file, and `onceProcessOn(category, event, handler)` to register a process listener exactly once.
- **The injection scan** (`scan.ts`) — `hasInjectionPattern(content)`: a fixed pattern list; a tripping string is refused on write and rendered as a blocked placeholder on read.
- **Buffer decoding** (`bash/decode.ts`) — `decodeBuffer(buf)`: UTF-8, with a GBK fallback when the UTF-8 decode produced replacement characters.
- **Abort deadlines** (`abort.ts`) — `withTimeout(signal, ms)`: combines a parent signal with a deadline into one signal plus a `cancel()`, and `TimeoutError`.
- **App paths** (`app-paths.ts`) — `appPackageJson()`: the one node-resolution anchor for the `lucky` app package, found by walking up from `process.argv[1]`. Subpath-only — not in the barrel.
- **The primitive** — `arraysEqual` (`token/compare.ts`) for mtime-vector comparison.

### Observable success and failures

Log records land in `~/.lucky/logs/process.log` by default, never on stdout, so the serve banner and CLI output stay readable; the file rotates at process start once it passes 5 MB, keeping three generations. `installProcessLog` is idempotent per category — a second call with the same category merges only its new event names, and a fatal event is logged, echoed to stderr, then exits 1 after a 200 ms drain, with a latch that makes a second fatal event exit immediately instead of recursing. `fileLogger` never throws on the cache-miss path, because its callers are the last line of defence. `decodeBuffer` returns the UTF-8 text untouched unless it actually contains a replacement character, so a clean decode never pays the GBK branch.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

Every module here is a pure function or a lazily-created singleton, with no cross-module state: the logger's one piece of state is its cached file destination, and every other helper holds none. That is what makes the bundle safe to import from anywhere — including a plugin loaded into the dsh tree, where a second module instance would otherwise matter.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Barrel — the logger default export, then the logger, scan, abort, browser, decode and token modules |
| [`src/logger.ts`](src/logger.ts) | The logger factory, its file destination and rotation, `fileLogger`, `installProcessLog`, `onceProcessOn`, `ScopedLogger` |
| [`src/scan.ts`](src/scan.ts) | The prompt-injection pattern list and `hasInjectionPattern` |
| [`src/bash/decode.ts`](src/bash/decode.ts) | UTF-8 decode with a GBK fallback |
| [`src/abort.ts`](src/abort.ts) | `withTimeout` and `TimeoutError` |
| [`src/app-paths.ts`](src/app-paths.ts) | `appPackageJson` — the `lucky` package anchor, walking up from the process entry |
| [`src/browser.ts`](src/browser.ts) | `openDefaultBrowser` — the `open` package handoff (dsh's own opener), so query strings survive |
| [`src/token/compare.ts`](src/token/compare.ts) | `arraysEqual` |

### Logger mechanics

`logger(name)` resolves its level and destination in a fixed order: an explicit `LUCKY_WORKER_LOG_FILE`, then `LUCKY_LOG_STDOUT=1`, then the default file destination, then plain stdout as a last resort. The file destination is created on first use, and rotation happens there — oversized logs shift `.2`→`.3`, `.1`→`.2`, current→`.1` and truncate, all best-effort so logging can never block. Every record carries exactly `level`, `ts`, `scope`, `fields` and `text`: `base` is off, so there is no pid, hostname or `name` field, and a call's own object nests under `fields` — the same shape `@lucky/contracts/log.ts` gives the renderer. `installProcessLog` keeps a per-category map of already-captured events and a per-category fatal latch; its captured record is always the same structured shape, while the category, destination and event set stay caller-chosen.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [util/ family](../README.md) — the three library packages in this domain.
- [Events package](../events/README.md) — the other cross-cutting singleton lucky shares across its build trees.
- [Home-paths package](../home-paths/README.md) — the root every path helper in this package derives from.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through consumers. `hasInjectionPattern` decides whether a memory note or a skill install is refused on write and rendered as a blocked placeholder on read, so it shapes what can reach a prompt; nothing in this package composes prompt text itself.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the bundle is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **It is a bundle, not one seam** — the modules have unrelated lifecycles and no shared contract; importing the barrel pulls all of them (pino and iconv-lite included). A consumer that needs one function should use the subpath.
- **One helper has no in-tree caller today** — `withTimeout` and `TimeoutError` are exercised by nothing but their own module. They are a port kept for parity, not a live path.
- **Logging is file-first and warn-level** — info and debug records are dropped unless `LUCKY_LOG_LEVEL` says otherwise, so a missing log line is the default rather than a symptom.
- **`decodeBuffer` guesses** — the GBK fallback keys off a replacement character in the UTF-8 decode, so a genuinely UTF-8 buffer that legitimately contains U+FFFD is re-decoded as GBK, and a non-GBK legacy encoding falls through to the raw UTF-8 text.
- **`installProcessLog` exits the process** — with `fatal` left at its default, capturing an `uncaughtException` or `unhandledRejection` ends the process after the drain window; a passive recorder must pass `fatal: false`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This package is a deliberately non-split bundle: the modules landed here because more than one tree needs them and none of them justified a package of its own — `logger.ts` alone is imported by plugins, routes, the CLI and the dsh host. The cost is a wide, unrelated public surface and a barrel that drags pino into any importer; the alternative was five one-file packages, which is worse. If a module here ever grows domain semantics or a second implementation, that is the signal to split it out, not to grow this one.

</details>
