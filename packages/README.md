---
description: "The Lucky package workspace map: how the npm packages under packages/ are grouped by capability family and the layout rules that bind them."
kind: "package-group"
---

# Packages

English | [中文](README.zh.md)

## Summary

Lucky's backend, its dsh plugins and its desktop client are assembled from npm packages under `packages/`, grouped by capability family. Every package is scoped `@lucky/*` and lives in exactly one domain directory as `packages/<domain>/<dir>/`; there are no flat packages. Use this page as the top-level map: find the owning domain, then open its README for the package list. A package's `README.md` and `README.zh.md` beside its source are its authoritative reference; the dsh tree (`deepseek-harness`) is the implementation standard for the package and module shapes used here.

## Table of Contents

- [Package groups](#package-groups)
- [Layout rules](#layout-rules)
- [Package README contracts](#package-readme-contracts)
- [Dev Note](#dev-note)

-----

<a id="package-groups"></a>
## Package groups

Every package lives in exactly one group; a new package joins an existing group, and a new group updates its own README and this table.

| Group | Role |
|---|---|
| [`agent/`](agent/README.md) | Engine-neutral agent contract and the runtime adapter selector |
| [`api/`](api/README.md) | Provider-layer method RPC server and the shared usage wire types |
| [`boot/`](boot/README.md) | Bootstrap phases, core init and the CLI boot surface |
| [`client/`](client/README.md) | Shared browser contracts, runtime, UI kit and the window/page client plugins |
| [`core/`](core/README.md) | Agent-facing surface and the shared tool contract |
| [`dsh/`](dsh/README.md) | Embedded deepseek-harness runtime: host boot, turns, session reads and dsh seams |
| [`gateway/`](gateway/README.md) | Engine-neutral messaging gateway: platform adapters, dispatch, delivery and parks |
| [`live2d/`](live2d/README.md) | Live2D tool contract, persona model matching and the on-disk model resolver |
| [`mcp/`](mcp/README.md) | Console side of the agent's MCP seam |
| [`memory/`](memory/README.md) | Knowledge base, memory notes and the model-callable memory tool |
| [`permissions/`](permissions/README.md) | Permission rules, layered policy and approval integration |
| [`persona/`](persona/README.md) | Persona cards and the prompt sections assembled from them |
| [`plugin/`](plugin/README.md) | lucky-agent plugin contracts, manager, host and built-in plugin packages |
| [`providers/`](providers/README.md) | Provider store, presets, catalog, probing and usage layer |
| [`registry/`](registry/README.md) | Registry source/adapter seam for provider data |
| [`session/`](session/README.md) | Engine-neutral session shapes, token counting and active-session helpers |
| [`settings/`](settings/README.md) | Config schema, defaults, hot reload and persistence |
| [`skill/`](skill/README.md) | Skills hub/store, frontmatter rules and default seeds |
| [`stt/`](stt/README.md) | The `stt` Cordis service and the default sherpa-onnx provider plugin |
| [`tts/`](tts/README.md) | The `tts` Cordis service and the default Edge/HTTP provider plugin |
| [`usage/`](usage/README.md) | Usage ledger and store over the shared usage database |
| [`util/`](util/README.md) | Shared primitives, the event bus, home paths and the app art package |

-----

<a id="layout-rules"></a>
## Layout rules

- Every package is `packages/<domain>/<dir>/`; the workspace glob is `packages/*/*`, matching dsh's package tier.
- Package names are `@lucky/<name>`: the directory's own name (`packages/tts/tts` → `@lucky/tts`) or a domain-prefixed name when the leaf alone would be ambiguous (`packages/agent/contract` → `@lucky/agent-contract`, `packages/api/server` → `@lucky/api-server`). A single-seam capability repeats the word as dsh does (`tts/tts`, `stt/stt`, `session/session`).
- A seam and its implementations live together in one domain: `tts/tts` holds the service and `tts/tts-default` the built-in provider plugin; `stt/stt` and `stt/stt-default` follow the same shape.
- The dsh rows lucky contributes to the dsh tree live under `plugins/lucky-*` (`@lucky/dsh-*`); the browser/agent-facing plugin runtime lives under `packages/plugin/`.
- No package reaches another by relative path: imports go through the package `exports` map (`@lucky/<name>` and subpaths), with the contract owned by a package rather than an alias into another tree's source.

-----

<a id="package-readme-contracts"></a>
## Package README contracts

Each package carries `README.md` + `README.zh.md` beside its source with a frontmatter `description` and `kind` (`package-reference` for packages, `package-group` for domain maps), a summary, usage/implementation details, and limits where the surface has them. Their `README.i18n.yaml` records the reviewed blob pair for both languages; update both sides together with the record.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Add a new capability by giving it a domain (or joining an existing one) and a package directory under that domain; update the domain README and this table. Keep service seams free of concrete provider implementations: provider plugins live as sibling packages in the same domain and register on the Cordis service inside `ctx.effect`. Build tooling discovers every `packages/*/*` directory from its manifests — no hand-maintained package list exists in `scripts/build-plugins.mjs` or release tooling.

</details>
