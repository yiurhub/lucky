# Testing guide

Lucky uses one vitest configuration (`vitest.config.ts`) with `pool: 'forks'`, a shared DOM setup (`scripts/test-dom-environment.ts`), 30s timeouts, and the `luckySourcePlugin` that maps `@lucky/*` to package `src/` (never `lib/`). Engine/client shims are aliased in `vitest.config.ts` to dsh's published source entries.

## Where tests live

```
packages/*/*/tests/**/*.spec.{ts,tsx}
plugins/*/tests/**/*.spec.{ts,tsx}
apps/*/tests/**/*.spec.{ts,tsx}
scripts/**/*.spec.ts
```

- Pure logic and Node-side services: default `node` environment.
- React/DOM code and anything importing CSS modules: add `// @vitest-environment jsdom` as the first line of the spec (vitest permission: CSS modules import cleanly under jsdom + the shared setup).
- Benchmarks live under `scripts/bench/*.bench.ts` and run with `pnpm bench`.
- `scripts/no-parent-imports.spec.ts` enforces that packages do not reach across trees by relative path.

## Running

```sh
pnpm test                                   # full suite
npx vitest run packages/client/chat/tests   # one directory
npx vitest run path/to/file.spec.tsx        # one file
npx vitest run -t "substring"               # one test
```

Use targeted runs while iterating; run the full suite for cross-cutting changes (stores, projection, contract services, routing, settings).

## What to test

- **Behavior, not implementation**: assert what callers/UI observe (`deriveBubbleStack` output, reducer states, rendered text/attributes, handler responses), not private structure. Tests describe current behavior; when behavior changes intentionally, update the test with it.
- **Regressions get a test**: every T0/T1 fix adds the smallest test that fails if the logic breaks (for example: the bubble overlay keeping a placeholder that a Think row temporarily supersedes; the display cap keeping a sounding prose bubble; `commitThinking` keeping the placeholder id).
- **Pure projections**: test `deriveBubbleStack`, `overlayReducer`, `chatReducer` directly with hand-built states; that is faster and more precise than rendering windows.
- **RPC handlers / contract services**: test through the handler or service with fake contexts; assert error frames for rejected inputs.
- **Desktop main logic**: unit-test modules with fake Electron bridges (`apps/desktop/tests/`); update state machines (schedule, coordinator) with fake providers and timers.
- **UI components** (`*.client.spec.tsx`): render with `@testing-library/react`, drive real user events, assert roles/labels/text. Locale-owned copy: assert the localized string. For CSS-module styled elements, assert semantic attributes (`data-tone`, `role`, `aria-*`) rather than hashed class names, unless the class itself is the contract (e.g. a global class).
- No network or real API keys in unit tests; mock registry/HTTP boundaries (helper pattern: state the mock in the test, keep it registry-agnostic).

## Verification matrix

| Change touches | Minimum checks |
|---|---|
| Any TypeScript | `pnpm typecheck` |
| Any file | `pnpm lint` |
| Package manifests, versions, dsh pins | `pnpm check:versions` |
| Node-side package `src/` | targeted vitest + `pnpm build:plugins` (or the owning build) |
| Browser package `src/` | targeted vitest + `pnpm build:web` |
| `@lucky/contracts` | targeted vitest + `pnpm build:plugins` (contracts are built) |
| Cross-cutting state/stores/projection | `pnpm test` |
| Docs | `pnpm build:docs` when editing `docs/*.md` or `docs/site.json`; README pairs: refresh `README.i18n.yaml` hashes with `git hash-object` |
| Release/packaging scripts | `pnpm release:verify` / the matching packaging dry-run |

Report only the commands actually run, with their outcomes. A passing targeted run does not prove untouched subsystems; state what was not verified (for example packaged-app install/update or real TTS playback) explicitly.
