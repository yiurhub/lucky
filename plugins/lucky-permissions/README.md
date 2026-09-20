---
description: "Lucky's deny layer as an extra answerer at the front of dsh's approval waterfall: a matching deny rule rejects a call, everything else delegates — for maintainers of ~/.lucky/permissions.json."
kind: "package-reference"
---

# @lucky/dsh-permissions

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-permissions` puts lucky's permission rules in front of dsh's approval waterfall and lets them do exactly one thing: deny. A rule match with `behavior: 'deny'` claims the request and returns `rejected` before any interactive answerer is consulted; every other outcome — no match, an `allow` hit, an `ask` hit — calls `next()` and reaches the chain the request would have reached anyway. The grant authority therefore stays where dsh puts it, with the preset and policy layer, and a rule can only ever tighten what the waterfall allows. The rules themselves come from `@lucky/permissions`, which owns `~/.lucky/permissions.json`, its five layers and the match semantics; this plugin contributes the seam, no vocabulary of its own, and no configuration.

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

The bundle patch mounts it as the `lucky-permissions` row pointing at `@lucky/dsh-permissions`, and there is nothing to configure: the module exports a name and an `apply` — no `inject`, no `Config` — because the row owns no service of its own and reads its rules from lucky's store on demand.

### What the row registers

One listener, prepended to the `approval/request` waterfall:

| Situation | The row returns |
|---|---|
| A matching rule with `behavior: 'deny'` | `rejected` — the request never reaches another answerer |
| Anything else — no match, `allow` rules included | `next()` — the native chain decides |

`rejected` is one of dsh's closed approval outcomes, so a deny settles the tool call exactly as a human rejection would. `prepend` is the design, not an implementation detail: a deny has to be claimed before any answerer that would otherwise grant or prompt. Permission modes are not part of this row — dsh's presets stay the mode vocabulary, and this plugin neither reads nor writes them.

### How the rules reach the decision

The approval request carries the tool name, the call id, a reason and an abort signal — but not the arguments, and content rules need them. The row therefore recovers the raw arguments from the live session for that call id: it scans the session's events backwards for the `tool/call` with the matching `callId`, parses its `arguments`, and matches against that. When the args cannot be recovered the match runs against an empty object, so whole-tool rules still gate while content rules do not.

### Observable success and failures

With no rule match, nothing observable happens: the request proceeds down the same chain it would have without this row. With a deny match, the tool call settles as a rejection and no approval surface — lucky's window or dsh's card — is ever shown for it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the two pieces of the decision; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **Deny only, fail closed.** The row's whole authority is a rejection it can claim immediately. It cannot grant, cannot prompt, and cannot veto a grant by accident — the one thing it can do is stop a call, which is why an argument-recovery failure narrows matching rather than falling through to a permissive path.
- **The seam is dsh's.** The listener is an ordinary answerer on dsh's own waterfall, registered at the composition layer next to the preset's. Nothing here forks the approval pipeline, and the request's own dispatch, scoping and audit stay dsh's.
- **The rule vocabulary is lucky's module's.** Layer order, `deny`-wins resolution and content matching live in the permission module this row calls; the row only asks "is this a deny?" and acts on the answer.
- **Stateless by construction.** No service, no cache, no state across requests — the rule layers are read from their store on each decision, so a hand-edited permissions file takes effect without a restart.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The prepended answerer, the tool-argument recovery from the session log, and the deny-only claim |

### The allow side lives elsewhere

This row never claims an allow. Allow rules are consumed by the answerer lucky's own chat driver installs, which owns only the turns lucky drives and parks everything else on its own surface; a dsh-window conversation keeps the native answerer chain untouched. That split is what keeps the rule file from becoming a grant authority this plugin would have to defend — and it is why a rule file alone grants nothing through this row.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the row's contract is not enough.

- [`@lucky/permissions`](../../packages/permissions/permissions/README.md) — the store, the five layers, the match semantics and the "don't ask again" write path behind the rules this row reads.
- [`@lucky/dsh-core`](../../packages/dsh/core/README.md) — the in-process host: where the chat driver's own answerers are installed, and the turn path whose approval requests reach this waterfall.
- [bundle patch](../lucky-bundle/cordis.patch.yml) — the row that mounts this plugin, and the rest of lucky's dsh surface.
- [Monorepo guide](../../CLAUDE.md) — the permission modes stay dsh-native rule and the on-disk layout of `~/.lucky/`.

-----

<a id="model-experience"></a>
## Model Experience

### A denied call

#### What the model sees

Nothing this plugin writes: no tool, no prompt section, no message. A denial reaches the model the way any refusal does, as the tool call's own failed outcome; the claim is the bare `rejected` outcome, so the rule that produced it is not part of that text.

#### Token effect

None of this plugin's own. A denied call returns a tool result in place of the execution, which is shorter than the output it prevented; the prompt itself is untouched by this row.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what this row cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **Allow rules grant nothing here** — the row never claims an allow, so with this plugin alone a rule file can only restrict; the grant path belongs to the answerer lucky's chat driver installs and to dsh's own chain.
- **`ask` rules are not enforced here** — only `deny` is consumed, so an `ask` hit delegates like any other outcome and whether a prompt appears is dsh's decision, not the rule file's.
- **Content rules depend on recovered arguments** — a request with no matching `tool/call` event, or with unparsable arguments, is matched as an empty call, so a bash-prefix rule silently does not match while a whole-tool rule still does.
- **The claim carries no reason** — a denial is the bare outcome, and this row logs nothing of its own; the only trace that a rule fired is dsh's own approval audit record in the session log.
- **Only what is asked can be denied** — the row sees requests that reach the approval waterfall, so a call the preset never asks about is never gated here.
- **No decision is memoized** — every request re-resolves the tool arguments and re-matches the rule layers, which is cheap but repeats the same work for repeated calls.
- **The mode is out of scope** — this row does not read lucky's persisted permission mode and carries no preset vocabulary; switching what is allowed is dsh's.
- **The match semantics are indirect** — layer precedence and content matching belong to the permission module, so a rule file's behavior can change underneath this row without the row being touched.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This note is working context and is explicitly non-authoritative — shipped behavior lives in the sections above and in the code. The `prepend` flag is the whole mechanism and must not be dropped: behind an answerer that claims the request, a deny rule becomes a prompt, which reads as "the rule file is ignored". The second red line is fail-closed on the argument path — an unreadable session log narrows matching to tool-level rules, and any change that turns that into a fall-through to `next()` would silently disable content rules. The third is the split with the chat driver's answerer: an allow claimed here would be a grant this row decided, for turns whose park-then-remember logic belongs to that answerer, and the two would be answering the same question with different rules.

</details>
