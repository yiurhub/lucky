---
description: "The session-navigation bridge from lucky's backend to the dsh web UI — a take-and-clear route on the host's own web server plus the browser half that opens the session it hands back."
kind: "package-reference"
---

# @lucky/dsh-bridge

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-bridge` carries one request — "open this session" — from lucky's backend to the dsh web UI, and nothing else. The request cannot ride dsh's forwarded-event allowlist (a closed set no out-of-repo plugin can extend), and a client-face plugin holds no private channel to its own host face, so the bridge uses the one seam both halves can reach: a named route registered on dsh's own web server. The host half holds a single pending session id in memory and hands it out take-and-clear; the browser half, loaded into the dsh web client because the package declares `dsh.client`, polls that route and calls `ctx.uiWorkspace.openSession` on whatever comes back. No navigation state is persisted, and nothing is exposed to the page for an outside caller to invoke.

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

Installing the row is the whole setup: the host half mounts its route and publishes the `luckyBridge` service when the plugin applies, and the browser half arrives with the dsh web client's own bundle loading. There is no config and no on-disk state.

### When to choose it

Use it whenever a click in lucky's own session list should land on that conversation in the dsh web UI. It is deliberately tiny and one-directional: it does not open windows, it does not know what a session list is, and it carries no data other than the id it is asked to open.

### The two sides

**Host side.** `LuckyBridgeService` (`luckyBridge`) has two methods: `setPending(sessionId)` records the session the next poll should open, `takePending()` returns it and clears it. A request nobody claims within 30 seconds reads as empty — a click must not navigate a page that only manages to boot minutes later. A second `setPending` before that poll replaces the first, because the user's latest click is the intent.

**Route.** `GET /lucky/session-open` answers `{ sessionId }` (`null` when nothing is pending). Any other method answers 405. The response carries `cache-control: no-store`.

**Browser side.** `client.js` registers through dsh's own client loader (`window.__ModuleLoader__.load`, id equal to the package name) and polls the same path once a second. It opens what it receives through `ctx.uiWorkspace.openSession(sessionId)`; a failed open is caught and logged, because the poll must outlive it. A host that is down or still booting makes the fetch fail, and the next tick retries.

**Backend side.** The route that records a request is `POST /api/v1/sessions/:id/dsh-open` in the session routes: `404` for an id the store does not have, `{ok:true}` once the id is recorded, and `{ok:false, reason}` (`host-down`, `bridge-absent`, `error`) when it cannot be — the caller's cue to keep whatever it did before. The desktop's session list calls it and opens the agents window regardless, so a bridge that is absent or still booting leaves today's behaviour untouched.

### Observable success and failures

A click that lands produces no user-visible confirmation beyond the dsh page navigating: the request is silent on both ends by design. A click that cannot be recorded is silent too — `ok:false` with a reason, never an error the user sees. An id dsh no longer knows fails loud inside `openSession` and is contained by the poll, so one bad request cannot stop the loop.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains why the bridge is shaped this way; the observable behavior is covered in [Use this package](#use-this-package).

### Design concept

- **A named route, because nothing else is reachable.** dsh's forwarded-event allowlist is closed to out-of-repo plugins, and the two faces of one plugin have no private channel between them; the host's own web server is the single surface both can address.
- **Take-and-clear, not a queue.** One click means one navigation, and the poll that takes the request is the one that clears it — no later poll can reopen the same session.
- **Nothing on disk.** A pending request lives in the service instance for at most 30 seconds; a host restart drops it, which is the right outcome for a navigation the user has already seen fail.
- **The client half is a static bundle, not a build.** The package's `exports` map points `./client` at `client.js` because the dsh web client loads it as-is; it pulls nothing from dsh's client modules, which is why the factory's `require` argument goes unused.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `name`, `inject: ['webServer']`, the `luckyBridge` service with `setPending` / `takePending` and the 30-second TTL, the JSON reply helper, and the route registration |
| [`client.js`](client.js) | The browser half: the module-loader registration, the one-second poll, and the `uiWorkspace.openSession` call with its interval cleanup |

### The poll

The interval is owned by `ctx.effect`, so disposing the plugin fiber clears it along with everything else. The poll contains its own failures at three levels — a fetch that fails returns and retries on the next tick, a non-OK response does the same, and a throwing `openSession` is caught per attempt — which is what keeps one deleted session id from stopping navigation for the rest of the session.

Electron throttles timers in a hidden window, so the agents window polling slower than once a second while it is closed is expected rather than a bug.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the package-level contract is not enough:

- [`packages/api/server/src/routes/session/sessions.ts`](../../packages/api/server/src/routes/session/sessions.ts) — `POST /api/v1/sessions/:id/dsh-open`, the recorder of a request.
- [`packages/client/runtime/src/apis/sessions.ts`](../../packages/client/runtime/src/apis/sessions.ts) — `openSessionInDsh`, the best-effort caller.
- [`packages/client/ui-settings/src/sessions-panel.tsx`](../../packages/client/ui-settings/src/sessions-panel.tsx) — the click that issues the request and opens the agents window.
- [`plugins/lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) — the row that mounts this plugin.
- [Root README](../../README.md) — how the backend, the desktop client and the dsh host relate.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface, no tools, and no model-visible text. The bridge carries a session id between two user interfaces, and a turn is never involved.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what the bridge cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **One pending request at a time** — a second click before the first poll replaces it; there is no queue and no history.
- **A request expires in 30 seconds** — a page that boots later than that never sees it, and nothing retries on the host side.
- **Take-and-clear is single-consumer** — with more than one dsh web client polling, only one of them can ever receive a given request, which is the intended behaviour but worth knowing when a second window appears to ignore a click.
- **Nothing survives a host restart** — the pending id is in-memory, and a request in flight when the host reboots is simply lost.
- **The handler checks nothing but the method** — dsh's route table serves a named route as the handler wrote it, so the bridge adds no per-caller check: whoever can reach the dsh web server's route can read, and consume, a pending session id.
- **The client half needs dsh's web client** — it registers through `window.__ModuleLoader__` and injects `uiWorkspace`, so it does nothing in any other host.
- **No acknowledgement path** — the backend learns only whether the request was *recorded*, never whether the dsh page actually opened the session.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. The one maintenance hazard is that the route path is a literal in both halves (the host's `src/index.ts` and the client bundle), because nothing can import across the tsx/bundle boundary; changing one without the other silently breaks the bridge, with no error on either side. The package is also unusual in the repo for shipping a hand-written browser bundle instead of a build output — `client.js` is consumed verbatim by the dsh web client, so it must stay dependency-free and in the module-loader shape dsh expects.

</details>
