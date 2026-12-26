# Lucky Server

English | [中文](README.zh.md)

`apps/server` is the backend application — package `lucky`, built of nothing but the run-mode entry in `src/index.ts`. It holds no logic: launch arguments come from `@lucky/boot-cli/args.js`, every service it starts is resolved through an `@lucky/*` package, and the entry only decides *which* surface this process becomes. Its package name is load-bearing beyond the workspace: the name is what `appPackageJson()` (`@lucky/util-core/app-paths`) walks up from the process entry to find, and that path is the install anchor dsh profile resolution uses for lucky's bundles and plugins — one package named `lucky`, found in the workspace as `apps/server/package.json` and in the installer as the staged `node_modules/lucky/package.json`.

## Entry modes

`process.argv` picks one of two surfaces.

| Invocation | What boots |
|---|---|
| no arguments, or `serve` | `initCoreServices()` (`@lucky/bootstrap`) then `serve()` (`@lucky/api-server`) — the provider-layer HTTP API on `http://127.0.0.1:14521` (method RPC at `POST /api/:namespace/:method` plus the remaining static/media/webhook/health routes and the `/ws` WebSocket; no OpenAPI) plus the embedded dsh web host on dsh's own default port |
| `web` | the same backend, bound to the web application's port (`5173`) as well as the configured one, with the app's document mounted at `/` |
| anything else (`plugin`, `--profile`, `<profile>`, `--patch`, `--dump-config`, …) | the dsh command head (`@lucky/boot-cli/head.js` → the dsh adapter's `runCli` call) — `lucky` replaces the `dsh` binary, no lucky service boots, and the composed profile tree owns the process |

`--dangerously-skip-permissions` and `--permission-mode <default|plan|acceptEdits|bypassPermissions>` apply to both modes; `parseLaunchArgs()` maps the flag pair onto dsh's `DSH_PERMISSION_MODE` preset and strips it before deciding, and the arguments that remain reach whichever surface. The dsh command head is dsh's own CLI launcher (`runCli` from `@deepseek-ai/dsh/lib/bin.js`), given the application-owned profile resolved against this package's manifest as the install anchor; `lucky -V`/`--version` prints this package's version, while help and parse diagnostics are dsh's. Inner arguments after the launcher's own flags ride into `ctx.cmdlineArgs` for the profile's app plugins to parse.

## Development

`pnpm serve` runs `node --import tsx src/index.ts serve` from this directory — start it that way (or from here), never as raw node from the repository root: tsx resolves the tsconfig `paths` from the **cwd**. `pnpm --filter lucky dev` adds `--watch`; `pnpm --filter lucky test` runs the vitest suite (`packages/*/*/tests`, `plugins/*/tests`, `apps/*/tests`).

Three tsconfigs, three jobs: `tsconfig.json` is the typecheck program, `tsconfig.build.json` adds `outDir`/`rootDir` for the build, and `tsconfig.plugins.json` is the wider program that also covers `plugins/*/src` — the check that keeps every plugin's use of the backend's modules honest. `pnpm build` here runs `tsc -p tsconfig.build.json` followed by `tsc-alias -p tsconfig.build.json`, so the emitted `dist/` carries no `@*` specifiers and the packaged backend boots on bare node.

## Packaging

Nothing in this app is packaged directly. `pnpm package:desktop:win:x64` (root) drives the installer, and `apps/desktop/scripts/prepare-package.ts` stages this package's production closure into `backend/node_modules/`, giving it one home at `backend/node_modules/lucky/{package.json,dist}`: the spawn entry, the profile heal anchor and the plugins' bare `lucky/dist/*` imports all name that one path (`exports` maps `./dist/*`). `bin.lucky` points at `dist/index.js`, so the `lucky` a user runs is this dispatcher.

## Known limitations

- Windows-first, like the rest of the tree: console code page, the Git Bash lookup for the Live2D model unzip and CRLF-safe line edits all assume it.
- `serve` binds `14521` unconditionally and `~/.lucky` has one home, so a second backend on the same machine fights the first over the port, the config file and the gateway engines.

## Dev Note

`src/index.ts` is deliberately just the entry. Adding entry-point-specific init here is the one change this app must not take — the shared bring-up lives in `initCoreServices()`, which both this dispatcher and `serve()` call, so a new service belongs in `@lucky/bootstrap`, not in a branch of this file.
