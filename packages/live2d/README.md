---
description: "The Live2D family map: the stage tool contract shared by the host and the web app, plus the default model seed — while the stage itself belongs to the client tree."
kind: "package-group"
---

# live2d/ — Live2D model family

English | [中文](README.zh.md)

## Summary

The Live2D family covers the half of the pet that both the host and the web app need. One package declares the stage tools — their names, descriptions and argument schemas, with bodies that drive the stage when the web app attached one and return a stub line when it did not — so the host can publish them into the tool catalog and the web app can execute the calls it receives on the chat stream, without either side reaching into the other's tree. The same package carries the seed that unpacks the bundled Cubism model into `~/.lucky/live2d/lucky` on first boot, and the resolver over the on-disk model tree the backend serves. The stage, its controller implementation, the motions, the click reactions and per-model appearance stay in the client tree (`@lucky/live2d-stage`). There is no runtime and no service here.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`live2d/`](live2d/README.md) | The Live2D tool contract (`LIVE2D_TOOLS`, the per-tool consts, the `attachStage` handle, the `StageController` / `RuntimeModel` type surface) and the `live2d` boot phase that seeds the bundled model | — (plain module: `LIVE2D_TOOLS`, `attachStage()`, `initDefaultLive2DModel()`; the tools reach `ctx.tools` through the `@lucky/dsh-tools` plugin) |

No package in this family registers a Cordis service: it is a workspace module imported by name (`@lucky/live2d/tools.js`, `/stage-types.js`, `/models.js`) by the web app, the tool plugin and the boot alike.

-----

<a id="related-documentation"></a>
## Related documentation

- [Live2D package reference](live2d/README.md) — the tool contract, the stage type surface and the seed in full.
- [`plugins/lucky-tools/src/live2d.ts`](../../plugins/lucky-tools/src/live2d.ts) — the plugin that registers `LIVE2D_TOOLS` into `ctx.tools`.
- [`packages/client/live2d-stage/src/stage.ts`](../client/live2d-stage/src/stage.ts) — the client-side stage implementation and the `attachStage` call site.
- [`api/server/src/rpc/media.ts`](../api/server/src/rpc/media.ts) — the `live2d.*` RPC methods (`listModels`, `model`, `getPrompt`, `setPrompt`, `dispatch`) the console modal binds to, and [`api/routes/capability/live2d.ts`](../api/server/src/routes/capability/live2d.ts) — `/media/live2d/files/*` model bytes.
- [`boot/bootstrap/setup.ts`](../boot/bootstrap/src/setup.ts) — where the seed phase is registered and how a failed phase is contained.
- [`settings/`](../settings/settings/src/schemas.ts) — the `live2d-config` schema the desktop drives.
- [`packages/client/live2d-stage/`](../client/live2d-stage/README.md) — the client package that owns the stage, the runtime and the playback.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The family holds one package by design: everything the pet needs at runtime is client-side, and what the backend genuinely owns is the shared contract plus getting a model onto disk for a first run. The contract must keep compiling in a tree with no DOM and no PIXI — that constraint is what the module-local stage handle exists for. The seed ships in the package's `files` (`seed/**`) and unpacks on first boot; anything new here should stay optional and soft-failing.

</details>
