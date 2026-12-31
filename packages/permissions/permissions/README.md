---
description: "The approval rule engine for lucky: layered allow/deny rules in ~/.lucky/permissions.json, the tool-call verdict the chat driver and gateway read, and the bash security filters behind the auto-allow fast path."
kind: "package-reference"
---

# @lucky/permissions

English | [中文](README.zh.md)

## Summary

`@lucky/permissions` answers one question for every tool call: may this run without asking a human? It stores five precedence layers of allow/deny rules in `~/.lucky/permissions.json`, matches a call against them, and returns a verdict — `allow`, `deny` or `prompt` — from `evaluateToolApproval`. The same package carries the bash analysis that decision needs: the read-only classifier that auto-allows safe commands, the injection and zsh-dangerous deny list, and the safe-wrapper stripping that keeps `FOO=bar rm -rf /` from hiding behind an env prefix. It is a rule engine and a decision function, not a gate: it never opens a prompt, never asks dsh for a preset, and owns no UI. Rules are shell-aware: `bash`, `pwsh`, `powershell` and `shell` store and match a command prefix, while every other tool's allow-always is a whole-tool rule. Granting a permission is dsh's; this package can only deny, allow-by-rule, or hand the question on.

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
import { evaluateToolApproval, matchPermissionPattern, rememberApproval } from '@lucky/permissions';

const { verdict, layer, reason } = evaluateToolApproval('bash', { command: 'rm -rf /' });
// → { verdict: 'deny', reason: 'Blocked by policy permission rule' }

matchPermissionPattern('bash', { command: 'git status' });   // → the winning rule, or null
rememberApproval('bash', { command: 'npm test -- --watch' }); // → persists an allow rule for `npm test`
```

### When to choose it

Use it wherever a tool call is about to run and nobody has approved it yet: the chat driver's approval answerer, the gateway's park flow and the dsh answerer that fronts the native approval waterfall all decide through `matchPermissionPattern` and persist a grant through `rememberApproval`. Do not use it to decide *which* permissions exist — that is dsh's preset and policy layer, and this package deliberately carries no preset vocabulary. A caller that only needs to know whether a command is safe to run unattended should call `isReadOnlyBash` instead of the full verdict.

### Mount and configure

There is no composition row to mount — the package is imported by name. What you configure is the store file, `~/.lucky/permissions.json`, written atomically with a `.bak` of the previous version and re-read by a debounced directory `fs.watch` filtered to `permissions.json` and its atomic-write temp names:

```json
{
  "mode": "default",
  "policy": [],
  "user": [{ "toolName": "bash", "ruleContent": "git status", "behavior": "allow", "createdAt": 1755000000000 }],
  "project": [],
  "local": [],
  "session": []
}
```

| Layer | Precedence | Who writes it |
|---|---|---|
| `policy` | highest | Nothing in-tree — hand-edited org-override layer, no CC equivalent |
| `user` | 2 | `PermissionUpdate` with destination `userSettings` |
| `project` | 3 | destination `projectSettings` |
| `local` | 4 | destination `localSettings` (the default for "allow always") |
| `session` | lowest | destination `session` |

`mode` is the persisted `PermissionMode` (`default` | `plan` | `accept-edits` | `bypass-permissions`); an unrecognized value on disk falls back to `default`. A rule's `ruleContent` is optional: for `bash` it is a command prefix (a trailing `:*` is stripped), for every other tool it matches any string argument that equals or starts with it.

### What @lucky/permissions gives you

- **The verdict** (`match.ts`) — `evaluateToolApproval(toolName, args)` returns `{ verdict, layer?, reason }`: the winning rule composed with the bash fast paths. Nothing in-tree calls it today — the wired answerers use `matchPermissionPattern`, which returns the winning rule and its layer for a call without those bash paths.
- **The store** (`store.ts`) — `loadPermissions` / `loadPermissionMode` (mtime-cached in-memory singletons), `writePermissions` / `writePermissionMode` (atomic with `.bak`), and `initPermissionStore` for boot.
- **Persistence of a grant** — `rememberApproval(toolName, args, destination?)` turns an approved call into an allow rule, and `applyPermissionUpdates(updates)` applies CC-shaped `addRules` / `removeRules` to a destination-mapped layer.
- **The bash classifier** (`readonly-bash.ts`) — `isReadOnlyBash(command)`: compound-aware, quote-aware, and pessimistic about anything whose runtime value it cannot know.
- **The bash security list** (`bash/security.ts`) — `COMMAND_SUBSTITUTION_PATTERNS`, `ZSH_DANGEROUS_COMMANDS`, `checkBashInjection`, `isZshDangerousCommand`.
- **The wrapper stripper** (`bash/wrappers.ts`) — `stripSafeWrappers`, `startsWithBareShellPrefix`, and the `BARE_SHELL_PREFIXES` / `SAFE_ENV_VARS` sets.
- **The types** (`types.ts`) — the CC-parity rule and update shapes (`PermissionRule`, `PermissionLayers`, `PermissionUpdate`, `PermMatch`, `ApprovalVerdict`, `PermissionMode`) and `VALID_MODES`.

### Observable success and failures

A matching `deny` rule blocks the call from any layer — deny beats allow, ask, and the read-only fast path, so a rule can only ever tighten. A matching `ask` rule forces a prompt over an allow rule and over read-only auto-allow. In the composed verdict, a bash command with no rule still gets three deny-fast-paths before anything else can allow it: a command/process substitution or other injection pattern, a zsh module builtin, or a compound `cd` followed by a write. After the safe wrappers are stripped, a command that classifies as read-only is allowed with the reason `Read-only command`; a compound `cd X && rm …` prompts instead; anything else without an allow rule returns `prompt`. Those last paths live in `evaluateToolApproval`, which no in-tree caller reaches today; a caller that goes through `matchPermissionPattern` sees only the rule layers. `matchPermissionPattern` never throws on a hand-edited file: malformed rules are dropped at load, and a parse failure leaves the last good in-memory state in place.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

Three decisions define the package. **Deny wins globally, checked first** — this is what lets the plugin front the dsh waterfall as a pure risk gate that can only take decisions away. **The package never grants** — allow rules reach the caller as a verdict, and the granting authority stays with dsh's presets and the caller's own answerer. **The bash analysis is a filter, not a parser** — CC's tree-sitter AST and per-flag allowlist are explicitly not ported (there is no sandbox to back them); what remains is a regex set plus a quote-aware walk, tuned to be pessimistic wherever the runtime value is unknown.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Re-export center — types, store, matcher, and the two bash modules |
| [`src/types.ts`](src/types.ts) | CC-parity permission types and the `VALID_MODES` list |
| [`src/store.ts`](src/store.ts) | The `~/.lucky/permissions.json` singleton: normalize-on-load, mtime cache, `fs.watch` reload, atomic `.bak` write |
| [`src/match.ts`](src/match.ts) | Layer matching, prefix extraction, approval persistence, the `evaluateToolApproval` decision, and the `cd`+write compound guard |
| [`src/readonly-bash.ts`](src/readonly-bash.ts) | The read-only regex set and the quote-awareness that gates it; exports `splitCompound` for the match layer |
| [`src/bash/security.ts`](src/bash/security.ts) | Injection patterns, the zsh-dangerous set, and the single-shot `checkBashInjection` scan |
| [`src/bash/wrappers.ts`](src/bash/wrappers.ts) | Safe env-var and wrapper stripping, the bare-shell prefix set |

### The decision order

`evaluateToolApproval` checks the layers first, so an explicit deny or ask rule short-circuits everything. For bash it then runs, in order: the injection scan on the raw command, wrapper stripping, the zsh-dangerous check on the stripped base command, the `cd`+write compound guard, and finally the read-only classifier on the stripped command. Only then does an allow rule apply, and anything left returns `prompt`. Stripping sits between the injection scan and the classifiers on purpose: the scan sees the payload the shell will actually run, while the classifier sees the command the wrapper was hiding.

### Match and persistence

Layer matching walks `policy` → `user` → `project` → `local` → `session`, keeping the first allow it finds but returning immediately on deny or ask. Persisting a grant maps a CC destination onto a layer (`localSettings` by default) and dedupes by tool name, content and behavior, so re-approving the same call is a no-op. A bash grant stores the extracted command prefix — the stable head of the first compound segment with redirections and flags removed — and writes nothing at all when no prefix can be extracted, because a bare `bash` allow rule would auto-allow every command.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [permissions/ family](../README.md) — where this package sits in its domain.
- [Settings package](../../settings/settings/README.md) — the config contract this package takes its home path from.
- [Events package](../../util/events/README.md) — the bus the dsh-side permission presets and mode changes are announced on.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly. A `deny` verdict reaches the model as a refused tool call and a `prompt` as an approval request; the rules themselves add no prompt text. The `reason` strings this package returns (`Blocked by <layer> permission rule`, `Read-only command`, `Bash injection blocked (<pattern>)`) are surfaced by whichever answerer made the call.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the rule engine is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **No `ask` rule ships by default** — the loader keeps `allow`, `deny` and `ask` rules, `matchPermissionPattern` returns an `ask` ahead of an `allow`, and `evaluateToolApproval` maps it to `prompt`; the console's add-rule row is what writes one, and the only in-tree `applyPermissionUpdates` call adds an `allow` rule.
- **The bash classifier is a regex set, not a parser** — there is no AST, no per-flag validation and no sandbox (the CC pieces for those were deliberately not ported). Any command that is not in the read-only list prompts; a novel mutating spelling of a listed command is the failure mode this design accepts.
- **Only `allowed-always` grants are remembered** — `rememberApproval` writes an allow rule for the destination the caller passes (default `localSettings`); `allowed-once` writes nothing and `reject` writes nothing.
- **Guards cover specific shapes** — the injection scan, the zsh blocklist and the `cd`+write guard each catch their own pattern; they are targeted filters on top of the rule layers, not a general shell analysis.
- **The store reloads on filesystem events** — a debounced directory `fs.watch` on `~/.lucky` filtered to `permissions.json` and its atomic-write temp names reloads on saves, and the in-memory state survives a parse failure, so a hand-edit lands shortly after the write, and a broken file is silently ignored rather than surfaced. A filesystem that delivers no watch events does not refresh until the next process boot.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The bash pieces are verbatim ports from Claude Code (`bashSecurity.ts`, `bashPermissions.ts`, `readOnlyValidation.ts`), and each file names the source lines it came from — when CC's behavior is the reference, port rather than re-derive. What was left out is as deliberate as what was taken: tree-sitter parsing, the ~2K-line per-flag allowlist and the sandbox checks have no lucky counterpart, so the read-only regex set carries that load alone. The loader and the matcher both accept an `ask` rule, and the console's add-rule row offers it; none ships by default.

</details>
