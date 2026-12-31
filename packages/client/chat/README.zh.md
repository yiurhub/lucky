---
description: "宠物窗口的对话界面：流式消息气泡、气泡栈投影、输入框及其触发、命令菜单，以及驱动它们的回合客户端。"
kind: "package-reference"
---

# @lucky/chat

[English](README.md) | 中文

## 概述

`@lucky/chat` 提供同伴的对话界面：带思考行、动画工具状态卡片和 TTS 同步逐字显示的安全 markdown 气泡；把聊天状态投影为可见浮层气泡栈的纯函数；以及带 `/` 命令与 `@` 文件、会话菜单的输入框。每条回复都流入共享聊天 store，而工具生成的 HTML 与朗读标记作为展示数据传入。回合客户端负责发送与取消回合、把流式帧路由到聊天 store，并为提问与审批的恢复操作做归属保护。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者注记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

```tsx
import { Bubble, type BubbleMessage } from '@lucky/chat/bubble.js';
import { Input } from '@lucky/chat/input.js';
import { deriveBubbleStack } from '@lucky/chat/bubble-stack.js';
import { sendMessage, cancelActive, wasLastStreamInterrupted } from '@lucky/chat/sse-client.js';

const stack: BubbleMessage[] = deriveBubbleStack(chatState, speech, speechActive, speechMeta);
<Bubble msg={bubble} indexFromNewest={0} trailSide="right" onDismiss={dismiss} onFadeDone={drop} />;
<Input />;
await sendMessage({ message: 'Hello' });
```

每个 specifier 都带 `.js`，经包的 `exports` 映射解析——该映射只声明别的树会导入的模块，barrel 不对外暴露。

### 何时选择它

从宠物窗口，或从渲染同一段对话的窗口使用它。它不是通用聊天组件：它假定 Live2D 窗口的布局（固定宽度的透明面、向上生长的气泡栈），并且其输入框驱动 `@lucky/client-runtime` 的聊天 store 而不是把状态作为 props 接收。另一套外观的对话视图应该有自己的包，而不是把这个包参数化。

对外导出的范围刻意保持很小：`bubble.js`、`bubble-stack.js`、`input.js`、`sse-client.js`、`tts-sweep.js`、`locales.js` 以及生成式 UI 的类型与样式表——都是*窗口*会导入的部分。这里没有原语——那些在 `@lucky/ui-primitives`。

### `@lucky/chat` 提供什么

- **`bubble.js`** —— `Bubble` 与 `BubbleMessage` 形状：正文由 dsh 的 `MarkdownText` 渲染（语义化 React 输出、流式解析、KaTeX 与代码块、内置 `html: false` 与安全链接处理），界面文案标签来自 `@lucky/ui-primitives/markdown-labels.js`；dsh 思考行（`kind: 'thinking'`）；动画工具状态 HTML（`anime`）；带朗读高亮的 TTS 同步逐字显示（`speech`，在已渲染文本节点上包朗读高亮 span）；关闭与退场动画钩子；以及最新气泡的轨迹圆点。`sameBubbleMessage` 与 `areBubblePropsEqual` 实现其 memo 比较器。
- **`bubble-stack.js`** —— `deriveBubbleStack` 与 `bubbleIsSpeaking`：把聊天切片纯投影为浮层可见气泡栈——最后一个用户消息之后的进行中正文、已落定的思考与工具行、各同伴的并行流、实时推理行、加载占位规则，以及每个已朗读正文气泡各自的 TTS 揭示区间（`BubbleSpeechMeta` 映射）。TTS 尚未读完的正文气泡会留在台上，后续正文气泡排队等它读完再显示；`bubbleIsSpeaking` 是浮层延迟退场共用的判断。思考与工具行上限为 `CHAT_LIMITS.maxVisible` / `maxToolBubbles` 条；正文气泡不设数量上限，正在朗读的正文气泡占主（最新）气泡位。
- **`input.js`** —— `Input()`：输入框，不接收 props，直接读取聊天与 UI store。按 Enter 或语音自动发送会推入用户气泡并发出 `chat:user-sent`；Escape、外部失焦或配置的空闲延迟会关闭它，同时保留草稿；回合进行中的停止按钮调用 `cancelActive`；语音转写结果会替换输入内容。它在 `input-trigger.tsx` 与 `menu-view.tsx` 中接入 `/` 命令及 `@` 文件与会话提及菜单，`Shift+Enter` 插入换行。
- **`sse-client.js`** —— `sendMessage`、`cancelActive` 与 `wasLastStreamInterrupted`：基于 `chat.send` 与 `chat.cancel` RPC 及 `/ws` 帧通道的回合客户端、其帧规整逻辑，以及宠物窗口审批与提问恢复保护使用的流中断标记。
- **`tts-sweep.js`** —— `wrapSounding`：在已渲染的 markdown DOM 里找到正在朗读句子的纯文本，把对应的文本节点分段包上高亮 span，让朗读高亮直接作用于 React 渲染的 markdown，而不改 markdown 源码。
- **`generative-ui/`** —— 内部卡片注册表：`info`、`action` 与 `kv` 卡片，未知名称或校验失败时的回退 `UnknownCard`，作为路由的 `GuCard`，以及负责 part 合并的 `mergeGuParts` 与 `removeGuParts`。本包从该目录只导出 `generative-ui/gu.css`（应用导入的样式表）与 `generative-ui/types.js`。
- **`locales.js`** —— 通过 `@lucky/client-runtime/i18n.js` 注册的 `chat` 中英文消息命名空间。

### 可观察的成功与失败

失败的回合会以带分类错误文案与重试动作的 `ui:toast` 通知呈现——认证类错误提供打开控制台的入口——而不是抛出异常，因此窗口保持可交互。错误与警告类 `tips` 帧渲染为仅展示的一次性气泡。当 `permission` 或 `ask` 帧中断流时 `wasLastStreamInterrupted` 置位，并在下一次 `sendMessage` 或 `cancelActive` 时清除；宠物窗口检查该标记，确保只有流的拥有者恢复挂起回合，避免其他窗口抢先恢复。朗读中途被中断时，下一条面向模型的消息会一次性前置朗读中断说明。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中说明；本节解释其实现方式。

### 设计理念

切分依据是传输与呈现。`sse-client.ts` 负责线上协议：调用 `@lucky/client-runtime` 的 `streamChat`，消费后端的帧序列，经 `bubble` 门面与聊天 store 把帧映射为总线事件，为渲染层执行的工具分发 `client-tool:<name>` 事件，并打开 OS 审批与提问窗口。`bubble-stack.ts` 是聊天切片加 TTS 朗读状态的纯函数，因此宠物窗口无需渲染即可得到浮层负载。`bubble.tsx` 是对 `BubbleMessage` 的纯渲染，让卡片渲染器与流无关，也让气泡可以直接喂一个消息对象来测试。输入框（`input.tsx`、`input-trigger.tsx`、`menu-view.tsx`）是唯一带状态的 UI 叶子，读取 store 并发出总线事件，而不是接收 props。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/bubble.tsx`](src/bubble.tsx) | 单条消息：安全 markdown、思考行、工具状态动画、TTS 逐字显示、轨迹圆点 |
| [`src/bubble-stack.ts`](src/bubble-stack.ts) | 聊天状态到浮层可见气泡栈的投影 |
| [`src/input.tsx`](src/input.tsx) / [`src/input-trigger.tsx`](src/input-trigger.tsx) | 输入框及其 `/` 与 `@` 触发检测与流水线 |
| [`src/menu-view.tsx`](src/menu-view.tsx) | 输入框上方的命令与提及菜单视图 |
| [`src/tts-sweep.ts`](src/tts-sweep.ts) | 正在朗读句子的 DOM 高亮包装（`wrapSounding`） |
| [`src/sse-client.ts`](src/sse-client.ts) | 回合客户端：发送、取消、帧规整、流中断标记 |
| [`src/generative-ui/`](src/generative-ui) | 工具卡片注册表、其合并与渲染路径及样式表 |
| [`src/locales.ts`](src/locales.ts) | `chat` i18n 命名空间 |

### 流式传输契约

客户端用 `chat.send` RPC 发起回合，并在 `/ws` WebSocket 上监听该 `requestId` 对应的帧（`chat.frame`、`chat.done` 与 `chat.error`）；传输层位于 `@lucky/client-runtime/apis/chat.js`，`sse-client.ts` 负责消费帧。`content` 帧把 token 推入当前气泡写入器；`tool_call` 与 `tool_group` 帧打开并关闭工具气泡；`thinking` 与 `thought` 帧驱动实时推理阶段及其阶段标签；`tips` 渲染错误与警告行；`permission` 与 `ask` 打开 OS 窗口并把流标记为中断。渲染层执行的工具（Live2D 舞台工具）每次调用发出一次 `client-tool:<name>`，完成时配对发出 `client-tool-end:<name>`；同伴流通过 `bubble.openAgent(name)` 进入各同伴的缓冲区。还没有实时正文时，气泡栈会投影一个空的加载气泡；推理行、已落定行或同伴气泡出现后它会消失。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [client/ 家族](../README.zh.md) —— 本域，以及窗口如何组合这些包。
- [client-runtime 包](../runtime/README.zh.md) —— 本包读取的聊天 store 与它发布事件的总线。
- [ui-primitives 包](../ui-primitives/README.zh.md) —— 输入框所组合的控件。
- [ui-components 包](../ui-components/README.zh.md) —— 组合 `Bubble` 与 `BubbleMessage` 的气泡浮层。

-----

<a id="model-experience"></a>
## 模型体验

间接但核心：`@lucky/chat` 自身不贡献模型上下文，但它是每条流式回复落地的界面。气泡渲染模型产出的一切——安全 markdown、思考行、工具状态卡片——而输入框负责发送用户回合。

#### KV Cache 影响

无——聊天界面只呈现流式输出并发送用户回合，从不改动模型提示词或对话前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是待办清单。

- **它假定宠物窗口**：固定宽度、透明背景、锚定底部的气泡栈。其他对话界面无法不修改布局地复用它。
- **输入框读取 store 而非 props**：`Input()` 不接收 props 并直接驱动 `@lucky/client-runtime` 聊天 store，因此无法嵌入 `StoresProvider` 窗口之外，也无法用预览记录渲染。
- **流协议词汇固定**：`sse-client.ts` 与 `@lucky/client-runtime/apis/chat.js` 假定后端的 `chat.send`、`chat.cancel` RPC 与 `/ws` 帧类型；不同的后端需要实现第二个客户端。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
