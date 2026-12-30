---
description: "The agent domain map: the engine-neutral agent contract and the runtime selector that boots whichever adapter config.json chooses."
kind: "package-group"
---

# agent/ — agent boundary family

English | [中文](README.zh.md)

## Summary

The agent family is the boundary between lucky and whichever agent engine it runs on. `contract/` declares the engine-neutral service tree, provider lifecycle and host Remote namespace contract; `runtime/` selects the adapter from `config.json`'s `agent.runtime`, boots it with lucky's boot hook and exposes the shared accessors. dsh is the default implementation and lives in [`dsh/`](../dsh/README.md) (`@lucky/dsh-core`); another engine is an adapter package implementing the same contract, installed without changing lucky's source. Neither package registers a ctx service of its own: the runtime hands out the adapter's tree through `getAgentContext()`.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`contract/`](contract/README.md) | Engine-neutral service tree, provider protocol, optional console seams and the host Remote contract | — |
| [`runtime/`](runtime/README.md) | Selects and starts the configured adapter, keeps it on a shared global, exposes `getAgentContext` / `getAgentTurns` / runtime info | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [@lucky/agent-contract](contract/README.md) — the contract every adapter implements.
- [@lucky/agent-runtime](runtime/README.md) — adapter selection and boot.
- [dsh family](../dsh/README.md) — the default implementation behind the contract.
- [boot family](../boot/README.md) — the `agent` boot phase that starts the runtime.
- [api family](../api/README.md) — the provider server whose handlers delegate through the contract.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Engine-specific code belongs behind an adapter package, never in this domain or in lucky's backend. The contract stays structural (no engine imports); adding a console surface an engine supports means adding an optional seam to the contract and an adapter implementation, not a lucky-side direct import. The default dsh adapter is selected by the `dsh` id in `@lucky/agent-runtime`.

</details>
