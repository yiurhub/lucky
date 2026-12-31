---
description: "宠物窗口插件：Live2D 角色窗口、聊天输入、动作菜单、气泡同步与托盘行。"
kind: "package-reference"
---

# @lucky/ui-window-pet

[English](README.md) | 中文

## 概述

宠物窗口让 Live2D 角色活起来：它渲染模型舞台，右键打开动作面板，承载聊天输入框，在提问与审批弹窗期间阻止输入，通过 TTS 朗读回复，并接受语音听写与 Live2D 快捷键。它把当前对话投影到气泡浮层，并把当前角色是否拥有已安装模型上报给桌面壳，以便壳显示或隐藏窗口。在托盘菜单中，它提供“显示/隐藏角色”与“退出”两行。

<a id="use-this-package"></a>
## 使用本包

`package.json` 声明 `lucky.client` 的 `windows: ["", "tray"]` 并导出 `./client`。在托盘文档（`ctx.windowName === 'tray'`）中，插件在 `ctx.trayItems` 上注册两行。`core:pet` 位于 `windows` 分组、顺序 10，使用角色图标：仅当 `context.petAvailable` 为真时可见，标签随 `context.petVisible` 在“显示角色”与“隐藏角色”之间切换，动作通过 `shell.window.setPetVisible(!context.petVisible)` 切换窗口。`core:exit` 位于 `system` 分组、顺序 1000，使用退出图标并调用 `quitApp()`。

在宠物文档（`ctx.windowName === ''`）中运行 `mountPetWindow`：预加载 Live2D 舞台运行时，注册七个 `ctx.petActions` 菜单插件（角色、语音、动作与表情及表情栈撤销与重置、置顶、控制台、智能体、退出），注册六个槽位插件（`pet.stage`、`pet.input`、`pet.actions`、`pet.toasts`、`pet.surfaces`、`pet.overlay`），并在 `StoresProvider` 内挂载根节点。`InitEffects` 启动 `useInit()`，`PetModelAvailability` 在 `hasModel` 解析后通过 `shell.window.setPetModelAvailable(hasModel)` 上报给桌面壳。窗口体在微型根节点绘制后再懒加载。

角色加载期间舞台显示加载指示器；设置了 `initError` 时显示初始化失败信息与提示。右键在角色头部锚点处打开竖向动作面板，双击切换聊天输入框（提问或审批弹窗挂起时禁用），单击关闭已打开的面板。输入框来自 `@lucky/chat/input.js`：发送消息会取消当前回合、重置 TTS 队列、推入用户气泡并启动 `sendMessage`。`/clear` 命令会重置 store 并从磁盘重新加载会话记录。

窗口只跟随一个会话：切换活跃会话时清空气泡栈并从 `getSessionMessages`（最新 `CHAT_LIMITS.maxMessages` 条，compact 模式）重新播种，其他会话的服务器事件会被忽略。`BubbleSync` 只把宠物界面的回合投影到浮层，经 `BroadcastChannel('lucky:bubbles')` 推送——按动画帧合并，且在可见内容未变化时跳过——在新气泡出现时用 `shell.bubble.show()` 唤起浮层，并通过 `shell.bubble.pushAnchor` 推送舞台的头部锚点。`live2d.dispatch` 事件应用动作与表情意图；开启了自动播放时，`tts.speak` 事件会朗读其他界面产生的已完成回合。

提问与审批弹窗挂起期间会阻止输入框；只有当本窗口的流被中断或后端报告了挂起的会话时，回复才通过 `sendMessage({ resume })` 恢复回合。飞窗发出的角色绑定请求在这里写入 `bindSessionPersona`，因此关闭飞窗不会中断切换。语音听写支持宠物聚焦且未在文本框中输入时的窗口内按键说话，也支持配置了修饰键时经 `shell.voice.hotkey` 注册的系统级切换加速键；Escape 中止听写。Live2D 快捷键绑定中，窗口作用域在本窗口处理，全局作用域经 `shell.live2d.hotkeys` 注册。当 `client-tool:<name>` 帧到达时，客户端 Live2D 工具（`LIVE2D_TOOLS`）与 `ctx.petTools` 中的插件工具在本地执行，注册在 `ctx.petSurfaces` 的插件表面会渲染进 `pet.surfaces` 或 `pet.overlay` 槽位。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中说明；本节解释其实现方式。

### 设计理念

宠物文档是 Cordis 组合而非硬编码组件树。`mountPetWindow` 注册菜单插件（每个都是 `src/menu/` 下的 `ctx.petActions` 条目）与六个槽位插件，后者填充窗口根节点经 `Slot` 渲染的具名槽位；`pet-view.ts` 把共享的 `PetView` 上下文（角色、初始化错误、头部锚点、toast 与回调）传给槽位组件。根节点只订阅其界面读取的 store 切片，而 `BubbleSync` 是订阅聊天切片的空渲染叶子节点，因此流式提交只重渲染气泡桥接层，不会触碰舞台或窗口界面。宠物文档及其较重依赖（`@lucky/chat`、`@lucky/live2d-stage`、`pet.tsx`）只在宠物文档加载，保持托盘文档的分块图精简。

聊天路径由事件驱动：来自 `@lucky/chat/sse-client.js` 的 `sendMessage` 发出 `chat:ai-*`、思考、工具与委托总线事件；宠物窗口把它们应用到聊天 store，TTS 队列并发播放句子并以 `onSpeaking` 作为朗读时钟，`BubbleSync` 在推送前调用 `@lucky/chat/bubble-stack.js` 的 `deriveBubbleStack`。只有当最新气泡 id 变化时才唤起浮层，并保留最新锚点以便重载后的浮层发送 `hello` 时重新锚定。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | client 插件入口：托盘文档中的托盘行、宠物文档中的 `mountPetWindow` |
| [`src/pet-window.tsx`](src/pet-window.tsx) | 挂载宠物根节点、`StoresProvider`、槽位与菜单注册以及模型可用性上报 |
| [`src/pet.tsx`](src/pet.tsx) | 宠物窗口主体：回合、TTS、语音、快捷键与审批副作用、会话播种和 `BubbleSync` |
| [`src/pet-slots.tsx`](src/pet-slots.tsx) | 内置槽位组件：舞台占位、聊天输入框、动作面板、toast 与插件表面 |
| [`src/pet-view.ts`](src/pet-view.ts) | 槽位插件读取的 `PetView` 共享状态与 React 上下文 |
| [`src/menu/`](src/menu) | `ctx.petActions` 插件（角色、语音、Live2D、置顶、控制台、智能体、退出）与宠物文案 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-window-flyout 包](../ui-window-flyout/README.zh.md) —— 宠物动作面板打开的角色、语音与动作/表情飞窗。
- [ui-window-bubbles 包](../ui-window-bubbles/README.zh.md) —— 渲染宠物推送气泡栈的浮层窗口。
- [live2d-stage 包](../live2d-stage/README.zh.md) —— Live2D 舞台控制器、头部锚点上报与口型同步目标。
- [chat 包](../chat/README.zh.md) —— 宠物窗口使用的输入框、气泡渲染、气泡栈投影与回合客户端。
- [runtime 包](../runtime/README.zh.md) —— store、事件总线、TTS 队列、语音听写与宿主桥。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染窗口，不贡献模型上下文。

#### KV Cache 影响

无——窗口渲染角色并发送用户回合，但不会增加或重排模型提示词或对话前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制说明宠物窗口拥有哪些回合与输入。它们是当前包约束，不是待办清单。

- **只有宠物界面的回合会到达气泡浮层**：从设置控制台或智能体面板流式输出的回复不会出现在角色头顶。
- **提问与审批结论按归属方校验**：只有本窗口中断的流或后端报告的挂起会话才会被恢复，其他窗口拥有的回复会被忽略。
- **裸键语音按键说话只在窗口内生效**：仅当宠物窗口聚焦且没有文本框处于活动状态时可用；只有带修饰键的组合才注册为系统级加速键。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
