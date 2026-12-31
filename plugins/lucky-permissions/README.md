---
description: "Lucky's rule layer as an extra answerer at the front of dsh's approval waterfall — a deny rule rejects, an allow rule spares the ask — the engine-neutral preset seam over dsh's own permission presets, and the browser half that offers an "Allow always" button on dsh's own approval card, for maintainers of ~/.lucky/permissions.json."
kind: "package-reference"
---

# @lucky/dsh-permissions

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-permissions` puts lucky's permission rules in front of dsh's approval waterfall. A rule match claims the request in the direction the rule was written for: `behavior: 'deny'` returns `rejected` before any interactive answerer is consulted, and `behavior: 'allow'` returns `allowed-once` without raising one — the rule a human "Allow always" verdict persisted, so what the waterfall grants is always something that human already granted. Anything unruled — no match, an `ask` hit — calls `next()` and reaches the chain the request would have reached anyway. The rules themselves come from `@lucky/permissions`, which owns `~/.lucky/permissions.json`, its five layers and the match semantics; this plugin contributes the seam and no vocabulary of its own.

The same package publishes `ctx.permissions` (`AgentPermissionsService`), the engine-neutral preset seam lucky's console reads. dsh's own `permissionPresets` service stays the vocabulary and the write path — the process catalog, the per-session sandbox/approval knobs, the durable `permission/preset` record — and this half only maps them onto the contract: the advertised options, a session's preset resolved from its live twin, its durable log or the composition default, and the change notifications a panel subscribes to. No preset id or resolution rule is invented here.

Its browser half (`client.js`, loaded into the dsh web client by the package's `dsh.client` entry) is where the third surface for that verdict lives: dsh's own approval card. dsh ships no action slot on that card — its slot catalog declares `conversation.plan-review.actions` but nothing equivalent for approvals, the card's two buttons are literal markup and its decision vocabulary is closed — so the half appends one button to the card's rendered action row, carrying dsh's own button classes, and the click persists the same rule the lucky approval window and the gateway write before dsh's own allow button proceeds.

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

The bundle patch mounts it as the `lucky-permissions` row pointing at `@lucky/dsh-permissions`, and there is nothing to configure: the module exports a name and an `apply` — no `Config` — because its rules live in lucky's store and its preset vocabulary is dsh's. It publishes `ctx.permissions` while dsh's preset row is composed, its one route lands on dsh's own web server, and its browser half rides the package's `dsh.client` entry.

### What the row registers

One listener, prepended to the `approval/request` waterfall:

| Situation | The row returns |
|---|---|
| A matching rule with `behavior: 'deny'` | `rejected` — the request never reaches another answerer |
| A matching rule with `behavior: 'allow'` | `allowed-once` — the ask is skipped; the verdict that wrote the rule already answered it |
| Anything else — no match, an `ask` rule | `next()` — the native chain decides |

`rejected` is one of dsh's closed approval outcomes, so a deny settles the tool call exactly as a human rejection would. `prepend` is the design, not an implementation detail: a deny has to be claimed before any answerer that would otherwise grant or prompt. Permission modes are not part of the gate — they live in the separate service below, which only forwards to dsh's presets.

### The preset service

While dsh's `permissionPresets` service exists, the row also publishes `ctx.permissions` (`AgentPermissionsService`) — the seam lucky's backend reads for the Live2D session's preset. Preset ids, their sandbox/approval bundles and the writes are dsh's; the service only maps them:

| Method | What it answers |
|---|---|
| `catalog()` | dsh's process catalog, one `{id, name, description, sandbox, approval}` per advertised preset (Auto included while its integration is live) |
| `presetOf(sessionId)` | the live session's own knob derivation, else the last `permission/preset` record in its durable log, else dsh's configured default |
| `current(session)` / `set(session, name)` | pass-throughs to `permissionPresets` |
| `defaultPreset` | dsh's configured default for new sessions |
| `onChange(listener)` | `permission` settings commits plus live catalog changes; returns the disposer |

A profile without dsh's preset row keeps the rule gate and only loses `ctx.permissions`.

### How the rules reach the decision

The approval request carries the tool name, the call id, a reason and an abort signal — but not the arguments, and content rules need them. The row therefore recovers the raw arguments from the live session for that call id: it scans the session's events backwards for the `tool/call` with the matching `callId`, parses its `arguments`, and matches against that. When the args cannot be recovered the match runs against an empty object, so whole-tool rules still gate while content rules do not.

### Observable success and failures

With no rule match, nothing observable happens: the request proceeds down the same chain it would have without this row. With a deny match, the tool call settles as a rejection and no approval surface — lucky's window or dsh's card — is ever shown for it. With an allow match, the call executes and no approval surface is shown either: the human who wrote the rule saw the last prompt for it long ago, and a rule that no longer matches simply prompts again.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the two pieces of the decision; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **A rule claims what a human already decided.** Both directions settle from the file, because for a rule to be there at all a human pressed "Don't ask again" on it — here, in the lucky approval window, or in a gateway chat. Nothing else writes allow rules, so the waterfall is never granted anything a person did not grant.
- **The seam is dsh's.** The listener is an ordinary answerer on dsh's own waterfall, registered at the composition layer next to the preset's, and the browser half rides dsh's own `dsh.client` entry. Nothing here forks the approval pipeline; the request's dispatch, scoping and audit stay dsh's.
- **The rule vocabulary is lucky's module's.** Layer order, resolution and content matching live in the permission module this row calls; the row only asks which way a rule points and acts on the answer.
- **The dsh card keeps its own decision.** The extra button never answers for dsh: it writes the rule and then presses dsh's own allow button, so the grant stays the card's own `allowed-once` and the two never disagree.
- **The preset seam delegates.** `AgentPermissionsService` carries no preset vocabulary: ids, bundles and writes are dsh's. Its only own logic is the resolution order (live session → durable log → default) and the two change sources a panel subscribes to.
- **Stateless by construction.** No cache, no state across requests — the rule layers are read from their store on each decision and the preset answers come from dsh's live service per call, so a hand-edited permissions file or a preset flip takes effect without a restart.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The prepended answerer, the tool-argument recovery from the session log, the `ctx.permissions` preset seam, and the rule-write route (`POST /lucky/approval-remember`) |
| [`client.js`](client.js) | The dsh-web-client half: finds dsh's approval card, appends the "Allow always" button in dsh's own classes, posts the request facts, presses dsh's allow button |

### One button per surface, one rule behind them

The verdict exists three times because the approval surfaces do: the lucky OS approval window (`allowed-always`), the gateway's chat choices, and dsh's own card. All three end in the same `rememberApproval` call, so which ui you answered in makes no difference to what persists — and a rule written in any of them spares the ask in all of them, including the turns dsh's own ui drives.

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

- **An allow rule is trusted as written** — the row grants on any matching allow rule without asking again, so a hand-edited line in the rule file is a standing grant. Deleting the line is the only revoke.
- **The dsh-card button is markup-level** — dsh declares no action slot on its approval card (it has one for plan review, none for approvals), so the browser half appends the button to the rendered action row and reads the request from dsh's published pending-interaction snapshot. It is pinned to dsh's card shape (the `data-approval-key` root, the action row as the card's last element, the allow button's classes); a dsh release that reshapes the card makes the button stop appearing rather than misbehave.
- **`ask` rules are not enforced here** — an `ask` hit delegates like any other outcome, so whether a prompt appears is dsh's decision, not the rule file's.
- **Content rules depend on recovered arguments** — a request with no matching `tool/call` event, or with unparsable arguments, is matched as an empty call, so a bash-prefix rule silently does not match while a whole-tool rule still does.
- **The claim carries no reason** — a denial is the bare outcome, and this row logs nothing of its own; the only trace that a rule fired is dsh's own approval audit record in the session log.
- **Only what is asked can be denied** — the row sees requests that reach the approval waterfall, so a call the preset never asks about is never gated here.
- **No decision is memoized** — every request re-resolves the tool arguments and re-matches the rule layers, which is cheap but repeats the same work for repeated calls.
- **The preset seam is a pass-through** — `ctx.permissions` advertises and switches only what dsh's `permissionPresets` service carries. A session the process does not hold live resolves from its durable log, and `custom` is reported but never a switch target.
- **The match semantics are indirect** — layer precedence and content matching belong to the permission module, so a rule file's behavior can change underneath this row without the row being touched.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This note is working context and is explicitly non-authoritative — shipped behavior lives in the sections above and in the code. The `prepend` flag is the whole mechanism and must not be dropped: behind an answerer that claims the request, a deny rule becomes a prompt, which reads as "the rule file is ignored". The second red line is fail-closed on the argument path — an unreadable session log narrows matching to tool-level rules, and any change that turns that into a fall-through to `next()` would silently disable content rules. The third is that both directions read the same rule file and nothing else: the allow claim exists so a "Don't ask again" verdict holds on every surface, and the browser half must never answer for dsh (it writes the rule, then presses dsh's own button) or a rule could grant a call dsh's preset was about to refuse. The fourth is the route's trust boundary — it writes an allow rule for the tool name it is handed, on dsh's own web server, which is the same posture as the console's permission routes; adding a caller check there would be a new mechanism. The fifth is that the button belongs upstream: dsh's own slot catalog is the thing to change (it already ships `conversation.plan-review.actions`), and an approval actions slot would let this half register instead of reaching into dsh's markup. The sixth is that `ctx.permissions` must stay a delegation — an id, bundle or resolution rule invented here would be a second vocabulary next to dsh's, and the console's snapshot would stop matching the composer's.

</details>
