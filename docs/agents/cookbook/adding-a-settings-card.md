# Cookbook: adding a settings card/page

1. Create or extend a `packages/client/ui-settings-<area>` plugin package; expose its console page through the `lucky.client` manifest face (`windows: ['console']`) and register the page in `ctx.effect` with the console registry (`@lucky/ui-settings`, `@lucky/ui-window`).
2. Add en + zh-CN locale entries in the package's `locales.ts` and use `useT(NS)`; no hardcoded copy.
3. Read/write data through the owning API client (`@lucky/client-runtime/apis/*`) → RPC; for preferences that only the browser needs, use `client-settings` (browser storage). Host preferences go through `settings`/`tray` bridge only for host-owned values (`ShellSettings`).
4. Build UI from lucky kit + dsh primitives: `Card`, `DataRow`, `Section`/`Field`, `Button`, `Toggle`, `Dropdown`, `Modal`, `Tag` (dsh), `EmptyState`, `AsyncContent`, `Skeleton`; styling via `--lucky-*` tokens + CSS Modules; animations respect `prefers-reduced-motion`.
5. Every state change has a visible transition; every async action disables/announces; every icon-only button has `aria-label` + `title`.
6. Add a `// @vitest-environment jsdom` spec rendering the card and asserting roles/labels/state; update README pair + hashes; run `pnpm build:web` and the VitePress build if the plugin docs mention it.
