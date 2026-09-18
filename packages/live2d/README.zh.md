---
description: "Live2D 域地图：宿主与渲染器共享的舞台工具契约，加上仅供开发使用的模型播种——而舞台本身属于桌面客户端。"
kind: "package-group"
---

# live2d/ —— Live2D 模型域

[English](README.md) | 中文

## 概述

Live2D 域覆盖宠物身上宿主与渲染器都需要的那一半。一个包声明舞台工具——它们的名称、描述与参数 schema，其实体在渲染器挂上舞台时驱动舞台、未挂上时返回一行存根——宿主因此能把它们发布进工具目录，渲染器也能执行从 chat 流收到的调用，两侧都不必伸手进对方的树。同一个包还携带仅供开发使用的播种器，在首次启动时把内置的 Cubism 模型解包到 `~/.lucky/live2d/lucky`。舞台、其控制器实现、动作、点击反应与逐模型显示配置都留在 Electron 客户端；模型树由一个 API 路由列出。这里没有运行时，也不注册服务。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 作用 | ctx key |
|---|---|---|
| [`live2d/`](live2d/README.md) | Live2D 工具契约（`LIVE2D_TOOLS`、各工具常量、`attachStage` 句柄、`StageController` / `RuntimeModel` 类型面），以及播种内置模型的 `live2d` 启动阶段 | —（普通模块：`LIVE2D_TOOLS`、`attachStage()`、`initDefaultLive2DModel()`；工具经由 `@lucky/dsh-tools` 插件进入 `ctx.tools`） |

本域没有包注册 Cordis 服务：它是按名导入的工作区模块（`@lucky/live2d/tools.js`、`/stage-types.js`、`/live2d.js`），由桌面渲染器、工具插件与启动过程共同导入。

-----

<a id="related-documentation"></a>
## 相关文档

- [Live2D 包参考](live2d/README.md)——工具契约、舞台类型面与播种的完整说明。
- [`plugins/lucky-tools/src/live2d.ts`](../../plugins/lucky-tools/src/live2d.ts)——把 `LIVE2D_TOOLS` 注册进 `ctx.tools` 的插件。
- [`apps/desktop/renderer/live2d/stage.ts`](../../apps/desktop/renderer/live2d/stage.ts)——客户端舞台实现与 `attachStage` 的调用点。
- [`api/routes/capability/live2d.ts`](../api/server/src/routes/capability/live2d.ts)——`GET /api/v1/live2d/models` 与桌面弹窗绑定的 persona 提示词端点。
- [`boot/bootstrap/setup.ts`](../boot/bootstrap/src/setup.ts)——播种阶段的注册之处，以及失败阶段如何被隔离。
- [`settings/`](../settings/settings/src/schemas.ts)——桌面端驱动的 `live2d-config` schema。
- [`desktop/`](../../apps/desktop/renderer/live2d/stage.ts)——拥有舞台、运行时与播放的客户端。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本域按设计只放一个包：宠物运行时所需的一切都在 Electron 侧，而后端真正拥有的只是共享契约，以及「首次运行时把模型弄到磁盘上」。契约必须能在没有 DOM、没有 PIXI 的树里持续编译——模块本地的舞台句柄正是为此存在。播种是开发便利，不在包发布的 `files` 中，因此这里新增的任何东西都应保持可选并且软失败。

</details>
