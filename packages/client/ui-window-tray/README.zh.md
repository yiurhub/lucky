---
description: "托盘弹窗窗口插件：由窗口插件行与宿主插件行合并而成的桌面托盘右键菜单。"
kind: "package-reference"
---

# @lucky/ui-window-tray

[English](README.md) | 中文

## 概述

托盘弹窗渲染 Lucky 的桌面托盘右键菜单。client 插件通过 `ctx.trayItems` 贡献菜单行，宿主插件通过 `tray.menu` RPC 添加菜单行；弹窗将两者合并，按桌面壳的实时上下文计算可见性与勾选/可用状态，并分组排序。只有存在可用模型时才显示角色显示/隐藏行，插件配置可以固定菜单宽度或缩放比例。

<a id="use-this-package"></a>
## 使用本包

`package.json` 声明 `lucky.client` 的 `windows: ["tray"]` 并导出 `./client`（插件入口）、`./tray.js`（`TrayMenu`）与 `./model.js`（纯模型辅助）。在托盘文档（`ctx.windowName === 'tray'`）中，插件直接把 `TrayMenu` 挂载到 `#app`——没有共享窗口框架或 providers——并在其副作用销毁时卸载。`apps/web/src/entries/tray.tsx` 的托盘入口只启动清单包含 `tray` 或 `*` 的插件，并把已安装插件包延后到内置行就绪之后加载（`deferThirdParty`），因此弹窗从不等待清单拉取。

注册在 `ctx.trayItems` 上的行携带 `{ icon（组件或节点）, label, group, order, type, checked, enabled, visible, danger, panel, run, keepOpen }`。`label`、`checked`、`enabled` 与 `visible` 可以是值或行上下文的函数；`type: 'separator'` 渲染分隔线；`panel` 是 React 组件，作为二级面板渲染在一级面板左侧、与一级面板等高；`keepOpen` 让动作执行后菜单保持打开。行共享 `group`（默认 `plugins`），按 `order`（默认 `100`）再按注册顺序排序；相邻分隔线会合并，首尾分隔线会被去掉。来自 `tray.menu` 的宿主插件行携带序列化字段（`id`、`label`、`icon` 名称、`group`、`order`、`type`、`checked`、`enabled`），点击通过 `tray.click` 回传。

行上下文提供 `petVisible`、`petAvailable`（仅当当前跟随会话的角色解析到已安装 Live2D 模型时为真）与 `isVisible(name)`。宠物插件用它们在没有模型时隐藏角色显示/隐藏行，并在“显示角色”与“隐藏角色”之间切换标签；控制台插件贡献打开控制台窗口的“控制台”行。左键点击托盘图标会用同一上下文运行注册在 `ctx.trayClick` 上的第一个动作，桌面壳会排队冷启动的点击直到文档调用 `shell.tray.ready()`。`ctx.trayMenuConfig` 按注册顺序叠加 `width`（限制在 140–480px）或 `scale`（限制在 0.75–1.75）；两者都不设为按内容自适应尺寸。样式读取共享的 `--lucky-alias-*` token，跟随全局主题。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中说明；本节解释其实现方式。

### 设计理念

本包把纯模型与 React 适配层分开。[`src/model.ts`](src/model.ts) 中的 `buildTrayModel` 接收已注册的 `ctx.trayItems` 条目、宿主 `TrayMenuItem` 行、实时 `TrayMenuContext` 与宿主点击分发器；它解析所有谓词、合并分隔线、按 `group` 分组，并按分组内最低行顺序再按注册顺序排列分组。`mergeTrayConfig` 按顺序叠加已注册的 `TrayMenuConfig` 并限制宽度与缩放。模型是纯函数，因此无需 React 即可单元测试。

[`src/tray.tsx`](src/tray.tsx) 中的 `TrayMenu` 通过 `useRegistry` 订阅 client 注册表，读取语言版本号使标签在语言切换时重新解析，并监听 shell 的 `tray:open` 与 `tray:activate` 事件，在每次打开前应用发布的可视性快照。宿主行在每次打开时从 `tray.menu` 拉取（菜单初始关闭时在首帧后拉取一次），并用结构相等跳过冗余的状态更新。点击宿主行会用其 id 调用 `tray.click`，失败时忽略异常以便菜单仍能关闭。解析后的行交给 `@lucky/ui-primitives/menu.js` 的共享 `TrayMenu` 视图，其 `onFit` 与 `onClose` 回调调用 `shell.tray.fit` 与 `shell.tray.close`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | client 插件入口：在托盘文档中把 `TrayMenu` 挂载到 `#app` |
| [`src/tray.tsx`](src/tray.tsx) | React 适配层：注册表、shell 事件与状态、宿主 RPC 行、尺寸与关闭接线 |
| [`src/model.ts`](src/model.ts) | 纯行解析、分组排序、分隔线清理与配置合并 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-primitives 包](../ui-primitives/README.zh.md) —— 共享的 `TrayMenu`、`MenuPanel` 与 `MenuItem` 原语。
- [ui-window-pet 包](../ui-window-pet/README.zh.md) —— 贡献角色显示/隐藏行与“退出”行。
- [ui-window-console 包](../ui-window-console/README.zh.md) —— 贡献“控制台”行。
- [runtime 包](../runtime/README.zh.md) —— `ctx.trayItems`、`ctx.trayMenuConfig`、`ctx.trayClick` 与宿主桥。
- [contracts 包](../contracts/README.zh.md) —— 与宿主插件共享的序列化 `TrayMenuItem` 形状。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染窗口，不贡献模型上下文。

#### KV Cache 影响

无——托盘菜单只分发本地 UI 动作，从不改动模型提示词或对话前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制说明托盘菜单能承载哪些行以及它们何时出现。它们是当前包约束，不是待办清单。

- **宿主插件行只有数据字段**：来自 `tray.menu` 的 `TrayMenuItem` 行不能提供二级面板、`run` 回调、`danger` 样式或 `keepOpen`。
- **可见性是打开时的快照**：行谓词按菜单打开时发布的桌面壳状态求值；菜单保持打开期间发生的变化不会推送。
- **已安装插件的行在首帧之后到达**：已安装插件包在内置行就绪后加载，因此它们的行可能在弹窗打开片刻后才出现。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
