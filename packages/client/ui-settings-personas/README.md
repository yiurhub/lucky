---
description: "The console page for browsing, editing, and switching character personas, with a fullscreen Live2D model preview for avatar capture."
kind: "package-reference"
---

# @lucky/ui-settings-personas

English | [中文](README.zh.md)

## Summary

Browse the persona library and switch the active session's persona in one click. Create and edit persona cards covering identity, personality, speaking style, TTS engine and voice, plus the Live2D vocabulary — expressions, emotion tags, idle motion groups and body-part click reactions. When a persona resolves to an installed Live2D model, the avatar opens a fullscreen model preview where you frame and shoot a PNG avatar.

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

The page is registered as the console's `personas` page (`order: 20`, icon `nav-personas`) and mounts only in the console window. The top card shows the persona bound to the active session; the library grid below lists every persona under `~/.lucky/characters/`, sorted active-first then by name, with a refresh button and a new-persona tile.

Clicking a card opens the three-step editor (Identity, Personality, Live2D Runtime). The ID is derived from the name as an ASCII kebab slug until you edit it, and is locked when editing an existing persona. Leaving the Live2D model empty looks the model up by persona ID. The hero avatar is the avatar control: with a matched model it opens the fullscreen preview to pan, zoom and shoot a 512×512 avatar; without one it opens an image picker that re-encodes the upload as a PNG data URL capped at a 512 px longest edge. Saving keeps an existing avatar unless you shot or uploaded a new one, and captures a head close-up for a model-matched persona that has no avatar yet.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`client.tsx` registers the page through `ctx.pages.register` and lazily imports `personas-panel.tsx`, which keeps optimistic persona overrides on top of the store until the next list refresh. Saving calls the personas API (`createPersona`, `updatePersona`, `setPersonaAvatar`); switching calls `bindSessionPersona` for the active session id and toasts failures. Avatar rules live in `avatar.ts` as pure helpers (`avatarClickMode`, `resolveAvatarSavePlan`, `previewPose`, `zoomPreviewView`, `fileToPngDataUrl`, `captureModelAvatar`) so the save plan and preview framing are testable; the preview itself uses `@lucky/live2d-stage` and closes on Esc.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Console page registration (`personas`, order 20) |
| [`src/personas-panel.tsx`](src/personas-panel.tsx) | Current-persona hero, library grid, switching, refresh |
| [`src/persona-create-modal.tsx`](src/persona-create-modal.tsx) | Three-step create/edit wizard, avatar studio, Live2D runtime editors |
| [`src/avatar.ts`](src/avatar.ts) | Avatar save plan, upload re-encoding, off-screen head capture |
| [`src/locales.ts`](src/locales.ts) | `personas` namespace messages (zh/en) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page mounts through.
- [@lucky/live2d-stage](../live2d-stage/README.md) — the stage controller behind model preview and avatar capture.
- [@lucky/persona](../../persona/persona/README.md) — the persona store and the prompt card behind these edits.
- [@lucky/ui-components](../ui-components/README.md) — the shared `FormModal` and pickers the editor composes.

-----

<a id="model-experience"></a>
## Model Experience

Directly: a persona's `name`, `character`, `traits`, `voice`, emotion tags, expressions and click reactions render into the `lucky:persona` system-prompt section on every model step, and switching the active session's persona changes which card the model receives on the next assembly.

#### KV Cache effect

Editing a persona or switching the session binding rewrites the persona section on the next assembly, so cached prefix reuse is lost from that section onward.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- A persona's avatar is stored as a PNG data URL, so uploads are downscaled to a 512 px longest edge and re-encoded; non-PNG source images are converted.
- Automatic head capture for a persona without an avatar is best-effort: a failed stage boot or empty frame leaves the avatar unset.
- Deleting personas is not offered on this page; removing a persona means removing its directory under `~/.lucky/characters/`.
- A model that fails to load in the avatar studio shows the unavailable state and cannot be shot.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
