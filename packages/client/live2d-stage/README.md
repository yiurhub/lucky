---
description: "The pet window's Live2D runtime: the model stage controller — resource loading, motion and expression dispatch, hit testing — and the React binding that mounts it."
kind: "package-reference"
---

# @lucky/live2d-stage

English | [中文](README.zh.md)

## Summary

`@lucky/live2d-stage` owns the Live2D model in the pet window. `stage.ts` creates the stage over a container element, loads the model and its resources, and exposes the `StageController` the rest of the app drives — play a motion, set an expression, resolve a clicked part back to a configured action, report the model's anchor for bubble placement. `stage-component.tsx` is the React binding: it mounts a stage for a persona, follows persona switches, and reports readiness and anchor changes upward. The controller interface itself is `@lucky/live2d`'s — the backend package declares it so the stage tools the model calls and the stage that executes them cannot drift.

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

```tsx
import { Stage } from '@lucky/live2d-stage/stage-component.js';
import { activeStage, createStage, setActiveStage } from '@lucky/live2d-stage/stage.js';

<Stage personaId={current.id} persona={current} onReady={onStageReady} onAnchor={placeBubbles} />;

// Outside React — a tool call the renderer executes, or a global hotkey:
activeStage?.playMotion('Tap');
```

`activeStage` is the document-wide handle the window's event handlers reach for. It is `null` until a stage mounts and again after one unmounts, so every reader has to tolerate that.

### When to choose it

Reach for it from the pet window, or from anywhere that needs to drive the model the pet window owns — the hotkey handler, the renderer-executed stage tools, the action panel's motion list. What does not belong here is anything about *which* persona is shown or *when*: the persona triple lives in `@lucky/client-runtime`'s stores, and the window decides. This package renders the model it is handed.

### What `@lucky/live2d-stage` gives you

- **`stage-component.js`** — `Stage`: mounts a container, creates the stage for the given persona, tears it down on switch, and reports `onReady` (the model is showing) and `onAnchor` (where the model's head is, so the bubble stack can sit above it).
- **`stage.js`** — `createStage(container)`, the `activeStage` handle with `setActiveStage`.
- **`StageController`** — re-exported from `@lucky/live2d/stage-types.js`: the motion/expression dispatch, the part hit test, the anchor report.

### Observable success and failures

A model that fails to load leaves the stage unmounted and the window showing its background — the failure is logged, not thrown, because the pet window has nothing to fall back to and an exception there would take the whole window down. `activeStage` being `null` is the normal state in every window except the pet's, which is why callers guard rather than assume.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The observable behavior is fully covered in [Use this package](#use-this-package); this section explains how it is produced.

### Design concept

The module is deliberately split between a singleton handle and a React binding. The handle exists because the model's consumers are not all React — a global hotkey fires outside any component tree, and a renderer-executed tool call arrives on the stream — while the binding exists because mounting is a lifecycle. `activeStage` is module state rather than context, so both can reach the same controller without one wrapping the other.

### Source map

| File | Role |
|---|---|
| [`src/stage.ts`](src/stage.ts) | `createStage`, the `activeStage` handle |
| [`src/resolvers.ts`](src/resolvers.ts) | Pure expression-definition and motion-target resolution rules |
| [`src/stage-component.tsx`](src/stage-component.tsx) | The `Stage` component: mount, persona switch, readiness and anchor reporting |

### Where the model comes from

Resources resolve through the provider layer's `live2d.*` RPC methods (model metadata and prompt) and the backend's `/media/live2d/files/*` byte route, so the stage loads the same URL in a browser and inside the desktop shell. The persona's `live2d_config` — expressions, click actions, idle groups — is applied on top of the model file, which is why a persona switch is a full remount rather than a parameter change. The stage tools the model can call are declared in `@lucky/live2d/tools.js` and *executed here*: the host-side tool body returns a stub and the call arrives on the chat stream as a `client-tool:` frame, which the window dispatches into `activeStage`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ family](../README.md) — the domain.
- [live2d package](../../live2d/live2d/README.md) — owner of the `StageController` interface and the stage tool declarations, so the model's calls and this package's execution agree.
- [chat package](../chat/README.md) — the stream the renderer-executed stage tool calls arrive on.

-----

<a id="model-experience"></a>
## Model Experience

Directly, through the stage tools: `live2d_*`, `play_motion` and the expression setters are declared as ordinary tools, so the model calls them like any other. The call executes here rather than on the host — the pet renderer receives it on the chat stream and drives `activeStage`.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

These limits define when the package is a poor fit or needs operational care. They are current constraints, not a task backlog.

- **One stage per document** — `activeStage` is module state, so a window that mounted two models would have the second silently win.
- **A failed load is not surfaced** — the window shows its background and logs; nothing tells the user the model is missing, and the persona still reads as selected.
- **The controller interface lives in another package** — `StageController` is declared in `@lucky/live2d` and re-exported here, so a change there is a change to this package's public type.
- **Pixi and the Cubism runtime are heavy** — the package pulls both, and the web app's build isolates them in a vendor chunk precisely so windows that never show a model do not pay for it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This was `apps/desktop/renderer/live2d/`, two files reached through `@renderer/live2d/stage`. It became a package when the console moved out: the persona editor's Live2D head preview needs the same stage controller, and without a package the console would have reached back into the app tree for it — the one dependency that would have made `@lucky/ui-settings` impossible to extract.

</details>
