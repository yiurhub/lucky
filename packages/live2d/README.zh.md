---
description: "Live2D 域地图：宿主与 web 应用共享的舞台工具契约，加上磁盘模型解析器——而舞台本身属于客户端树。"
kind: "package-group"
---

# live2d/ —— Live2D 模型域

[English](README.md) | 中文

## 概述

Live2D 域覆盖宠物身上宿主与 web 应用都需要的那一半。一个包声明舞台工具——它们的名称、描述与参数 schema，其实体在 web 应用挂上舞台时驱动舞台、未挂上时返回一行存根——宿主因此能把它们发布进工具目录，web 应用也能执行从 chat 流收到的调用，两侧都不必伸手进对方的树。同一个包还携带一个由后端所服务的、用户自行安装的 `~/.lucky/live2d/` 模型树解析器，以及两侧宿主共享的角色 → 已安装模型匹配规则。舞台、其控制器实现、动作、点击反应与逐模型显示配置都留在客户端树（`@lucky/live2d-stage`）。这里没有运行时，也不注册服务，家族里不携带任何模型。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 作用 | ctx key |
|---|---|---|
| [`live2d/`](live2d/README.md) | Live2D 工具契约（`LIVE2D_TOOLS`、各工具常量、`attachStage` 句柄、`StageController` / `RuntimeModel` 类型面）、模型解析器与角色 → 已安装模型匹配规则 | —（普通模块：`LIVE2D_TOOLS`、`attachStage()`、`personaHasLive2dModel()`；工具经由 `@lucky/dsh-tools` 插件进入 `ctx.tools`） |

本域没有包注册 Cordis 服务：它是按名导入的工作区模块（`@lucky/live2d/tools.js`、`/stage-types.js`、`/models.js`），由 web 应用、工具插件与 API 服务器共同导入。

-----

<a id="related-documentation"></a>
## 相关文档

- [Live2D 包参考](live2d/README.md)——工具契约、舞台类型面与模型解析器的完整说明。
- [`plugins/lucky-tools/src/live2d.ts`](../../plugins/lucky-tools/src/live2d.ts)——把 `LIVE2D_TOOLS` 注册进 `ctx.tools` 的插件。
- [`packages/client/live2d-stage/src/stage.ts`](../client/live2d-stage/src/stage.ts)——客户端舞台实现与 `attachStage` 的调用点。
- [`api/server/src/rpc/media.ts`](../api/server/src/rpc/media.ts)——控制台弹窗绑定的 `live2d.*` RPC 方法（`listModels`、`model`、`getPrompt`、`setPrompt`、`dispatch`），以及 [`api/routes/capability/live2d.ts`](../api/server/src/routes/capability/live2d.ts)——`/media/live2d/files/*` 模型字节。
- [`settings/`](../settings/settings/src/schemas.ts)——桌面端驱动的 `live2d-config` schema。
- [`packages/client/live2d-stage/`](../client/live2d-stage/README.md)——拥有舞台、运行时与播放的客户端包。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本域按设计只放一个包：宠物运行时所需的一切都在客户端侧，而后端真正拥有的只是共享契约，以及解析用户安装在磁盘上的模型树。契约必须能在没有 DOM、没有 PIXI 的树里持续编译——模块本地的舞台句柄正是为此存在。模型由用户安装在 `~/.lucky/live2d/` 下；这里不携带也不安装模型，目录树缺失是有效的空状态。

</details>
