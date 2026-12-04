# Lucky Desktop

English | [中文](README.zh.md)

The desktop application is an Electron shell around the Lucky **web application**. The shell is deliberately thin, holds no UI of its own and opens no port: it spawns the **web head** on the bundled Node (so the backend it talks to is the one a browser reaches at the web app's URL — one instance, one address), speaking dsh's desktop-host lifecycle over its IPC channel — readiness and fatal boot reports as events, the shutdown → shutdown-complete exchange, and the update handoff's task lock — serves that application's built tree to every window over the `lucky-app://` scheme — a standard, secure origin the shell owns — and owns the OS-level half — window control (drag, resize, always-on-top, click-through), native dialogs, the offline recognizer, the bubble overlay, and the dsh agents view. Everything a window *renders* lives in `apps/web` and `packages/client/*`; everything the backend *does* lives in the app packages.

The scheme is what dsh's desktop uses in place of `file://`: a standard, secure origin the app owns, so a window's storage and CSP are the app's rather than a `file://` document's. `src/web-document.ts:appUrl` is the one place a window's URL is built — `lucky-app://app/…` over the built tree, unless `ELECTRON_RENDERER_URL` points it at a vite server — and that tree is the same `dist/` the backend serves, staged into the backend closure so there is one copy. The API is reached at an absolute URL from either origin, so nothing here forwards requests. The agents window is not a page: it is a `WebContentsView` navigated to the embedded dsh host's own URL, with the dsh token sheets injected into it. The pet window's composer is a second such view over the window's bottom edge: it loads the same host URL, crops the dsh document down to its real `InputBar` card (trigger menu included) and scales it to the pet card — so the Live2D input is dsh's input, with every feature, not a parallel composer.

One build pass produces the shell. `src/` is a flat TypeScript program compiled by `tsc -b` and bundled by `tsdown` into `lib/main.js` (ESM) and `lib/preload.cjs` (CJS, because a sandboxed preload is CommonJS even in an ESM package). The main process externalizes every third-party dependency — `pino`, `pino-pretty` and `sherpa-onnx-node` by name, because their worker and native binding must exist beside the artifact, and the rest because the staged app closure already ships them — and inlines only the workspace packages, which are consumed as TypeScript sources. A third-party module that ever reaches the bundle fails the build rather than shipping a second copy.

The preload exposes `window.lucky`: the capabilities only a shell has. Every data surface is HTTP through `@lucky/client-runtime/apis/*`, so the same document runs in a browser, where the bridge is simply absent and `@lucky/client-runtime/host.js` resolves that once.

## Develop

```bash
pnpm desktop                          # from the repo root
pnpm --filter lucky-live2d start      # skip the shell build, relaunch electron
```

`scripts/dev.ts` builds the shell (unless `--skip-build`), checks that the two artifacts Electron loads are on disk, and launches Electron; `pnpm desktop` builds every lib and `apps/web` once, then runs their watch builds beside the shell. There is no dev server: the shell serves the built application itself — the watch build rewrites that tree in place, the backend announces the rebuild and the windows reload themselves onto it, rather than a second origin with its own storage. What a running session reloads and what still needs a restart is in the root README's commands section. Startup is window-first — the pet window is created before the backend spawn, and the backend/plugin-window/session-restore work runs in a background task after it paints; `src/backend.ts` prefers the already-built `apps/server/dist/index.js` when it exists (`LUCKY_SERVER_SRC=1` forces the `src` + tsx path), so a launcher beside a built tree skips the tsx compile.

Main-process edits need a launcher restart: `tsc -b` + `tsdown` write `lib/`, and Electron holds the old bundle. A change under `packages/client/*` reaches the next web-app build, and needs the shell rebuilt too whenever the main process or the preload imports it, because `tsdown` inlines the workspace packages.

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
- **Auto-update is feed-driven.** A packaged shell arms `electron-updater` on launch against the feed the builder config declares, checks, and downloads; the next quit installs the staged version through the coordinator's gated handoff — request admission locked and the backend stopped gracefully first, and an unclean stop refuses the installation rather than racing a host that may still be writing. `electron-builder` is always invoked with `--publish never`, so an installer is uploaded deliberately rather than as a side effect of packing it, and an unsigned build resolves no feed at all (`publish` is `null`) and can never update itself.
- **Windows signing is environment-driven only.** The unsigned path is wired (`package:win:x64:unsigned` strips `CSC_*` and disables identity discovery); the certificate path is not.
- **No tests.** The shell is covered by running it; there is no suite for the window registry or the IPC surface.

## Dev Note

The shape is dsh's desktop, adopted deliberately: the flat `src/`, the `tsc -b` + `tsdown` split, the externalized-versus-inlined dependency rule, per-target build roots, and the declarative electron-builder config all come from `apps/desktop` in deepseek-harness. Two things necessarily differ, because the products differ: the scheme is `lucky-app://` rather than dsh's `dsh-app://`, and the app art lives in `@lucky/assets` rather than in a `resources/` directory, so no icon is copied into this tree.
