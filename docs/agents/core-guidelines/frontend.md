# Frontend guidelines

Covers `apps/web`, `packages/client/*`, and the renderer side of `apps/desktop` (preload bridge).

## Structure

- `apps/web/src/` holds only what the app itself owns: `main.tsx` (kernel boot), `entries/` (MPA ask/approval), global `style.css`, ambient declarations. Everything shared lives in `packages/client/*`: `@lucky/contracts` (main/preload/windows shapes), `@lucky/client-runtime` (API clients, stores, event bus, TTS/voice, plugin kernel), `@lucky/ui-theme`, `@lucky/ui-primitives`, `@lucky/ui-components`, `@lucky/chat`, `@lucky/live2d-stage`, `@lucky/ui-settings`, `@lucky/ui-window`, and the `ui-settings-*` / `ui-window-*` plugins.
- Each window is a built-in plugin (`packages/client/ui-window-*`); each console page a `ui-settings-*` plugin. Register contributions in `ctx.effect`; never hand-maintain a window/page roster in `apps/web`.
- Browser packages are sources (`exports` → `src/`), not builds. `@lucky/contracts` is the exception (built `lib/`): rebuild it after edits.
- Two host paths, one codebase: `window.lucky` exists only in the desktop shell (`@lucky/client-runtime/host.js` resolves `shell`); everything backend-owned goes through `@lucky/client-runtime/apis/*` (the Remote client over method RPC + `/ws`). Decide UI affordances from `shell`, never branch a second data path.

## State

- Stores are plain external stores (`useSyncExternalStore`-style `dispatch`/subscribe) in `client-runtime/src/stores/`. Actions are explicit reducer cases; never mutate state.
- **Overlay windows own no chat state.** The pet window owns the chat store, TTS queue, and speech meta; projections (`deriveBubbleStack`) produce a plain stack that is posted over BroadcastChannel. Keep projections pure and unit-tested.
- Bubble lifecycle rules: a bubble absent from a push is hidden, not destroyed; only an actual `drop` after exit marks an id `dead`; a sounding prose bubble keeps its stage and the primary slot — caps apply to Think/tool rows only; later prose queues behind it.
- Client preferences (voice input, chat input idle delay, TTS playback knobs) live in the browser's storage (`stores/client-settings.ts`), split from host settings (`ShellSettings`: sessionId, baseUrl?, alwaysOnTop, petHidden?). Do not shadow client prefs in host files.
- Never introduce a second source for a backend fact; read it through the API client/service that owns it.

## UI

- Styling follows [web-styling.md](../web-styling.md): `--lucky-*` tokens, CSS Modules, lucky's own kit first (`@lucky/ui-primitives`: `Badge` for every read-only label, `Tabs` capsule for single-choice rows; dsh's `DisclosureRow` / `MarkdownText` only where the kit has no equivalent), motion on transform/opacity with `prefers-reduced-motion` branches.
- All copy is locale-owned (`useT(NS)` / dictionaries with en + zh-CN entries). No hardcoded product strings, no legacy/placeholder labels.
- Icons: lucky `Icon` names or dsh glyph components; no emoji icons, no inline SVG strings.
- Every interactive element has hover/active feedback, visible focus, and an accessible name (`aria-label` for icon-only buttons). Icon-only buttons carry a `title`.
- Keep glass/blur off the pet window's hot paths; heavy vendors (pixi, CodeMirror, charts, shiki) stay in their per-window chunks.

## Performance

- Stream updates coalesce: pet `BubbleSync` pushes at most once per animation frame and skips unchanged payloads; markdown rendering uses `useDeferredValue` for non-TTS streaming (speech text renders eagerly) and memoizes the rendered HTML; bubble components are memoized with field-level equality (`sameBubbleMessage`).
- Avoid O(N²) work per token: do not re-parse markdown or rebuild arrays beyond what changed. Measure before optimizing further.

## Verification

- Component specs use `// @vitest-environment jsdom` + `@testing-library/react`; assert roles/labels/text and semantic attributes (`data-tone`, `aria-*`), not hashed class names. After a browser-source change, rebuild (`pnpm build:web`) so the running backend/desktop serves the new dist.
