# General guidelines

## Architecture

- **Lucky is the provider layer; the engine is behind a contract.** Clients speak the method-RPC surface (`POST /api/:namespace/:method`) and the `/ws` event socket only. Handlers delegate to `@lucky/agent-contract` services or lucky packages, never to an engine directly. Engine selection happens once, in `@lucky/agent-runtime` via `config.agent.runtime`.
- **dsh-first, no invention.** Anything touching dsh goes through its official seams (ctx.tools/skills/pluginManager/settings, approval/user-questions waterfalls, `--patch` overlay). Read the installed `node_modules/@deepseek-ai/*` source before using an API. If a seam is missing, report it; do not build a parallel lucky-side mechanism. Never modify dsh upstream.
- **When dsh gains a lucky capability, retire lucky's parallel implementation.** UI surfaces are judged case by case; mechanisms (stores, loops, brokers) are deleted.
- **Direct services on ctx.** Lucky product services are Cordis services (`ctx.tray`, `ctx.personas`, `ctx.adapters`, `ctx.config`), typed by `HostContext extends Context` in `@lucky/agent-sdk`. No `ctx.lucky.*` wrapper and no `declare module '@deepseek-ai/cordis'` in lucky.
- **One init source.** Both `apps/cli/src/bin.ts` and `serve()` call `initCoreServices()`; never add entry-point-specific init — extend `packages/boot/bootstrap`.
- **No degradation paths.** Migrate once, delete the old path; no legacy overlay, fallback, or dual-read. Misconfiguration and failures fail loud.
- **Single home per fact.** Contracts shared by two trees live in a package both declare and import by name; nothing reaches across trees by relative path (`scripts/no-parent-imports.spec.ts` enforces it).

## Naming and style

- Plain names: `updates`, `downloadUpdate`, `installUpdate`, `updateSchedule`, `bundledDshVersion`, `HostContext`, `ConfigService`, `ctx.config`. No product-prefixed names (`luckyReady`, `luckyConfig`), no god objects, no arbitrary abbreviations. Use dsh's identifier when dsh has the same concept.
- Files: kebab-case; React components PascalCase; hooks `useX`; CSS modules alongside components.
- `.ts`/`.tsx` sources with `.js` specifiers (NodeNext). ESM everywhere (`"type": "module"`). Imports of `@lucky/*` resolve through package `exports`; tests resolve to `src/`.
- No `as unknown`/`any` escapes; validate at real boundaries (config, durable files, wire/JSON, model/tool input), trust TypeScript inside.

## Comments and docs

- JSDoc above the signature, 2–3 lines describing mechanism and contract facts (behavior, failure, timing, ownership). No value literals (Live2D part ids, model names), no "see file X" cross-references, no module archaeology, no reasoning transcripts.
- Update the owning README pair (`README.md` + `README.zh.md`, refresh `README.i18n.yaml` hashes) and `docs/agents/*.md` when a surface or design fact changes.
- Every package/app/domain carries a README pair; built-in plugins follow the same rule. See [docs/agents/AGENTS.md](../AGENTS.md).

## Minimal code

- Shortest working diff; stdlib and native platform features before new code; deletion before addition.
- No unrequested abstractions: no interface with one implementation, no factory for one product, no config for a value that never changes. Implementation-internal constants stay in code; only runtime-variable values come from config/env.
- Reuse before adding: search for existing helpers/services first (`@lucky/ui-primitives`, `@lucky/client-runtime`, `@lucky/util-*`).
- Comments mark deliberate simplifications only when the ceiling matters (`// ponytail: …`), naming the ceiling and upgrade path.

## Tests and verification

- Behavior tests, not implementation mirrors. Every fix ships the smallest regression test that fails without it.
- Match checks to the surface ([testing.md](../testing.md)); rebuild libs when built output is read.
- Report only commands actually run and their outcomes; state unverified surfaces explicitly.
