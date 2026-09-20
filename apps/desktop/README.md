# Lucky Desktop

English | [中文](README.zh.md)

The desktop application is an Electron shell around the Lucky backend. The shell is deliberately thin and holds no product logic: it spawns the backend on the bundled Node, loads the renderer, and owns window state. Everything a window *renders* lives in `packages/client/*`, and everything the backend *does* lives in the app packages — so the shell's own `src/` is 19 files of process plumbing.

The renderer is one shared `index.html` entry dispatching on `?window=` — blank means the pet, plus `console`, `agents`, `flyout`, and `bubbles` — with `ask.html` and `approval.html` as dedicated lightweight entries so those popups skip the shared chunk. The agents window is not a page: it is a `WebContentsView` navigated to the embedded dsh host's own URL, with the dsh token sheets injected into it.

Two build passes produce the app. `src/` is a flat TypeScript program compiled by `tsc -b` and bundled by `tsdown` into `lib/main.js` (ESM) and `lib/preload.cjs` (CJS, because a sandboxed preload is CommonJS even in an ESM package). `renderer/` is a browser app with its own vite config, built into `dist/`. The split matters: the main process externalizes every third-party dependency — `pino`, `pino-pretty` and `sherpa-onnx-node` by name, because their worker and native binding must exist beside the artifact, and the rest because the staged app closure already ships them — and inlines only the workspace packages, which are consumed as TypeScript sources. A third-party module that ever reaches the bundle fails the build rather than shipping a second copy.

## Develop

```bash
pnpm desktop                          # from the repo root
pnpm --filter lucky-live2d start      # skip the shell build, relaunch electron
```

`scripts/dev.ts` builds the shell, starts the renderer's vite server on a pinned port, waits for it to answer, and launches Electron with `ELECTRON_RENDERER_URL` set — the same switch a packaged run leaves unset. The port is pinned and `strictPort` is on because the renderer's origin *is* its storage origin: a dev server that drifts to 5174 is a different origin with an empty `localStorage`, so the window's saved nav layout and theme silently read as defaults.

Renderer edits hot-reload through vite. Main-process edits do not — `tsc -b` + `tsdown` write `lib/`, and Electron holds the old bundle — so restart the launcher after changing `src/`. A change under `packages/client/*` also needs a restart: those packages are consumed through their `exports` map, which points at `src/`, so vite picks them up but the shell's `tsdown` pass has already run.

The renderer talks to the backend over `http://localhost:14521`. Chat streams over SSE (`POST /api/v1/chat`); the request carries no tools, because the Live2D stage tools are registered in `ctx.tools` like every other Lucky tool and the *renderer* executes the calls it receives on the stream (`client-tool:<name>` / `client-tool-end:<name>`).

### Runtime hot load

Nothing in the shell watches the filesystem. A persona or config edit — by hand, by a route, or by an agent's tool call — is observed by the backend, announced on its event bus, and relayed over the `/api/v1/chat/events` WebSocket to every open window. That is why the shell has no `chokidar` dependency and why the earlier per-window IPC broadcast channels are gone: one observer, one announcement, every client.

The one thing the backend cannot announce is the pet switching which session it follows — that is the shell's own state, so `rebindSession()` sends a `session:switched` IPC and the renderer re-reads the persona triple.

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

The shape is dsh's desktop, adopted deliberately: the flat `src/`, the `tsc -b` + `tsdown` split, the externalized-versus-inlined dependency rule, per-target build roots, and the declarative electron-builder config all come from `apps/desktop` in deepseek-harness. Two things necessarily differ, because the products differ: the renderer here is a vite application rather than four static files, and the app art lives in `@lucky/assets` rather than in a `resources/` directory, so no icon is copied into this tree.
