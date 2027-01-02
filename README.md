# Lucky

English | [中文](README.zh.md)

A local AI agent whose window is a Live2D character.

The application is `apps/web` — the pet window, the settings console, the ask/approval popups, one vite build over `packages/client/*` — and `apps/desktop` is an Electron shell around it: no UI of its own and no port, just the OS-level half and the built tree served to its windows. Both talk over HTTP to `apps/cli` (package `lucky`, dsh's `apps/cli` shape), the launcher and local backend that owns the agent, the tool catalog, the model providers, the knowledge base, memory notes, skills, TTS and the messaging gateway. Lucky is the **provider layer**: clients speak one method-call RPC surface (`POST /api/<namespace>/<method>`, dsh's Typert wire envelope) plus the remaining static/media/webhook/health routes and the `/ws` WebSocket, and every handler delegates to `@lucky/agent-contract` services or lucky's packages. The agent runtime is `deepseek-harness` (`dsh`) — the default implementation behind that contract; Lucky is a dsh extension, not a separate agent framework: it adds support plugins on dsh's own seams and ships no loop, no model call path, no OpenAPI REST API and no profile layer of its own.

## Requirements

- Windows-first: the backend assumes it in several places (console code page, Git Bash for the model unzip, CRLF-safe editing)
- Node `^24.22.3 || >=26.13.1`
- pnpm

## Plugin development docs

The plugin development guide renders natively in the settings window under **插件开发** (directly above **插件**). Source lives in `docs/` as markdown plus `docs/site.json`; `pnpm build:docs` packages it into the web app's static manifest, served from the same origin as the app with no separate docs server.

## Quick start

```bash
pnpm install
pnpm dev     # backend on :14521 + the Live2D client
```

The first run seeds a complete `~/.lucky/config.json` and the default persona. No model is configured yet — pick a provider and model in the settings console (or per session).

## Layout

```
apps/cli/       CLI + backend: the launcher entry (src/bin.ts → lib/bin.js) and its tsconfigs (package "lucky")
apps/web/       the web application (package "@lucky/web"), served by the backend
apps/desktop/   Live2D Electron shell around the web application (package "lucky-live2d")
packages/       every capability, dsh-shaped as packages/<domain>/<name>
                (agent core session settings permissions memory persona skill mcp
                 providers tts stt gateway usage live2d registry util boot api client dsh)
plugins/        lucky-* dsh plugin packages (@lucky/*), built by scripts/build-plugins.mjs
scripts/        build-plugins.mjs
```

Nothing is reached across trees by path — no parent-relative `../../` imports: a package is imported by name through its `exports` map (including subpaths), and a contract two trees share lives in a package rather than in an alias into the other tree's source.

## Commands

```bash
pnpm dev             # server + desktop (concurrently)
pnpm serve           # backend only
pnpm web             # the web head: build apps/web, serve the app + its API at 127.0.0.1:5173, open the browser
pnpm desktop         # builds every lib + apps/web once, then watches both beside the shell
pnpm typecheck       # the static gates, part one
pnpm lint            # part two (one root .oxlintrc.json)
pnpm check           # typecheck + lint + version checks
pnpm check:versions  # released manifest versions + default dsh agent version sync
pnpm release:lucky <major|minor|patch|x.y.z>  # bump the shared lucky version across root, packages, apps and plugins (--dry-run plans)
pnpm release:dsh-agent <x.y.z>                # bump the default dsh agent version line and its pins (--dry-run plans)
pnpm release:verify  # version baseline + default dsh agent sync + publish order
pnpm build           # CLI build (tsc + tsdown → apps/cli/lib) + plugin libs + web dist + desktop shell
pnpm build:plugins   # plugin + shared package libs only
pnpm package:desktop:win:x64   # build + stage the runtime trees + the Windows installer
pnpm test                      # vitest run (packages/*/*/tests, plugins/*/tests, apps/*/tests, scripts/**/*.spec.ts)
```

`pnpm release:lucky` uses dsh's release-family design (`scripts/release/`): all lucky manifests — root `package.json`, `packages/*/*/package.json`, `apps/*/package.json`, `plugins/*/package.json` — share one version, released under `lucky-v<version>`. Lucky's default dsh agent version is declared once as the `@deepseek-ai/dsh` entry in `pnpm-workspace.yaml`'s `catalog:`; every `@deepseek-ai/dsh*` catalog entry, literal pin in a manifest and plugin dsh peer pin must equal it, which both `pnpm check:versions` and `pnpm release:verify` enforce. `pnpm release:dsh-agent <x.y.z>` updates that line together with the pins and refreshes `pnpm-lock.yaml` (needs registry access); both bump commands commit their changes and print the tag/rollout step.

A running dev session reloads itself, the way dsh's does. `vite build --watch` rewrites the document the backend serves, and the backend's stat-poll announces the rebuild, so every window reloads onto the new bundle. dsh's own `hmr` row — pointed at `plugins/` and `packages/` by the bundle patch — reloads the plugin libs the host loads by name once the watch build rewrites them, so an edit there reaches the running host without a restart. Code of the backend *process* is neither: a change to `apps/cli` or `packages/api` needs a restart.

## The `lucky` command

`lucky` doubles as the `dsh` command head: `lucky serve` runs the backend, `lucky web` runs the same backend with the web application mounted, `lucky desktop` runs the workspace Electron dev launcher, and any other invocation (`plugin`, `--profile`, `--patch`, `--dump-config`) boots the underlying dsh profile with Lucky's composition patch applied. The patch (`plugins/lucky-bundle/cordis.patch.yml`) is the map of Lucky's dsh surface — tool aggregate, permissions, persona, knowledge, memory, skills, MCP, gateway and the session-navigation bridge.

## Configuration

Lucky's own user-facing state lives in `~/.lucky/` — `config.json` for models, providers, TTS and the per-session persona bindings; `permissions.json` for the approval rules; plus the knowledge base, memory notes, skills and agents. External MCP servers and dsh provider/session state live in the dsh profile and storage under `$DSH_HOME`.

## Documentation

- `CLAUDE.md` — the working contract: the monorepo layout, the dsh-first law, the conventions, the on-disk layout.
- `docs/guide/development.md` — the standard development, branch, commit, version and release workflow.
- A README pair (`README.md` + `README.zh.md`) beside every package's source, describing its surface, implementation map, limits and dev notes.
- The dsh tree (`deepseek-harness`) is the implementation standard — its `docs/development.md`, `docs/architecture.md` and `AGENTS.md` are required reading before touching anything dsh-facing.
- The client surface is the provider-layer method RPC (`POST /api/<namespace>/<method>`; namespaces and methods are declared in `@lucky/agent-contract/remote.js`). There is no OpenAPI document.
