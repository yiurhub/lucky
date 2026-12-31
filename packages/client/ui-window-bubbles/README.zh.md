---
description: "气泡浮层窗口插件：在角色头顶以点击穿透窗口渲染宠物对话的流式气泡。"
kind: "package-reference"
---

# @lucky/ui-window-bubbles

[English](README.md) | 中文

## 概述

`bubbles` 浮层在角色头顶显示同伴的对话——流式正文、思考行、工具状态气泡和同伴回复——运行在桌面壳拥有的透明、点击穿透窗口中。宠物窗口通过广播通道提供气泡栈与头部锚点，因此浮层自身不持有聊天状态。同一时间最多显示 `CHAT_LIMITS.maxVisible` 个气泡，气泡在不再是最新一个或本轮结束三秒后退役。

<a id="use-this-package"></a>
## 使用本包

本包是内置 client 插件：`package.json` 声明 `lucky.client` 的 `windows: ["bubbles"]` 并导出 `./client`。Web 应用的插件组合只在 `bubbles` 文档（`ctx.windowName === 'bubbles'`）加载它，其他文档都会忽略。插件懒加载 `@lucky/ui-components/bubble-overlay.js` 的 `BubbleOverlay`，并通过 `@lucky/ui-window/mount.js` 的 `mountWindow` 挂载。

在桌面壳中，该窗口全屏、透明、置顶且点击穿透。宠物窗口在出现新气泡时调用 `shell.bubble.show()`，浮层在最后一个气泡离开时调用 `shell.bubble.empty()`，因此空闲的浮层不会占用合成器。挂载时浮层在 `lucky:bubbles` 通道发送 `hello`；宠物窗口回复当前气泡栈，经 `shell.bubble.pushAnchor` 重新推送头部锚点，并在已有气泡时重新显示窗口。通道上的 `ai-end` 消息会为所有可见气泡启动退役倒计时。气泡仅用于显示——窗口从不接收指针输入。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中说明；本节解释其实现方式。

### 设计理念

浮层是无状态投影加一个小型本地 reducer。[`BubbleOverlay`](../ui-components/src/bubble-overlay.tsx) 监听 `BroadcastChannel('lucky:bubbles')` 消息与 shell 的 `bubble:anchor` 事件，再通过 `overlayReducer` 应用每次 `set-messages` 更新。reducer 把负载裁剪为最新的 `CHAT_LIMITS.maxVisible` 条，记住一个有界的已销毁气泡 id 集合以防重排后的负载复活已退役气泡，并分别跟踪 `retiring` 与 `fading` id。丢失最新槽位的气泡启动 `BUBBLE_LIFETIME_MS`（3,000 ms）倒计时，并在退场动画调用 `onFadeDone` 时被移除。

全屏 WebGL 画布只在至少有一个气泡可见时挂载，因为透明窗口在 Windows 上需要 WebGL 表面才能合成；气泡栈清空后立即释放该表面。每个气泡通过 `@lucky/chat/bubble.js` 的 [`Bubble`](../chat/src/bubble.tsx) 渲染，气泡栈放在头部背离模型的一侧，避免遮挡角色。宠物尚未上报头部锚点时，气泡栈回退到窗口水平中心与 40% 高度处。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | client 插件入口；在 `bubbles` 文档中挂载 `BubbleOverlay` |
| [`../ui-components/src/bubble-overlay.tsx`](../ui-components/src/bubble-overlay.tsx) | 浮层 reducer、通道与锚点接线、WebGL 表面与气泡栈布局 |
| [`../chat/src/bubble.tsx`](../chat/src/bubble.tsx) | 浮层组合的单条气泡渲染器 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-window 包](../ui-window/README.zh.md) —— 每个窗口插件挂载时共用的 `mountWindow` 辅助。
- [ui-components 包](../ui-components/README.zh.md) —— `BubbleOverlay` 与其他窗口共享的组合组件。
- [chat 包](../chat/README.zh.md) —— 产出并渲染气泡栈的 `Bubble`、`BubbleMessage` 与 `deriveBubbleStack`。
- [ui-window-pet 包](../ui-window-pet/README.zh.md) —— 持有聊天状态并把气泡推给该浮层的宠物窗口。

-----

<a id="model-experience"></a>
## 模型体验

本窗口显示模型产出的内容：回合中生成的助手流式正文、思考行、工具状态气泡以及委托给同伴的回复。本包不贡献任何模型上下文、工具或提示词段，只呈现后端已经产出的输出。

#### KV Cache 影响

无——浮层只是流式输出的只读呈现，从不改动模型提示词或对话前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制说明浮层未覆盖的范围。它们是当前包约束，不是待办清单。

- **显示内容全部来自宠物窗口**：关闭或重载宠物窗口后浮层会为空，直到宠物重新推送状态；浮层无法自行读取会话记录。
- **气泡不可交互**：窗口点击穿透并忽略鼠标事件，气泡内的链接与控件无法点击。
- **气泡栈有上限且生命周期短**：同一时间最多渲染 `CHAT_LIMITS.maxVisible` 个气泡，气泡在不再是最新一个或本轮结束三秒后退役。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
