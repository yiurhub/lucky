---
description: "The session-navigation bridge into the dsh web UI — a client-only dsh bundle that exposes dsh's own session navigation as a page global for the desktop shell to execute."
kind: "package-reference"
---

# @lucky/dsh-bridge

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-bridge` carries one request — "open this session" — from a click in lucky's console to the dsh web UI, and nothing else. Navigation state lives inside the dsh page: `uiWorkspace` is a service of the page's own cordis context, unreachable from the host process and from any other window. So the plugin's whole payload is its browser half — loaded into the dsh web client because the package declares `dsh.client` — which exposes dsh's own `ctx.uiWorkspace.openSession` as a page global. The desktop shell owns the agents window and calls that global over Electron's `executeJavaScript` when a console click arrives: the call runs inside the page, on dsh's own service. No route, no polling, no persisted state.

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

The dsh plugin row is declared by the bundle patch, not by this package:

```yaml
- id: lucky-bridge
  name: '@lucky/dsh-bridge'
```

Installing the row is the whole setup: the browser half arrives with the dsh web client's own bundle loading. The host face mounts nothing. There is no config and no on-disk state.

### When to choose it

Use it whenever a click in lucky's own session list should land on that conversation in the dsh web UI. It is deliberately tiny and one-directional: it does not open windows, it does not know what a session list is, and it carries no data other than the id it is asked to open.

### The two sides

**Browser side.** `client.js` registers through dsh's own client loader (`window.__ModuleLoader__.load`, id equal to the package name) and sets `window.__OPEN_SESSION__ = (sessionId) => ctx.uiWorkspace.openSession(sessionId)` while its fiber lives, then announces itself with a `console.debug('__lucky_bridge_ready__')` marker. Nothing else — no timers, no fetches.

**Shell side.** The console click calls `openSessionInDsh(id)` (`@lucky/client-runtime/apis/sessions`): with a shell present it is one bridge invoke (`shell.dsh.openSession`), and main opens-or-focuses the agents window, then executes the page global in the dsh view if the bridge has announced itself; a first-open click queues the id instead and runs it when the marker arrives (30 s expiry). Without a shell (a browser tab) the click opens the dsh UI's own URL, whose restore logic decides what shows.

### Observable success and failures

A click that lands produces no user-visible confirmation beyond the dsh page navigating: the request is silent on both ends by design. A dsh app that never announces its bridge within the 30 s wait leaves the window open on its own restore logic — the click degrades to "open the agents window", never an error.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains why the bridge is shaped this way; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **A page global, because navigation lives in the page.** dsh's forwarded-event allowlist is closed to out-of-repo plugins (single remote-event registration, owned by dsh's own api-remotes plugin), no host-side service can navigate a page, and the page exposes no other entry — but lucky's client bundle legitimately receives the page's `ctx`, and the shell legitimately executes in a window it owns. Those two seams joined are the whole bridge.
- **The id rides as a JSON literal, never as code.** Main embeds `JSON.stringify(sessionId)` into the executed script; the page side receives a string.
- **Nothing on disk, nothing on the wire.** No route is mounted, no request is made; the plugin holds no state at all.
- **The client half is a static bundle, not a build.** The package's `exports` map points `./client` at `client.js` because the dsh web client loads it as-is; it pulls nothing from dsh's client modules, which is why the factory's `require` argument goes unused.

### Source map

| File | Role |
|---|---|
| [`client.js`](client.js) | The browser half: the module-loader registration and the page global over `ctx.uiWorkspace.openSession` |
| [`src/index.ts`](src/index.ts) | The plugin shape — `name`, empty `Config`, and a no-op `apply` (the client bundle is the whole plugin) |

### The call path

Console click → `openSessionInDsh` → `shell.dsh.openSession` (bridge IPC) → main `dsh:open-session` handler → `openWindow('agents')` → `executeJavaScript` on the dsh view → `window.__OPEN_SESSION__(id)` → `ctx.uiWorkspace.openSession(id)`. When the bridge has not mounted yet, main queues the id and flushes it on the `__lucky_bridge_ready__` console marker (`apps/desktop/src/agents-dsh.ts`), with a 30 s expiry.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the package-level contract is not enough:

- [`apps/desktop/src/agents-dsh.ts`](../../apps/desktop/src/agents-dsh.ts) — `registerDshOpenSession`, the shell half that owns the retry.
- [`packages/client/runtime/src/apis/sessions.ts`](../../packages/client/runtime/src/apis/sessions.ts) — `openSessionInDsh`, the click's entry.
- [`packages/client/ui-settings-sessions/src/sessions-panel.tsx`](../../packages/client/ui-settings-sessions/src/sessions-panel.tsx) — the click itself.
- [`plugins/lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) — the row that mounts this plugin.
- [Root README](../../README.md) — how the backend, the desktop client and the dsh host relate.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface, no tools, and no model-visible text. The bridge carries a session id between two user interfaces, and a turn is never involved.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what the bridge cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **Desktop only for navigation** — without a shell (a browser tab), a click opens the dsh UI's own URL and the page's restore logic, not the requested session: there is no page in that context lucky could reach.
- **A page that boots slower than 30 s loses the click** — the retry window lapses and the request is dropped; the window stays on its restore logic.
- **No acknowledgement path** — the caller learns only whether the page ran the global, never whether the session actually opened (an id dsh no longer knows throws inside `openSession`, contained by the page).
- **The client half needs dsh's web client** — it registers through `window.__ModuleLoader__` and injects `uiWorkspace`, so it does nothing in any other host.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. The one maintenance hazard is that the global's name is a literal in three places (the client bundle, main's executed script, and nothing else — the preload/contracts surface names the IPC channel, not the global); changing one without the others silently breaks the bridge, with no error on either side. The package is also unusual in the repo for shipping a hand-written browser bundle instead of a build output — `client.js` is consumed verbatim by the dsh web client, so it must stay dependency-free and in the module-loader shape dsh expects.

</details>
