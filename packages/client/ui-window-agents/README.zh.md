---
description: "Agents 窗口的客户端插件：位于内嵌 dsh Web 应用上方的标题栏与等待外壳，以及它的托盘条目。"
kind: "package-reference"
---

# @lucky/ui-window-agents

[English](README.md) | 中文

## 概述

`@lucky/ui-window-agents` 提供 Agents 窗口及其托盘入口。在 `agents` 文档中，它挂载 `AgentsShell`——标准标题栏与等待占位——并上报实测的标题栏高度，使桌面主进程能把 dsh Web 应用放在其下方作为子视图。在 `tray` 文档中，它注册 `core:agents` 托盘行与左键激活，用于打开 Agents 窗口。内嵌的 dsh 应用是由主进程拥有的独立文档；本包只渲染外壳与就绪状态。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本包声明 `lucky.client`（`platform: "web"`，`windows: ["agents", "tray"]`），并导出 `./client` → `src/client.tsx`。在 `tray` 中，`apply(ctx)` 注册 `core:agents` 托盘行（分组 `windows`，顺序 30，`nav-agents` 图标，本地化标签），点击后调用 `openShellWindow('agents')`，并为托盘左键注册同一动作。在 `agents` 中，它把 `AgentsShell` 与 `@lucky/ui-window/style-console.css` 一起懒加载，并通过 `@lucky/ui-window` 的 `WindowProviders` 与 `mountWindow` 挂载。无需用户配置。

桌面主进程（`apps/desktop/src/agents-dsh.ts`）通过 `DSH_HOST_STATE_CHANNEL`（`agents-dsh:state`）外壳事件推送 `DshHostState`（`{ generation, url }`），并在 `AGENTS_TITLEBAR_CHANNEL` 接收标题栏高度；`AgentsShell` 在挂载时以及 `ResizeObserver` 观察到变化时，调用 `shell.window.setTitlebarHeight()` 上报实测的 `.ui-titlebar` 高度。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 导出 `name` 与 `apply(ctx)`。它按 `ctx.windowName` 分支：在 `tray` 中通过 `ctx.effect` 内的 `ctx.trayItems.register` / `ctx.trayClick.register` 注册托盘项与左键；在 `agents` 中把懒加载的 `AgentsShell` 挂载到 `WindowProviders` 与 `Suspense` 内；其他文档直接返回。

`src/agents.tsx` 在存在 `shell` 时渲染 `variant="standard"`、标题为 `Lucky Agents` 的 `Titlebar`，在宿主状态到达前渲染等待占位（应用图标、`LoadingIndicator`、本地化 `starting` 文案）。来自 `DSH_HOST_STATE_CHANNEL` 的状态按 `generation` 与 `url` 去重，因此重复发布的快照不会触发重渲染。`src/locales.ts` 以 `zh` 与 `en` 消息注册 `agents` 命名空间，包含 `tray.agents` 与 `starting`。

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 插件入口：托盘行注册与 Agents 文档挂载 |
| [`src/agents.tsx`](src/agents.tsx) | `AgentsShell`：标题栏、高度上报、等待宿主状态 |
| [`src/locales.ts`](src/locales.ts) | `agents` 语言命名空间（`tray.agents`、`starting`） |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-window 包](../ui-window/README.zh.md) —— `WindowProviders`、`mountWindow` 与共享控制台样式表。
- [contracts 包](../contracts/README.zh.md) —— `DshHostState`、宿主状态通道与标题栏通道。
- [ui-primitives 包](../ui-primitives/README.zh.md) —— `Titlebar` 与 `LoadingIndicator`。
- [ui-window-tray 包](../ui-window-tray/README.zh.md) —— 承载 `core:agents` 行的托盘菜单。

-----

<a id="model-experience"></a>
## 模型体验

无，本包不贡献模型上下文。内嵌的 dsh Web 应用是由桌面主进程拥有的独立文档，自带面向模型的界面。

#### KV 缓存影响

无；本窗口只渲染外壳与等待状态，不渲染对话内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明何时需要特别留意 Agents 窗口。它们是当前约束，不是待办事项清单。

- 没有桌面外壳（缺少 `window.lucky`）时，agents 文档不渲染标题栏并停留在等待占位，因为宿主状态由主进程推送。
- agents 文档只拥有标题栏与占位；内嵌应用视图的定位、URL 改写与就绪判断属于桌面主进程。
- 本窗口的本地化文案只覆盖 `zh` 与 `en`；其他语言在本包中没有专用文案。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
