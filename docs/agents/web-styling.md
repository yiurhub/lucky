# Web styling guide

Lucky's web surfaces follow dsh's styling approach: semantic design tokens on `body`, CSS Modules for component-local layout, and dsh's published primitive components for shared controls. This document is the reference before writing or restyling client UI.

## Tokens

- **Use `--lucky-*` aliases in client CSS.** `@lucky/ui-theme/src/dsh-tokens.ts` maps each `--lucky-*` name to its `--dsw-*` dsh source; the build emits `body { --lucky-X: var(--dsw-X) }`. Overriding a layer (community theme plugin, agent adapter) stacks through `ctx.theme.overrideTokens(source, { '--lucky-…': { light, dark } })`.
- **Tokens live on `body`, not `:root`.** dsh writes its `--dsw-*` values on `body` (theme-mode scoped); anything reading tokens must query `body` (or use CSS), never `documentElement`.
- **Lucky-only globals** (`--bubble-*`, `--lucky-surface-blur`, spacing/radius/motion scales, `--lucky-bubble-fill`, `--lucky-bubble-shadow`) live in `@lucky/ui-theme/src/system.css`.
- Never hardcode a color, size scale value, or duration that has a token. Status colors read the state tokens (`--lucky-alias-state-success-primary`, `-warn-primary`, `-error-primary`, `-business-primary`); text reads `--lucky-alias-label-{primary,secondary,tertiary}`; borders `--lucky-alias-border-l{1,2,3,4}`; surfaces `--lucky-alias-bg-*`.
- Tokens dsh has no equivalent for use the `--lucky-static-*` scale (theme-invariant palette) or a lucky-specific token; do not add a `--lucky-alias-*` alias without a matching dsh source.

## System components first

- Read-only labels (tags, status chips, badges): `Tag` from `@deepseek-ai/dsh-client-ui-primitives/client` with its tones (`outline`, `solid`, `neutral`, `quiet`, `success`, `info`, `warning`, `danger`). `Tag` takes `tone` and `className` only — put tooltips/roles on a wrapper span, and give a Tag that holds an icon or dot a per-site module class with `gap: 4px` (dsh's own `.warningTag` does the same).
- Selectable capsule buttons (filters, view switchers): dsh `Pill` with `active` and `onClick`. Status dots: dsh `StateDot` (`done` / `warning` / `error` / `idle` / `ongoing`).
- Never hand-roll tag, badge, chip or pill CSS: a read-only label is a `Tag`, whatever its class is named.
- Think rows: `DisclosureRow` + icons from dsh primitives (`ThinkRow` in `@lucky/chat/src/bubble.tsx` mirrors dsh's ReasoningRow and must stay in sync with dsh).
- Icons: `Icon` from `@lucky/ui-primitives` (lucky's sprite) or dsh's published glyph components; no emoji-as-icon, no ad-hoc SVG strings in components.
- Lucky's kit (`@lucky/ui-primitives`: `Button`, `TextInput`, `TextArea`, `Toggle`, `Slider`, `Dropdown`, `Modal`, `Tabs`, `NavTabs`, `SearchInput`, `Skeleton`, `EmptyState`, `AsyncContent`, `DataRow`, `Card`, `RefreshButton`, `LoadingIndicator`, `ChipInput`) and composed widgets (`@lucky/ui-components`) exist where dsh has no published equivalent or where lucky needs its frame; prefer them over new local controls.

## CSS Modules

- Component styles live in `*.module.css` beside the component. Console panels share `packages/client/ui-settings-tools/src/tools-panel.module.css` and `@lucky/ui-window/src/style-console-panels.css`.
- **Global-owned class names must be `:global(...)` in a module.** A plain `className="ui-loading-dots"` in TSX is NOT matched by a module rule `.ui-loading-dots { … }` — the class is hashed and the TSX string stays literal, so the styles silently vanish. Either `:global(.ui-loading-dots)` in the module or use the `makeScoped(css)` `m('…')` helper that maps module tokens to hashed names.
- Modules generated with `makeScoped(css)`: write `className={m('foo bar')}` for module-defined classes; global classes (`hit-card-*` layout classes in `style-console-panels.css`) go in as literals. A module-scoped modifier must be mapped through `m(...)`; dynamic state tokens appended as plain strings (`is-updating`, `is-on`) are hashed and never match a plain CSS rule — use a `data-*` attribute or a mapped class instead.
- `.a13` tooling keeps original class text and `makeScoped` maps tokens at runtime — do not rename tokens casually.
- One-off `style={{ '--row-delay': … }}` is acceptable for per-instance stagger delays; do not inline colors/spacing.

## Layout and surfaces

- Window surfaces: pet window is a transparent click-through canvas (html/body pointer-events none; interactive children re-enable); secondary windows opt back in via `html[data-window='<name>']` rules. Shell windows (agents, flyout, ask, approval, bubbles) use the shell frame or `chrome: 'none'`.
- Console pages use the console panel layout: `.hit-card` grid rows, `.hit-card-tags` tag rows, `.hit-card-actions` right rail, `.hit-card-desc` meta line. Match the spacing/typography scale of neighboring panels instead of introducing a new one.
- Bubbles (pet overlay): glass material (`--lucky-bubble-fill`, `--lucky-bubble-shadow`), radius 18px, max-width 280px, `max-height: var(--bubble-max-h, 60vh)` with inner `.text` scroll container. Markdown renders through dsh `MarkdownText`, which brings its own typography and code blocks; the bubble only caps width and scrolls.
- The TTS sweep span (`.ttsLiveText`) paints with `background-clip: text` and a transparent text fill, which every descendant inherits; it wraps text nodes only (`wrapSounding`), never an element with its own background.

## Motion

- Animate `transform` and `opacity` only (compositor-friendly); never animate blur filters or layout properties on overlay windows.
- Tokens: `--t-instant` (0.08s), `--t-fast` (0.18s), `--t-base` (0.28s), `--ease-out`, `--ease-spring`; bubble bloom uses `--bubble-bloom-duration` / `--bubble-bloom-delay`. State-change features need a real transition (e.g. hover/active press pop, update glyph dip + loop), not an instant flip.
- Every animation has a `@media (prefers-reduced-motion: reduce)` branch: disable movement, keep the resting state visible (trail dots carry their resting opacity/scale in the animation, so restate them when cancelling).
- CSS first; anime.js only where a JS-driven exit/entrance needs completion callbacks (bubble exit fade → `onFadeDone`); no new animation library.
- Keep animations local to the component's module; no global keyframes.

## Copy

All user-visible text goes through the locale dictionaries (`useT(NS)` / `t(key)`), in both English and zh-CN entries; no hardcoded product copy in JSX. English copy uses sentence case. Titles/labels follow dsh's naming (short, verb-first actions).

## Theme

- Mode (light/dark/system) is applied by `applyDshTheme()` / the `@lucky/ui-theme` plugin before first paint; token values swap via dsh's `body` attributes — never branch component CSS on a theme class or hardcode light colors.
- Community theme plugins reach windows through `connectDshThemeBridge()` (agents window → other windows).
- `@lucky/ui-theme` installs the hidden SVG symbol sprite (`installIconSprite`) that dsh icon components reference (`<use href="#dsw-icon-…">`); without it dsh primitives render empty icons.
