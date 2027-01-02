# AGENTS.md

Lucky is a Cordis host: a generic provider layer (HTTP method-RPC backend, plugin host, web application) with dsh as its default agent implementation, wrapped by an Electron Live2D desktop shell. Read [docs/agents/architecture.md](docs/agents/architecture.md) before changing `packages/`, and [docs/agents/AGENTS.md](docs/agents/AGENTS.md) before writing docs.

`CLAUDE.md` is the condensed project instruction file; the `docs/agents/` set is the detailed reference it links to.

## Repository layout

```
apps/cli/        the lucky launcher + backend entry (package name "lucky", src/bin.ts -> lib/bin.js)
apps/web/        @lucky/web — vite build over packages/client/* (one index.html per window via ?window=)
apps/desktop/    lucky-live2d — Electron shell: spawns the web head, serves apps/web dist over lucky-app://,
                 owns window control, native dialogs, STT, bubbles overlay, auto-update
packages/
  agent/contract, runtime   engine-neutral provider contract + runtime selector (dsh default)
  api/server, types         method-RPC backend (POST /api/:namespace/:method) + /ws event socket
  boot/bootstrap            single init source: initCoreServices() -> setup()
  core/agent, tools         compatibility surface around the agent engine + tool contract
  dsh/core                  dsh host boot, firehose frame derivation, session log facade, runtime provider
  plugin/{manager,agent-sdk,host,cc-switch}   lucky plugin manager, SDK contract, lucky-host row, provider presets
  client/*                  browser sources (not built): contracts, runtime, ui-theme, ui-primitives,
                            ui-components, chat, live2d-stage, ui-window*, ui-settings*, ...
  session, settings, persona, memory, skill, mcp, providers, tts, stt, gateway, usage, live2d, registry
  util/{assets,core,events,home-paths}
plugins/         built-in dsh rows (@lucky/dsh-*), composed by plugins/lucky-bundle/cordis.patch.yml
docs/            plugin developer docs markdown + site.json (rendered natively in console) + docs/agents/ (agent-facing docs)
scripts/         build-plugins.mjs, build-docs.mjs, release/, verify-version-sync.ts, run-oxlint.ts
.agents/skills/  product workflows (lucky-character, lucky-gateway, ...)
```

## Commands

```sh
pnpm dev                  # server + web/lib watch builds + desktop
pnpm web                  # build apps/web + docs, serve app + API at http://127.0.0.1:5173
pnpm serve                # backend only: node --import tsx src/bin.ts serve (cwd apps/cli)
pnpm desktop              # build plugins/docs/web once, then watch + Electron
pnpm build                # CLI tsc+tsdown, plugin libs, docs, web dist, desktop shell
pnpm build:plugins        # rebuild packages/*/* and plugins/* lib/ (node-side consumers resolve lib/)
pnpm build:web            # rebuild apps/web/dist only
pnpm build:docs           # plugin docs manifest -> apps/web/public/plugin-docs
pnpm typecheck            # pnpm -r typecheck (server tsc + plugins + desktop)
pnpm lint                 # oxlint + tsgolint (single root .oxlintrc.json)
pnpm test                 # vitest run
pnpm check                # typecheck + lint + check:versions
pnpm check:versions       # released version sync + dsh agent version sync
pnpm release:lucky <bump> # bump the lucky family (root + manifests + lockfile) and commit
pnpm release:dsh-agent <x.y.z>  # bump the default dsh agent line + its pins
pnpm release:verify       # version baseline + dsh agent sync + publish order
pnpm sync:dsh-input       # re-sync the dsh chat input mirror; check:dsh-input verifies
```

Dependency operations use pnpm (`nodeLinker: hoisted`). tsx resolves `paths` from cwd: start the server through pnpm scripts or from `apps/cli/`, never raw node from root.

**Stale-artifact trap**: `apps/cli/lib/`, `plugins/*/lib/`, `packages/*/*/lib/` and `apps/web/dist/` are build outputs; node-side consumers and the desktop resolve `exports` to `lib/`. Run `pnpm build:plugins` (or `pnpm build`) before verifying anything that reads built output; a web-only change needs `pnpm build:web` (the backend's client-artifact watch reloads windows on rebuilt frames).

## Conventions

- **dsh-first** — dsh is the primary engine; lucky is additive extension support only. Never modify dsh upstream; compose through its official seams (ctx.tools/skills/pluginManager/settings, approval/user-questions waterfalls, `--patch` overlay). Verify APIs against installed `node_modules/@deepseek-ai/*` source; if a seam is missing, report it instead of inventing a lucky-side replacement.
- **Provider layer, not engine** — clients speak only the method-RPC surface (`REMOTE_NAMESPACES` in `@lucky/agent-contract/remote.js`), and handlers delegate to engine-neutral contract services. No module imports an engine directly; the engine is selected by configuration (`agent.runtime`, default `dsh`).
- **Lucky services live directly on ctx** — `ctx.tray`, `ctx.personas`, `ctx.adapters`, `ctx.config` are Cordis services provided by `@lucky/plugin-host`; `HostContext extends Context` lives in `@lucky/agent-sdk`. Never wrap lucky services under `ctx.lucky.*` and never `declare module '@deepseek-ai/cordis'` in lucky.
- **No reinvention** — reuse lucky's own kit first (`@lucky/ui-primitives` is lucky's system component library — `Badge` for every read-only label; dsh's `DisclosureRow` / `MarkdownText` only where the kit has no equivalent). Never rebuild a lucky surface on dsh's `Tag` / `Pill` / `StateDot`, and never restyle a surface the request did not name. Do not port or reimplement a mechanism dsh already ships; the one permitted transplant is the desktop update coordinator/schedule/provider, which dsh keeps inside its desktop app and publishes nowhere.
- **No degradation paths** — migrate once and delete the old path; no legacy overlay, fallback, or dual-read. Fail loud.
- **Minimal code** — shortest working diff, stdlib/native features before new code, deletion before addition. No verbose comments or scaffolding for hypothetical futures.
- **Naming** — plain names, no product prefixes or god-objects (`updates`, `downloadUpdate`, `installUpdate`, `HostContext`, `ctx.config`, `bundledDshVersion`). Follow dsh's identifiers where dsh has the concept.
- **Comments describe mechanism, not values** — JSDoc above the signature, 2–3 lines; no file/line cross-references, no module archaeology, no Live2D part ids or model names.
- **Every package carries a README pair** — `README.md` + `README.zh.md` in dsh's format, plus `README.i18n.yaml` blob hashes re-recorded with `git hash-object` after either side changes. Domain directories carry the `package-group` pair; `apps/*` the app-shape pair.
- **Windows-first** — the tree assumes Windows; extend the existing handling rather than adding platform branches.
- **Atomic edits** — files end with one trailing newline (`git diff --cached --check` before committing).
- **Imports** — `.ts` sources, every specifier carries `.js` (NodeNext). Cross-tree access goes through a `@lucky/*` package name via its `exports` map, never a relative path across trees. Browser packages (`packages/client/*` except `@lucky/contracts`) are sources, not builds; `@lucky/contracts` declares `lib/` and must be rebuilt after edits.
- **No parent-relative imports across package boundaries** — enforced by `scripts/no-parent-imports.spec.ts`.

## Workflow

- Never commit directly to `master`: branch from up-to-date `origin/master` (`feat/`, `fix/`, `docs/`, `chore/`, `refactor/`, `test/`, `release/`), one worktree per branch. Rebase with `rerere.enabled=true`; rewrites use `--force-with-lease`. Conventional commits `type(scope): summary`; delete branches after merge and `git fetch --prune`.
- Match checks to the surface you touched: targeted vitest specs, `pnpm typecheck`, `pnpm lint`, `pnpm check:versions`, plus `pnpm build:plugins` / `pnpm build:web` / `pnpm --filter lucky build` when built output is read. Run `pnpm test` for cross-cutting or persistence changes. Report only commands actually run.
- Never hand-edit a manifest version: `pnpm release:lucky <major|minor|patch|x.y.z>` updates all manifests + lockfile and commits `release(lucky): <version>`; a human tags `lucky-v<version>` after merge.
- Docs accompany code: update the owning README pair (+ hash) and JSDoc when a surface changes.

## Review rules

Before finishing, self-review against [docs/agents/core-guidelines/README.md](docs/agents/core-guidelines/README.md). Read [docs/agents/defensive-patterns/README.md](docs/agents/defensive-patterns/README.md) before changing a package surface, remote method, client component/state, bubble/TTS projection, or lifecycle/teardown code.

## Type safety and documentation

Everything compiles under `strict`; avoid `any` and `as unknown` escapes — validate at real boundaries (config, durable files, wire/JSON, model/tool input) and trust TypeScript inside. Every exported symbol carries concise JSDoc for its contract; comments state behavior, failure, timing, and ownership facts, not reasoning transcripts. Documentation structure, writing rules, and the README bilingual convention live in [docs/agents/AGENTS.md](docs/agents/AGENTS.md).
