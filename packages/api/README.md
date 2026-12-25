---
description: "The API family map: the provider-layer method RPC surface lucky serves and the wire shapes that cross it."
kind: "package-group"
---

# api/ — API surface family

English | [中文](README.zh.md)

## Summary

The API family is the boundary between the backend and every client of it — the web application's windows, the desktop shell's main process, and a messaging platform's webhook. Use `server/` for the listener itself: a plain `node:http` server whose provider-layer method RPC (`POST /api/:namespace/:method`, dsh's Typert wire envelope) carries business JSON, plus the remaining static/media/webhook/health transport routes and the `/api/events` WebSocket bridge. Use `types/` for the usage wire shapes that both the answers and the console's parse targets are declared from. Handlers belong in `server/`'s `rpc/` and `routes/` modules, and the logic they call belongs in the capability packages — a family leaf here should stay a contract or a transport, never a service. There is no OpenAPI document.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`server/`](server/README.md) | The plain `node:http` provider server: request pipeline, the provider-layer RPC surface (`src/rpc/` for every namespace), the remaining transport routes (static/media bytes, webhooks, health), and the `/api/events` bridge | — (handlers delegate to `@lucky/agent-contract` services and lucky packages) |
| [`types/`](types/README.md) | The usage wire shapes, declared once for the server's answers and the console's reads; types only, no runtime | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [@lucky/api-server](server/README.md) — the request pipeline, the RPC namespace/method table and the remaining transport routes.
- [@lucky/agent-contract](../agent/contract/README.md) — the service tree the RPC handlers delegate to and the Remote namespace declaration.
- [@lucky/api-types](types/README.md) — the usage contract.
- [@lucky/bootstrap](../boot/bootstrap/README.md) — the init the listener falls back to and the read cache its handlers use.
- [@lucky/dsh-core](../dsh/core/README.md) — the default implementation behind the contract.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The split between the two leaves is the one to keep sharp: a shape that crosses the wire is a type (`types/`), everything that touches the listener is server code (`server/`). A handler that starts growing its own state is the signal that the logic belongs in the capability package it delegates to. Anything JSON goes on the RPC surface; an HTTP route is only for bytes, streams, webhooks or health.

</details>
