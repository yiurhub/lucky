# Lucky Desktop

English | [中文](README.zh.md)

The desktop application is an Electron shell around the Lucky **web application**. The shell is deliberately thin, holds no UI of its own and opens no web port: it spawns the API head (`serve`) on the bundled Node — the backend it talks to on the configured API port, with the same dsh desktop-host lifecycle over its IPC channel (readiness and fatal boot reports as events, the shutdown → shutdown-complete exchange, and the update handoff's task lock) — serves that application's built tree to every window over the `lucky-app://` scheme — a standard, secure origin the shell owns — and owns the OS-level half — window control (drag, resize, always-on-top, click-through), native dialogs, the offline recognizer, the bubble overlay, and the dsh agents view. Everything a window *renders* lives in `apps/web` and `packages/client/*`; everything the backend *does* lives in the app packages.

The scheme is what dsh's desktop uses in place of `file://`: a standard, secure origin the app owns, so a window's storage and CSP are the app's rather than a `file://` document's. `src/web-document.ts:appUrl` is the one place a window's URL is built — `lucky-app://app/…` over the built tree, unless `ELECTRON_RENDERER_URL` points it at a vite server — and that tree is the same `dist/` the backend serves, staged into the backend closure so there is one copy. The API is reached at an absolute URL from either origin, so nothing here forwards requests. The agents window is not a page: it is a `WebContentsView` navigated to the embedded dsh host's own URL, with the dsh token sheets injected into it. The pet window's composer is a second such view over the window's bottom edge: it loads the same host URL, crops the dsh document down to its real `InputBar` card (trigger menu included) and scales it to the pet card — so the Live2D input is dsh's input, with every feature, not a parallel composer.

One build pass produces the shell. `src/` is a flat TypeScript program compiled by `tsc -b` and bundled by `tsdown` into `lib/main.js` (ESM) and `lib/preload.cjs` (CJS, because a sandboxed preload is CommonJS even in an ESM package). The main process externalizes every third-party dependency — `pino`, `pino-pretty` and `sherpa-onnx-node` by name, because their worker and native binding must exist beside the artifact, and the rest because the staged app closure already ships them — and inlines only the workspace packages, which are consumed as TypeScript sources. A third-party module that ever reaches the bundle fails the build rather than shipping a second copy.

The preload exposes `window.lucky`: the capabilities only a shell has. Every data surface goes through `@lucky/client-runtime/apis/*` — the provider-layer method RPC over the Remote client, pushed frames over the `/ws` WebSocket, static/media bytes over the media routes — so the same document runs in a browser, where the bridge is simply absent and `@lucky/client-runtime/host.js` resolves that once.

## Develop

```bash
pnpm desktop                          # from the repo root
pnpm --filter lucky-live2d start      # skip the shell build, relaunch electron
```

`scripts/dev.ts` builds the shell (unless `--skip-build`), checks that the two artifacts Electron loads are on disk, and launches Electron; `pnpm desktop` builds every lib and `apps/web` once, then runs their watch builds beside the shell. There is no dev server: the shell serves the built application itself — the watch build rewrites that tree in place, the backend announces the rebuild and the windows reload themselves onto it, rather than a second origin with its own storage. What a running session reloads and what still needs a restart is in the root README's commands section. Startup is window-first — the pet window is created before the backend spawn, and the backend/plugin-window/session-restore work runs in a background task after it paints; `src/backend.ts` prefers the already-built `apps/cli/lib/bin.js` when it exists (`LUCKY_SERVER_SRC=1` forces the `src` + tsx path), so a launcher beside a built tree skips the tsx compile. The pet window stays hidden until the followed session's persona resolves to an installed Live2D model (reported by the pet document; an explicit tray hide still wins), and the tray show/hide row is offered only while that model exists.

Main-process edits need a launcher restart: `tsc -b` + `tsdown` write `lib/`, and Electron holds the old bundle. A change under `packages/client/*` reaches the next web-app build, and needs the shell rebuilt too whenever the main process or the preload imports it, because `tsdown` inlines the workspace packages.

Chat turns start over the `chat.send` RPC and stream their frames over the `/ws` WebSocket; the request carries no tools, because the Live2D stage tools are registered in `ctx.tools` like every other Lucky tool and the *pet window* executes the calls it receives on the stream (`client-tool:<name>` / `client-tool-end:<name>`).

### Runtime hot load

Nothing in the shell watches the filesystem. A persona or config edit — by hand, by an RPC method, or by an agent's tool call — is observed by the backend, announced on its event bus, and relayed over the `/ws` WebSocket to every open window. That is why the shell has no `chokidar` dependency and why the earlier per-window IPC broadcast channels are gone: one observer, one announcement, every client.

Which session a window follows is not shell state either: it is the backend's active-session flag, so the `sessions.bind` RPC announces the move on the same bus and every window re-reads what it shows.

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

### Publish updates

Packaging and publication follow dsh desktop's release pipeline, with Lucky's brand on the environment variables and artifact names. Release settings come from `apps/desktop/.env.<platform>` (copy `.env.windows.example` / `.env.macos.example`; files are Git ignored) or from the shell environment. A signed build writes `<target>-release.json` beside the artifacts after electron-builder succeeds; upload validates that completion record, the channel metadata and every artifact hash before any network write, uploads binaries under `lucky-desk/bin/<target>/` and channel metadata under `lucky-desk/feeds/<target>/`, and records credential-free evidence under `.build/upload-records/`.

```bash
LUCKY_DESKTOP_AUTO_UPDATE_ENV=test DOWNLOAD_TEST_ORIGIN=https://download.example.com   pnpm package:desktop:win:x64 -- --build-version 1.0.0-test.20261218.1
pnpm --filter lucky-live2d upload:win:x64
pnpm --filter lucky-live2d upload:latest:win:x64   # production fixed installer at /desktop/lucky-latest-windows-x64.exe
pnpm --filter lucky-live2d purge:latest            # refresh production fixed installer through EdgeOne
```

`--build-version` (or `LUCKY_DESKTOP_BUILD_VERSION`) publishes a test build extending the manifest version without editing manifests; production releases use the manifest version. Test and nightly identifiers use the actual Asia/Shanghai creation date and a sequence starting at 1 for each base and date. Upload commands exist for `win-x64`, `mac-arm64` and `mac-x64`; production `--latest` requires the stable channel and `DOWNLOAD_PROD_EO_ZONE_ID` for the EdgeOne cache purge.

### GitHub Releases update source

`LUCKY_DESKTOP_UPDATE_SOURCE` selects the update source sealed into the installer at packaging time (`default` by default, or `github`; it is not a runtime switch). With `github`, electron-builder writes a `github` publish configuration into `app-update.yml` for the first repository, no `DOWNLOAD_*_ORIGIN` is required, and the COS upload commands reject the build. `LUCKY_DESKTOP_UPDATE_GITHUB_REPOS` lists several GitHub update sources (comma- or space-separated `owner/repo`; the first is the publish target); the packaged app checks every listed repository through electron-updater's GitHubProvider and installs the newest applicable release. `LUCKY_DESKTOP_UPDATE_GITHUB_REPO` names the single repository (default `yiurhub/lucky`) when the list is unset:

```bash
LUCKY_DESKTOP_UPDATE_SOURCE=github LUCKY_DESKTOP_UPDATE_CHANNEL=stable   pnpm package:desktop:win:x64
LUCKY_DESKTOP_UPDATE_SOURCE=github LUCKY_DESKTOP_UPDATE_CHANNEL=nightly LUCKY_DESKTOP_BUILD_VERSION=1.0.0-nightly.20261230.1   pnpm package:desktop:win:x64
```

Packaging deliberately runs electron-builder with `--publish never`; publish the generated installer, its `.blockmap`, and the channel metadata (`latest.yml` for stable, `nightly.yml` for nightly) to a GitHub Release in that repository. electron-updater discovers the stable channel from the repository's latest release (`latest.yml`; tag `lucky-v1.0.0`, title `v1.0.0`) and the nightly channel from prerelease tags whose semver prerelease identifier is `nightly` (`nightly.yml`; tag `v1.0.0-nightly.20261230.1`, title `v1.0.0-nightly.20261230.1`, marked as a prerelease). GitHub nightly builds therefore use the `nightly` build-version prefix, while stable and server-feed builds keep the `test` prefix.

```bash
# Stable release (no build-version override; product version from the manifests)
LUCKY_DESKTOP_UPDATE_SOURCE=github LUCKY_DESKTOP_UPDATE_CHANNEL=stable pnpm package:desktop:win:x64
gh release create lucky-v1.0.0 --latest --title "v1.0.0" \
  apps/desktop/.build/targets/win-x64/artifacts/lucky-1.0.0-win-x64.exe \
  apps/desktop/.build/targets/win-x64/artifacts/lucky-1.0.0-win-x64.exe.blockmap \
  apps/desktop/.build/targets/win-x64/artifacts/latest.yml

# Nightly prerelease (semver prerelease identifier must be `nightly`)
LUCKY_DESKTOP_UPDATE_SOURCE=github LUCKY_DESKTOP_UPDATE_CHANNEL=nightly LUCKY_DESKTOP_BUILD_VERSION=1.0.0-nightly.20261230.1 pnpm package:desktop:win:x64
gh release create v1.0.0-nightly.20261230.1 --prerelease --title "v1.0.0-nightly.20261230.1" \
  apps/desktop/.build/targets/win-x64/artifacts/lucky-1.0.0-nightly.20261230.1-win-x64.exe \
  apps/desktop/.build/targets/win-x64/artifacts/lucky-1.0.0-nightly.20261230.1-win-x64.exe.blockmap \
  apps/desktop/.build/targets/win-x64/artifacts/nightly.yml
```

Creating the same release through the GitHub web UI works too; attach the same three files. A release without its channel metadata file cannot update clients.

Release settings follow dsh's security model. `apps/desktop/.env.<platform>` is Git ignored and never enters a package; it is the local convenience file (keep COS secret keys out of it when practical). For shared machines, `LUCKY_PACKAGING_PRESET` (`test` or `production`) + `LUCKY_PACKAGING_CONFIG_DIR` (absolute directory outside the checkout) read `presets/<preset>.env` with a public-only whitelist — credentials are rejected there — starting from `config/windows-packaging/*.env.example`. On Windows, COS keys can stay DPAPI-encrypted in an external CLIXML file and be injected only into the upload child process by `scripts/upload-with-credentials.ps1 -CredentialFile <file> -Environment test -Target win-x64 -Bucket <bucket> -Upload`; without `-Upload` it only verifies decryption and environment injection. Upload plans, records and logs carry env names and hashes, never credential values.

## Known limitations

- **macOS signing and notarization are not implemented.** `electron-builder.config.mjs` declares the mac targets and their icon, but there is no keychain setup, no two-channel notarization, and no signature verification step.
- **Auto-update follows dsh desktop's design.** The coordinator, schedule, channel selection, feed headers, stale-target discard and settings storage come from dsh: feed-discovered versions are semver-compared after channel selection (server feeds allow prereleases with downgrades refused; GitHub stable follows the latest release and nightly follows `nightly` prerelease tags), checked at launch/focus/resume with exponential backoff, downloaded and installed only on explicit user action through the gated handoff (request admission locked and the backend stopped gracefully first; an unclean stop refuses installation). A release carries both the application and its matching dsh agent packages (the feed receives `x-client-bundled-dsh-version`), so one download and install updates lucky and the agent together — there is no separately installed agent layer. `electron-builder` is always invoked with `--publish never`, so an installer is uploaded deliberately rather than as a side effect of packing it, and an unsigned build resolves no feed at all (`publish` is `null`).
- **Windows signing is environment-driven only.** The unsigned path is wired (`package:win:x64:unsigned` strips `CSC_*` and disables identity discovery); the certificate path is not.
- **Limited tests.** Pure configuration, update-settings, build-version, window and tray-position helpers have unit tests under `tests/`; the Electron window registry and IPC surface are covered by running the shell.

## Dev Note

The shape is dsh's desktop, adopted deliberately: the flat `src/`, the `tsc -b` + `tsdown` split, the externalized-versus-inlined dependency rule, per-target build roots, and the declarative electron-builder config all come from `apps/desktop` in deepseek-harness. Two things necessarily differ, because the products differ: the scheme is `lucky-app://` rather than dsh's `dsh-app://`, and the app art lives in `@lucky/assets` rather than in a `resources/` directory, so no icon is copied into this tree.
