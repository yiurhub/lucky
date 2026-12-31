---
description: "宠物窗口的对话面：流式消息气泡、输入框及其触发、命令菜单，以及驱动它们的回合客户端。"
kind: "package-reference"
---

# @lucky/chat

[English](README.md) | 中文

## Summary

`@lucky/chat` 是宠物窗口的对话 UI 与喂给它的客户端。`sse-client.ts` 打开回合流并把帧规整成窗口渲染的 `BubbleMessage` 列表；`bubble.tsx` 渲染单条消息 —— markdown、思考行、工具状态 chip、文件引用 —— `menu-view.tsx` 渲染输入框上方的 `/` 与 `@` 菜单；`input.tsx` 就是输入框本身，含触发检测与听写。本包不持有状态：聊天记录住在 `@lucky/client-runtime` 的 chat store 里，工具产出的气泡 HTML 以数据形式传入。

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

```tsx
import { Bubble, type BubbleMessage } from '@lucky/chat/bubble.js';
import { Input } from '@lucky/chat/input.js';
import { sendMessage, cancelActive, wasLastStreamInterrupted } from '@lucky/chat/sse-client.js';

<Bubble message={bubble} onHeightChange={report} />;
<Input onSubmit={sendMessage} disabled={streaming} />;
```

每个 specifier 都带 `.js`，经包的 `exports` 映射解析 —— 该映射只声明别的树会导入的模块，barrel 不对外暴露。

### When to choose it

从宠物窗口，或从渲染同一段对话的窗口使用它。它不是通用聊天组件：它假定 Live2D 窗口的布局（固定宽度的透明面、向上生长的气泡栈），并且驱动 `@lucky/client-runtime` 的 chat store 而不是把状态作为 props 接收。另一套外观的对话视图应该有自己的包，而不是把这个包参数化。

具名导出面被刻意做小：窗口需要的就是 `bubble.js`、`bubble-message.js`、`bubble-stack.js`、`input.js`、`sse-client.js` 和生成式 UI 的样式表，每个都是一个文件。这里没有原语 —— 那些在 `@lucky/ui-primitives`。

### What `@lucky/chat` gives you

- **`bubble.js`** —— `Bubble` 与 `BubbleMessage` 形状：markdown 正文、思考行、工具状态 chip、文件引用 chip，以及窗口用来调整自身尺寸的高度回调。
- **`bubble-message.js`** —— `sameBubbleMessage`：宠物窗口与气泡浮层用来跳过未变更气泡重渲染的字段级相等判断（独立于 `bubble.js`，避免宠物窗口拉入 markdown 渲染器）。
- **`bubble-stack.js`** —— `buildBubbleStack`：宠物窗口推给气泡浮层的纯推导（当前回合的正文/工具/思考/同伴气泡、一次性通知、TTS 语音揭示、工具行上限）。
- **`input.js`** —— 输入框：文本输入、`/` 命令与 `@` 提及触发、语音听写接线，以及发送/中断控件。
- **`sse-client.js`** —— `sendMessage`、`cancelActive` 与 `wasLastStreamInterrupted`：基于 `chat.send` / `chat.cancel` RPC 与 `/ws` WebSocket 的回合客户端、其帧规整与中断重连记账。
- **`generative-ui/`** —— 卡片注册表：info、action、key-value 三种卡片，兜底的 `UnknownCard`，以及旁边的 part 合并辅助。它们所依赖的样式表 `gu.css` 是本目录对外导出的唯一一项，由各窗口导入。

### Observable success and failures

失败的回合会以流客户端产出的错误气泡呈现，而不是抛出异常 —— 窗口保持可交互。`wasLastStreamInterrupted` 让窗口能区分真正断掉的流和只是慢的回合，也是宠物选择重连而不是静默丢回复的唯一依据。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在 [Use this package](#use-this-package) 完整覆盖；本节说明它是如何产生的。

### Design concept

切分依据是传输与呈现。`sse-client.ts` 认识线上的东西 —— 帧类型、中断语义、重连 —— 它是唯一与后端对话的模块。其余一切都是对 `BubbleMessage` 的纯渲染。正因如此，新增一种卡片渲染不必碰流，而气泡只要喂一个消息对象就能测试。

### Source map

| File | Role |
|---|---|
| [`src/bubble.tsx`](src/bubble.tsx) | 单条消息：markdown、思考行（dsh ReasoningRow + DisclosureRow 微光）、TTS 扫描、工具 chip、高度上报 |
| [`src/bubble-message.ts`](src/bubble-message.ts) | 推送气泡载荷的字段级相等判断（`sameBubbleMessage`） |
| [`src/bubble-stack.ts`](src/bubble-stack.ts) | 从聊天状态纯推导浮层气泡栈（流式合并、思考、语音揭示、通知、同伴气泡、工具行上限） |
| [`src/input.tsx`](src/input.tsx) / [`src/input-trigger.tsx`](src/input-trigger.tsx) | 输入框及其 `/` + `@` 触发检测 |
| [`src/menu-view.tsx`](src/menu-view.tsx) | 输入框上方的命令与提及菜单 |
| [`src/sse-client.ts`](src/sse-client.ts) | 回合流：发送、取消、中断检测、帧规整 |
| [`src/generative-ui/`](src/generative-ui) | 工具卡片注册表、其合并/渲染路径与样式表 |

### The stream contract

客户端经 `chat.send` RPC 发起回合，并折叠 `/ws` WebSocket 送达的帧（`chat.frame` / `chat.done` / `chat.error`，按 `requestId` 匹配）。渲染层自己执行的工具（Live2D stage 工具）以 `client-tool:<name>` / `client-tool-end:<name>` 成对出现，其余是普通文本增量；客户端的工作是把两者折成一个有序的 `BubbleMessage` 列表。工具状态不是文本：`@lucky/client-runtime` 的 `tool-bubble-html` 产出 `anime` HTML，`tool-anime` 在挂载时播放，调用结束帧到达时 chat store 会再推一次。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ 家族](../README.md) —— 本域，以及窗口如何组合这些包。
- [client-runtime 包](../runtime/README.md) —— 本包读取的 chat store 与它发布事件的 bus。
- [ui-primitives 包](../ui-primitives/README.md) —— 输入框所组合的控件。

-----

<a id="model-experience"></a>
## Model Experience

间接但核心：每条流式回复都落在这个面上。气泡渲染模型产出的一切 —— markdown、思考、工具调用 —— 而工具自身的状态画成一张有动效的卡片，而不是一行文本。

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是任务清单。

- **它假定宠物窗口** —— 固定宽度、透明背景、锚定底部的气泡栈。其他对话面无法不经改动地复用它。
- **状态来自 store 而非 props** —— 调用方无法渲染 store 里没有的对话，预览或 diff 视图因此做不了。
- **聊天帧传输是唯一路径** —— 没有 `chat.*` RPC 与 `/ws` 推送通道的后端需要第二个客户端，因为帧词汇写在 `sse-client.ts` 里。
- **没有浏览器端到端测试** —— 回合客户端、气泡栈推导、气泡渲染与 CSS 动画契约由单元/jsdom 测试覆盖；真实透明浮层的合成与 TTS 实音需靠实跑应用验证。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这 18 个文件原本是 `apps/desktop/renderer/chat/`，通过 `@renderer/chat/*` 别名导入。其中两个邻居没有跟着搬：`bubble-api.ts`（气泡门面）与 `tool-anime.ts` 去了 `@lucky/client-runtime`，因为 runtime 依赖它们俩，而依赖方向是反的 —— store 产出气泡要渲染的那段动画工具状态 HTML。把这两个移走是让边界变成单向的代价，也正是 `stores/chat-store.ts` 不再伸手进渲染层的原因。

</details>
