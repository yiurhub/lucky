# Lucky Desktop

English | [中文](README.zh.md)

The desktop application is an Electron shell around the Lucky **web application**. The shell is deliberately thin, holds no UI of its own and opens no port: it spawns the **web head** on the bundled Node (so the backend it talks to is the one a browser reaches at the web app's URL — one instance, one address), loads that application at its own URL — one origin, so the desktop and a browser share one set of stored preferences — and owns the OS-level half — window control (drag, resize, always-on-top, click-through), native dialogs, the offline recognizer, the bubble overlay, and the dsh agents view. Everything a window *renders* lives in `apps/web` and `packages/client/*`; everything the backend *does* lives in the app packages.

The scheme is what dsh's desktop uses in place of `file://`: a standard, secure origin the app owns, so a window's storage and CSP are the app's rather than a `file://` document's. `src/web-document.ts:appUrl` is the one place a window's URL is built — in dev it points at the web app's vite server, and a packaged run resolves the same `dist/` the backend serves, staged into the backend closure so there is one copy. The API is reached at an absolute URL from either origin, so nothing here forwards requests. The agents window is not a page: it is a `WebContentsView` navigated to the embedded dsh host's own URL, with the dsh token sheets injected into it.

One build pass produces the shell. `src/` is a flat TypeScript program compiled by `tsc -b` and bundled by `tsdown` into `lib/main.js` (ESM) and `lib/preload.cjs` (CJS, because a sandboxed preload is CommonJS even in an ESM package). The main process externalizes every third-party dependency — `pino`, `pino-pretty` and `sherpa-onnx-node` by name, because their worker and native binding must exist beside the artifact, and the rest because the staged app closure already ships them — and inlines only the workspace packages, which are consumed as TypeScript sources. A third-party module that ever reaches the bundle fails the build rather than shipping a second copy.

The preload exposes `window.lucky`: the capabilities only a shell has. Every data surface is HTTP through `@lucky/client-runtime/apis/*`, so the same document runs in a browser, where the bridge is simply absent and `@lucky/client-runtime/host.js` resolves that once.

## Develop

```bash
pnpm desktop                          # from the repo root
pnpm --filter lucky-live2d start      # skip the shell build, relaunch electron
```

`scripts/dev.ts` builds the shell, starts the web app's vite server on a pinned port, waits for it to answer, and launches Electron with `ELECTRON_RENDERER_URL` set — the same switch a packaged run leaves unset. The port is pinned and `strictPort` is on because the document's origin *is* its storage origin: a dev server that drifts to 5174 is a different origin with an empty `localStorage`, so a window's saved prefs silently read as defaults.

Web-app edits hot-reload through vite. Main-process edits do not — `tsc -b` + `tsdown` write `lib/`, and Electron holds the old bundle — so restart the launcher after changing `src/`. A change under `packages/client/*` also needs a restart: those packages are consumed through their `exports` map, which points at `src/`, so vite picks them up but the shell's `tsdown` pass has already run.

Chat streams over SSE (`POST /api/v1/chat`); the request carries no tools, because the Live2D stage tools are registered in `ctx.tools` like every other Lucky tool and the *pet window* executes the calls it receives on the stream (`client-tool:<name>` / `client-tool-end:<name>`).

### Runtime hot load

Nothing in the shell watches the filesystem. A persona or config edit — by hand, by a route, or by an agent's tool call — is observed by the backend, announced on its event bus, and relayed over the `/api/v1/chat/events` WebSocket to every open window. That is why the shell has no `chokidar` dependency and why the earlier per-window IPC broadcast channels are gone: one observer, one announcement, every client.

Which session a window follows is not shell state either: it is the backend's active-session flag, so `POST /api/v1/sessions/:id/bind` announces the move on the same bus and every window re-reads what it shows.

## Package

```bash
pnpm package:desktop:win:x64          # from the repo root
pnpm --filter lucky-live2d package    # the host target, without the root build
```

`scripts/package-target.ts` is the only entry: it builds the workspace, stages the runtime and the backend closure, then hands the tree to electron-builder. Nothing is assembled by the packaging config — `scripts/prepare-package.ts` materializes every resource under `.build/targets/<target>/` and verifies it, and `electron-builder.config.mjs` only names what is already there.

| Path under `.build/targets/<target>/` | What it is |
|---|---|
| `runtime/` | The bundled Node (downloaded, SHASUMS-verified, self-checked) the packaged backend spawns |
| `backend/` | The staged backend: the `lucky` app package, its production closure, and the composition overlay |
| `app/` | The Electron app's own dependency closure, packed beside the app build |
| `artifacts/` | electron-builder's output (`unsigned-artifacts/` when unsigned) |

Signing credentials never reach the build steps: `package-target.ts` runs the build with them stripped, and only the electron-builder invocation gets the mirror and system-CA environment a shell prefix cannot deliver.

## Known limitations

- **macOS signing and notarization are not implemented.** `electron-builder.config.mjs` declares the mac targets and their icon, but there is no keychain setup, no two-channel notarization, and no signature verification step.
- **No upload or auto-update.** `publish` is `null`, so an installer is built to be uploaded deliberately rather than as a side effect of packing it.
- **Windows signing is environment-driven only.** The unsigned path is wired (`package:win:x64:unsigned` strips `CSC_*` and disables identity discovery); the certificate path is not.
- **No tests.** The shell is covered by running it; there is no suite for the window registry or the IPC surface.

## Dev Note

The shape is dsh's desktop, adopted deliberately: the flat `src/`, the `tsc -b` + `tsdown` split, the externalized-versus-inlined dependency rule, per-target build roots, and the declarative electron-builder config all come from `apps/desktop` in deepseek-harness. Two things necessarily differ, because the products differ: the windows load the application at its served URL rather than over a shell-owned scheme — lucky's backend serves the app, so the shell has no document of its own to serve, and sharing that origin is what keeps one set of preferences across the desktop and a browser — and the app art lives in `@lucky/assets` rather than in a `resources/` directory, so no icon is copied into this tree.
