---
description: "宠物窗口的临时菜单飞窗插件：角色选择、语音控制与 Live2D 动作/表情菜单。"
kind: "package-reference"
---

# @lucky/ui-window-flyout

[English](README.md) | 中文

## 概述

飞窗为宠物提供临时菜单——角色选择、语音控制和 Live2D 动作与表情——运行在按内容自适应尺寸、相对角色居中的小型透明窗口中。所有菜单种类共用同一表面、行几何、入场动效与键盘约定，同一时间只打开一个飞窗。按 Escape、完成选择或窗口失焦都会关闭飞窗。

<a id="use-this-package"></a>
## 使用本包

`package.json` 声明 `lucky.client` 的 `windows: ["flyout"]` 并导出 `./client`。插件只在 `flyout` 文档（`ctx.windowName === 'flyout'`）运行，读取 `kind` 查询参数，懒加载 `FlyoutRoot` 与共享控制台样式，并通过 `mountWindow` 无框架挂载。未知的 `kind` 渲染空的“未知面板”状态。

- **角色**：只列出绑定（`live2d_model`）或按 id 匹配到已安装 Live2D 模型的角色（`@lucky/live2d/persona-model.js` 的 `personaHasLive2dModel`），标记当前角色；选中时通过角色通道（`requestPersonaBind`）请常驻的宠物窗口为该会话绑定该角色，然后关闭飞窗。它会响应 `personas.changed`、`config.changed` 与 `live2d.changed` 服务器事件刷新，加载期间显示骨架行。
- **语音**：四行控件——启用语音、自动播放、音量（0–1，步长 0.05）与语速（0.5–2，步长 0.1）。每次修改都经 `updateSettings` 写入持久化设置；面板在挂载时、飞窗状态推送时以及收到 `settings:updated` 时重新读取设置。
- **动作与表情**：加载绑定模型的描述信息并列出动作与表情；点击动作通过 `dispatchLive2D` 播放，点击表情替换当前表情，右侧 `+` 按钮将其叠加。面板保持打开以支持连续播放。

三个面板共用同一布局规范：

- **表面与尺寸**：同一个 dsh `MenuPanel` 表面，卡片固定宽 240px，滚动视口上限 312px，卡片内边距 4px，窗口透明留边 10px 用于展示阴影。
- **行与排版**：行最小高度 34px、内边距 6px/8px、圆角 12px、字号/行高 13px/20px，悬停与焦点填充沿用 dsh 菜单 token；分组标题为 11px/15px 三级文字加计数；空态与加载态行高一致，文案居中 13px/20px 三级色。语音控件行使用弹性标签、32px 数值列和 104px 右对齐控件槽，复用 `Toggle`、`Slider` 与 `Skeleton` 原语。
- **动效**：一次 160ms 淡入 + 4px 上移入场；菜单行与表情叠加按钮使用 120ms 颜色过渡和 0.985 按压反馈；`prefers-reduced-motion` 关闭入场与位移，只保留状态颜色变化。
- **交互**：Escape 关闭；方向键、Home 与 End 在可用的 `menuitem` 行之间移动，焦点位于表单控件内时除外；窗口在桌面壳的焦点稳定窗口后失焦关闭。
- **数据通道**：窗口没有 `StoresProvider`；初始值与实时更新通过 `BroadcastChannel('lucky:flyout')`（`onFlyoutState`）传递，OS 窗口由 `shell.flyout.open`、`close` 与 `resize` 驱动。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中说明；本节解释其实现方式。

### 设计理念

飞窗文档根据 `kind` 查询参数选择一个面板（`FlyoutRoot`），并共用 `FlyoutShell`、`FlyoutSection`、`FlyoutControlRow`、`useFitWindow` 与 `useFlyoutKeyboard`。根节点上的 `ResizeObserver` 通过 `shell.flyout.resize()` 上报测量到的边框尺寸，跳过未变化的尺寸；桌面主进程把尺寸限制在 420×600 硬上限内，在 `ready-to-show` 后按测量尺寸显示窗口，将其相对宠物窗口居中，并在后续尺寸变化时重新居中。只有当前飞窗的渲染层能调整其窗口尺寸。

`PersonaFlyout` 因为飞窗没有共享 store providers，通过 `connectEvents` 自建服务器事件连接，并把绑定写入交给常驻的宠物窗口，避免临时飞窗关闭时中断请求。`TtsFlyout` 以持久化设置为真源，在每次状态推送与 `settings:updated` 事件时重新读取。`ModelsFlyout` 加载 `currentPersona()` 与 `live2dModel()`，并响应携带 `personaId` 的 `models` 状态负载。未知 `kind` 交给 `UnknownFlyout`，渲染空面板而不是报错。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | client 插件入口；读取 `kind` 并在 `flyout` 文档中挂载 `FlyoutRoot` |
| [`src/flyout.tsx`](src/flyout.tsx) | 三个面板、未知回退、共用外壳、尺寸测量、键盘与控制行辅助 |
| [`src/flyout.module.css`](src/flyout.module.css) | 统一表面、行几何与动效规则 |
| [`src/locales.ts`](src/locales.ts) | `flyout` 命名空间的中英文消息 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-window-pet 包](../ui-window-pet/README.zh.md) —— 从动作面板打开飞窗并执行角色绑定写入。
- [ui-primitives 包](../ui-primitives/README.zh.md) —— 面板使用的菜单原语、`Toggle`、`Slider`、`Skeleton` 与 `Icon`。
- [live2d 包](../../live2d/live2d/README.zh.md) —— 选择器读取的 `personaHasLive2dModel` 与 Live2D 模型元数据。
- [ui-window 包](../ui-window/README.zh.md) —— 飞窗使用的 `mountWindow` 与共享控制台样式表。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染窗口，不贡献模型上下文。

#### KV Cache 影响

无——飞窗只修改本地 UI 设置与 Live2D 播放，从不改动模型提示词或对话前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制说明飞窗如何嵌入宠物窗口。它们是当前包约束，不是待办清单。

- **按居中摆放而非锚定**：内容按 CSS 像素测量并相对宠物窗口居中，不会锚定到打开它的动作面板图标。
- **没有前缀搜索**：角色、动作或表情列表过长时在 312px 视口内滚动，而不是边输入边过滤。
- **模型资源在打开时加载**：动作与表情面板只在飞窗状态推送时刷新，保持打开期间不监听模型实时变化。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
