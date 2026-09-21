---
description: "The API family map: the HTTP surface lucky serves and the wire shapes that cross it."
kind: "package-group"
---

# api/ — HTTP surface family

English | [中文](README.zh.md)

## Summary

The API family is the boundary between the backend and every client of it — the web application's windows, the desktop shell's main process, an OpenAI-compatible client, and a messaging platform's webhook. Use `server/` for the listener itself: the middleware chain, the six resource routers, the OpenAI-compatible face and the WebSocket event bridge. Use `types/` for the usage wire shapes that both the answers and the console's parse targets are declared from. Handlers belong in `server/`'s route dirs and the logic they call belongs in the capability packages — a family leaf here should stay a contract or a mount, never a service.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`server/`](server/README.md) | The Hono app: middleware, the route dirs (`core`, `chat`, `session`, `capability`, `org`, `openai`), the OpenAPI document and the `/api/v1/chat/events` bridge | — (delegates to the ctx services of the embedded host) |
| [`types/`](types/README.md) | The usage wire shapes, declared once for the server's answers and the console's reads; types only, no runtime | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [@lucky/api-server](server/README.md) — every route dir, its mount paths and the middleware order.
- [@lucky/api-types](types/README.md) — the usage contract.
- [@lucky/bootstrap](../boot/bootstrap/README.md) — the init the listener falls back to and the read cache its routes use.
- [@lucky/dsh-core](../dsh/core/README.md) — the host behind the dsh, chat and session routes.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The split between the two leaves is the one to keep sharp: a shape that crosses the wire is a type (`types/`), everything that touches the listener is server code (`server/`). A route that starts growing its own state is the signal that the logic belongs in the capability package it delegates to.

</details>
