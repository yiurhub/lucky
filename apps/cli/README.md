# Lucky CLI

English | [中文](README.zh.md)

`apps/cli` is the lucky launcher and backend application — package `lucky`, dsh's `apps/cli` shape. It owns one thin entry, `src/bin.ts` (built to `lib/bin.js` by tsc + tsdown), and no business logic: launch arguments come from `@lucky/boot-cli/args.js`, the dsh command head is the configured agent runtime adapter's (`@lucky/dsh-core/cli-head.js` → dsh's own `runCli`), and every service it starts resolves through an `@lucky/*` package. Its package name is load-bearing beyond the workspace: the name is what `appPackageJson()` (`@lucky/util-core/app-paths`) walks up from the process entry to find, and that path is the install anchor dsh profile resolution uses for lucky's bundles and plugins — one package named `lucky`, found in the workspace as `apps/cli/package.json` and in the installer as the staged `node_modules/lucky/package.json`.

## Entry modes

`process.argv` picks one of the surfaces.

| Invocation | What boots |
|---|---|
| no arguments, or `serve` | `initCoreServices()` (`@lucky/bootstrap`) then `serve()` (`@lucky/api-server`) — the provider-layer HTTP API on `http://127.0.0.1:14521` (method RPC at `POST /api/:namespace/:method` plus the remaining static/media/webhook/health routes and the `/ws` WebSocket; no OpenAPI) plus the embedded dsh web host on dsh's own default port |
| `web` | the same backend, bound to the web application's port (`5173`) as well as the configured one, with the app's document mounted at `/`; `--no-open` skips the default-browser handoff |
| `desktop` | the workspace's Electron development launcher — spawns `apps/desktop/scripts/dev.ts` from the repository root and forwards the arguments after `desktop` |
| anything else (`plugin`, `--profile`, `<profile>`, `--patch`, `--dump-config`, …, `-V`/`--version`, `--help`) | the dsh command head (`@lucky/boot-cli/head.js` → the dsh adapter's `runCli` call) — `lucky` replaces the `dsh` binary, no lucky service boots, and the composed profile tree owns the process |

`--dangerously-skip-permissions` and `--permission-mode <default|plan|acceptEdits|bypassPermissions>` apply to the serve/web and dsh-head modes; `parseLaunchArgs()` maps the flag pair onto dsh's `DSH_PERMISSION_MODE` preset and strips it before deciding, and the arguments that remain reach whichever surface. The dsh command head is dsh's own CLI launcher (`runCli` from `@deepseek-ai/dsh/lib/bin.js`), given the application-owned profile resolved against this package's manifest as the install anchor; `lucky -V`/`--version` prints this package's version, while help and parse diagnostics are dsh's. Inner arguments after the launcher's own flags ride into `ctx.cmdlineArgs` for the profile's app plugins to parse.

## Development

`pnpm serve` runs `node --import tsx src/bin.ts serve` from this directory — start it that way (or from here), never as raw node from the repository root: tsx resolves the tsconfig `paths` from the **cwd** and the runtime packages resolve through their `lib/`. `pnpm --filter lucky dev` adds `--watch`; `pnpm --filter lucky test` runs the vitest suite (`packages/*/*/tests`, `plugins/*/tests`, `apps/*/tests`).

Three tsconfigs, three jobs: `tsconfig.json` is the typecheck program, `tsconfig.build.json` adds `outDir`/`rootDir` for the build, and `tsconfig.plugins.json` is the wider program that also covers `plugins/*/src` and this package's tests — the check that keeps every plugin's use of the backend's modules honest. `pnpm build` here runs `tsc -p tsconfig.build.json` (emitting `lib/types/`) followed by `tsdown` (bundling `lib/bin.js` and the `--import` preload `lib/agent-overlay.js`), dsh's `apps/cli` build shape.

## Packaging

Nothing in this app is packaged directly. `pnpm package:desktop:win:x64` (root) drives the installer, and `apps/desktop/scripts/prepare-package.ts` stages this package's production closure into `backend/node_modules/`, giving it one home at `backend/node_modules/lucky/{package.json,lib}`: the spawn entry (`lib/bin.js`), the profile heal anchor and the install-scope package closure all name that one path (`exports` maps `./lib/*`). `bin.lucky` points at `lib/bin.js`, so the `lucky` a user runs is this dispatcher.

## Known limitations

- Windows-first, like the rest of the tree: console code page, the Git Bash lookup for the Live2D model unzip and CRLF-safe line edits all assume it.
- `lucky desktop` is a workspace development command: it resolves the desktop dev script from the repository root and has no packaged-install equivalent.
- `serve` binds `14521` unconditionally and `~/.lucky` has one home, so a second backend on the same machine fights the first over the port, the config file and the gateway engines.

## Dev Note

`src/bin.ts` is deliberately just the dispatch entry. Adding entry-point-specific init here is the one change this app must not take — the shared bring-up lives in `initCoreServices()`, which both this dispatcher and `serve()` call, so a new service belongs in `@lucky/bootstrap`, not in a branch of this file. `src/agent-overlay.ts` stays a second build entry because `apps/desktop` preloads it with `--import`.
