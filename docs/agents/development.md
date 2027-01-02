# Development guide

Setup, daily workflow, build pipeline, and release process for the lucky repository. Design details live in [architecture.md](architecture.md); commands match root `package.json`.

## Setup

- Node `^24.22.3 || >=26.13.1`, pnpm (hoisted `nodeLinker: hoisted`), Git.
- `pnpm install` from the repository root.
- Windows-first: the repository assumes Windows for scripts and packaging; do not add platform branches unless the existing handling already has one.
- tsx resolves tsconfig `paths` from the current working directory: start the server through pnpm scripts (`pnpm serve`) or from `apps/cli/`, never raw node from root.

## Daily commands

| Goal | Command |
|---|---|
| Backend only (port 14521 + dsh web host) | `pnpm serve` |
| Web app + API at http://127.0.0.1:5173 | `pnpm web` |
| Watch web + plugin libs only | `pnpm dev:web` |
| Desktop (build libs/docs/web once, then watch + Electron) | `pnpm desktop` |
| Everything concurrently (server + web + libs + desktop) | `pnpm dev` |
| Rebuild every lib | `pnpm build:plugins` |
| Rebuild web dist only | `pnpm build:web` |
| Rebuild plugin docs site | `pnpm build:docs` |
| Full production build | `pnpm build` |
| Typecheck all packages | `pnpm typecheck` |
| Lint (oxlint + tsgolint) | `pnpm lint` / `pnpm lint:fix` |
| Tests | `pnpm test` |
| Gates | `pnpm check` (typecheck + lint + check:versions) |
| Version sync check | `pnpm check:versions` |
| Desktop packaging | `pnpm package:desktop:win:x64` (also `:dir`, `:unsigned`, mac/linux targets) |

## Source plane vs artifact plane

`apps/cli/lib/`, `plugins/*/lib/`, `packages/*/*/lib/` and `apps/web/dist/` are build outputs. Node-side consumers (the launcher, dsh rows, the desktop shell) resolve `@lucky/*` through package `exports`: `types` → `src/*.ts`, `default` → `lib/*.js`. Tests and static gates resolve workspace imports to `src/` via tsconfig `paths` (vitest `luckySourcePlugin`). After editing a Node-side package, rebuild its `lib/` before running anything that reads built output, otherwise a run may silently use a stale artifact.

`packages/client/*` are browser sources with `exports` pointing at `src/`; `pnpm build:plugins` skips them EXCEPT `@lucky/contracts` (declares `lib/` for the preload CJS pass and the desktop bundler). Rebuild contracts after edits.

## Build pipeline

`pnpm build` runs, in order:

1. `pnpm --filter lucky build` — CLI `tsc -p tsconfig.build.json` then `tsdown` (emits `apps/cli/lib/bin.js` with no `@*` specifiers, plus the desktop launcher entries).
2. `node scripts/build-plugins.mjs` — builds every `packages/*/*` and `plugins/*` `lib/` (skips browser-source client packages). Supports `--watch`.
3. `node scripts/build-docs.mjs` — VitePress build of `docs/` → `apps/web/public/plugin-docs/` (installs `docs/node_modules` on first run).
4. `pnpm --filter @lucky/web build` — vite build over `packages/client/*` → `apps/web/dist/` (reads each package's `lucky.client` manifest into a virtual composition).
5. `pnpm --filter lucky-live2d build` — desktop shell main/preload bundle → `apps/desktop/lib/`.

The backend serves `apps/web/dist`; the desktop serves the same tree over `lucky-app://`. A frontend edit is a rebuild (`pnpm build:web` or watch); the backend's `web-build-watch.ts` announces rebuilt frames and windows swap a rebuilt plugin entry or reload onto the new document.

## Version management and release

- All released manifests (root, `packages/*/*`, `apps/*`, `plugins/*`) share one version. Bump with `pnpm release:lucky <major|minor|patch|x.y.z>` (updates manifests + lockfile and commits `release(lucky): <version>`); a human tags `lucky-v<version>` after merge to `master`. Never hand-edit one manifest's version.
- The default dsh agent version is declared once in `pnpm-workspace.yaml` catalog `@deepseek-ai/dsh`; every `@deepseek-ai/dsh*` catalog entry, literal dependency/peer pin, and plugin dsh peer pin (equal to the CLI's dsh line) mirrors it. Bump with `pnpm release:dsh-agent <x.y.z>` (rewrites the catalog line with those pins, refreshes the lockfile, commits; needs registry access).
- `pnpm check:versions` and `pnpm release:verify` fail on drift.
- Desktop releases follow the same lucky version; test/nightly builds use `--build-version` with an Asia/Shanghai creation date and per-day sequence; production uploads record `lucky-v<version>`. `LUCKY_DESKTOP_UPDATE_SOURCE=github` packages a GitHub Releases update source (channel/tag rules in `apps/desktop/README.md`).

## Packaging

`pnpm package:desktop:win:x64` = `pnpm build` → `apps/desktop/scripts/package-target.ts win-x64` → electron-builder. `apps/desktop/scripts/desktop-build-paths.mjs` owns every path; build-owned files land under `apps/desktop/.build/targets/<target>/` (gitignored): `runtime/` (bundled Node, verified against Node's SHASUMS256.txt), `backend/` (staged backend runtime), `app/` (Electron dependency closure), `artifacts/` (electron-builder output). `scripts/prepare-package.ts` is the only assembler: it `pnpm deploy`s each package's production closure, gives the CLI one home at `backend/node_modules/lucky/{package.json,lib}`, copies `plugins/lucky-bundle/cordis.patch.yml` to `backend/plugins/`, applies the profile (`full` default; `LUCKY_PACKAGE_PROFILE=slim` drops unmounted optional dsh bundles and LibreOffice), prunes per `scripts/runtime-file-policy.ts`, and fails loud if a boot path or external main dependency is missing. Every packaging script is launched through `package-target.ts` (keeps signing credentials out of build steps, supplies mirror + system-CA environment).

## Branch and commit workflow

- Never commit directly to `master`: branch from up-to-date `origin/master` with one of `feat/`, `fix/`, `docs/`, `chore/`, `refactor/`, `test/`, `release/`; one worktree per branch.
- Rebase with `rerere.enabled=true`; rewrite pushes only with `--force-with-lease`; delete merged branches and `git fetch --prune`.
- Conventional commits `type(scope): summary`. Before committing run `git diff --cached --check` (trailing newline, whitespace).
- Run the checks matching the diff and report only commands actually run: targeted vitest specs, `pnpm typecheck`, `pnpm lint`, `pnpm check:versions`; rebuild libs (`pnpm build:plugins` / `pnpm build:web` / `pnpm --filter lucky build`) when built output is read.
