---
description: "The console page listing every session, with per-session persona and model binding, session switching, creation and deletion, plus live trajectory and context-usage readouts."
kind: "package-reference"
---

# @lucky/ui-settings-sessions

English | [中文](README.zh.md)

## Summary

List every session dsh holds and keep the list live as turns and metadata change. Each card shows the session's persona and model pickers, a trajectory distribution bar, context occupancy, and actions to open, switch, or delete the session. Create a session with an ID and an optional persona, and switch the active session by double-clicking an inactive card. Creating a session does not switch the active one; binding is a separate action.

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

The page is registered as the console's `sessions` page (`order: 40`, icon `nav-sessions`) and mounts only in the console window. It waits for the health store to report `live` and `hostReady` before reading the list, then refreshes on the event socket (`session.added`, `session.removed`, `session.meta-changed`, `gateway.ready`), on window visibility, and when the page is activated. The active session leads the list; remaining sessions sort by last update time.

A single click on the active card opens the session in dsh (`openSessionInDsh`: the desktop runs dsh's own open-session call inside the agents window, a browser opens the dsh UI tab); on an inactive card the click waits 220 ms so a double-click can switch the active session via `sessions.bind`. The persona and model dropdowns on a card rebind only that session — the persona picker writes the session's entry in `config.json`'s `personas` map, and the model picker writes dsh's own session model selection, showing the global default as its placeholder when unset. The new-session modal shows the ID, persona, working directory from the backend config and the model the create will start on. Deletion opens a confirmation that names the target and its consequences (archive from dsh, clear lucky bindings, keep logs and usage).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`sessions-panel.tsx` reads light rows with `listSessions({ stats: false })` and hydrates stats through `getSessionStats` on a three-worker pool, active rows first; list reads are serialized on one chain with a 1200 ms minimum spacing and a write generation so a late response from before a write cannot restore a deleted row. Card stats feed `KindBars` (system, user, context, compacted, assistant, tool, subtool) and `UsageRing`, whose fill is dsh's token-meter `contextPressure` run through `contextOccupancy` (dsh's own fold, not a lucky-side calculation). `SessionCard` owns the open/double-click timing, the per-session persona and model dropdowns, and the delete trigger; `NewSessionForm` and `DeleteSessionBody` live beside the panel, and `diff-viewer.tsx` exports the `DiffCard` used by the approval window's diff view.

### Source map

| File | Role |
|---|---|
| [`src/client.tsx`](src/client.tsx) | Console page registration (`sessions`, order 40) |
| [`src/sessions-panel.tsx`](src/sessions-panel.tsx) | List reads, rate limit, stats hydration, create/delete/bind flows |
| [`src/sessions/session-card.tsx`](src/sessions/session-card.tsx) | Card layout, persona/model pickers, open/switch/delete gestures |
| [`src/sessions/charts.tsx`](src/sessions/charts.tsx) | Trajectory bars and context occupancy ring |
| [`src/sessions/context-occupancy.ts`](src/sessions/context-occupancy.ts) | Maps dsh `contextPressure` to a ring occupancy |
| [`src/sessions/diff-viewer.tsx`](src/sessions/diff-viewer.tsx) | Exported `DiffCard` (`@lucky/ui-settings-sessions/sessions/diff-viewer.js`) |
| [`src/sessions/shared.ts`](src/sessions/shared.ts) | Session row type and relative-time formatting |
| [`src/locales.ts`](src/locales.ts) | `sessions` namespace messages (zh/en) |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry this page mounts through.
- [@lucky/session](../../session/session/README.md) — session row shapes and the active pointer.
- [@lucky/agent](../../core/agent/README.md) — the agent registry and session-facing compatibility surface.
- [@lucky/ui-window-agents](../ui-window-agents/README.md) — the agents window a session opens into on the desktop.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly: the active session determines which persona prompt section and which model a turn uses, and the per-session persona and model pickers change those bindings; the list itself contributes no prompt content.

#### KV Cache effect

Switching the active session changes the prompt assembly for the next turn; within a session, changing its persona rewrites the `lucky:persona` section and invalidates prefix reuse from there.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Deleting a session archives it from dsh and clears lucky bindings, but session logs in `$DSH_HOME` and usage rows in `~/.lucky/usage.db` are kept by design.
- List reads are throttled to at least 1200 ms apart, so very rapid external updates can appear with a short delay.
- The new-session modal reports the backend's default working directory and dsh's global default model; it does not let you choose either at creation.
- A model dropdown only lists routes dsh's catalog reports; while the catalog is unavailable the last known list is kept.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
