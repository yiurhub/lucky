---
description: "Ask 窗口的客户端插件：渲染 dsh 形态 AskUserQuestion 请求的提问弹窗，支持选项列表、自由文本回答、回顾与取消。"
kind: "package-reference"
---

# @lucky/ui-window-ask

[English](README.md) | 中文

## 概述

`@lucky/ui-window-ask` 提供 Ask 窗口：当 agent 向用户提出一个或多个问题时打开的弹窗。它接受 dsh `AskUserQuestion` 形态的请求，包含 1 至 4 个问题，可选标题、选项、说明、多选以及自由文本回答字段，并以 `{ answers: [{ id, selected, custom? }] }` 回复，空数组表示取消。单个非多选问题在选中选项后立即提交；多问题或多选请求使用标签页，附带回顾标签与固定提交底栏。窗口是预热复用的，回复后隐藏，并且从不自行调用 `window.close()`。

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

本包声明 `lucky.client`（`platform: "web"`，`windows: ["ask"]`），并导出 `./client` → `src/client.tsx`（插件）与 `./ask.js` → `src/ask.tsx`（窗口组件）。专门的 `ask.html` 入口（`apps/web/src/entries/ask.tsx`）应用主题，并在 `windowName = 'ask'` 下启动 `@lucky/ui-theme/client` 与本插件；插件只在该文档中挂载 `AskWindow`。

运行时由桌面外壳调用 `shell.ask.open(token)` 打开窗口，并通过 `shell.ask.bind()` / `ask:bind` 外壳事件绑定请求 token。请求载荷遵循 `@lucky/contracts/ask-config.js` 的 `AskAnyRequestSchema`，经 `lucky:ask` BroadcastChannel 的 `onAskRequest` 到达；回复通过 `askReply(token, { answers })` 发出，随后调用 `shell.ask.close()`。`AskWindow` 接受 `configOverride?: Partial<AskConfig>`，由 `mergeAskConfig` 深度合并到 `ASK_DEFAULTS` 之上；插件挂载时不传覆盖项。默认值包含 460×540 无边框 `modal-panel` 窗口、`behavior.closeOnEsc: true`、`behavior.maxRomanOptions: 12` 与 `behavior.optionStaggerMs: 70`；`apps/web/src/style.css` 中的 `--ask-*` 自定义属性设置 `style-console.css` 读取的动效与字体。没有用户配置。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 懒加载 `AskWindow` 与 `@lucky/ui-window/style-console.css`；`apply(ctx)` 在 `ctx.windowName !== 'ask'` 时直接返回，否则通过 `@lucky/ui-window` 的 `mountWindow` 在 `Suspense` 内以 fiber effect 挂载组件。

`src/ask.tsx` 包含 `AskWindow` 与 `MultiQuestionView`。`AskWindow` 读取 `shell.ask.bind()` 与 `ask:bind`，订阅 `onAskRequest`，用 `AskAnyRequestSchema` 校验载荷（非法载荷记录日志后忽略），在 `ask:cancel` 或 `closeOnEsc` 为真时按 Escape 发送 `{ answers: [] }`，并用 `settled` ref 防止重复回复；每次请求递增 `reqId` 作为视图 key，使复用的预热窗口清除草稿。标题栏显示由首个问题文本稳定哈希得到的 `Q. № NNN`，等待时显示空闲标题；等待状态显示 `§` 符号与本地化文案。

`MultiQuestionView` 以 `id ?? question` 为键保存每题 `{ selected, custom }` 草稿。选项使用不超过 `maxRomanOptions` 的罗马数字；末尾的 `(recommended)` 或 `(推荐)` 标记会被拆出为徽章而不改变答案标签。单选点击替换选择并跳到下一个未答题，若请求只有一个非多选问题则立即提交（此时不显示提交标签与底栏）；多选点击切换标签。自由文本字段始终存在，回车提交单选答案或多选进入下一题。提交标签汇总答案解析并在全部问题答完前禁止提交；`submit` 编码单选自定义答案时清空 `selected`，多选则两者都保留。`src/locales.ts` 以 `zh` 与 `en` 消息注册 `ask` 命名空间。

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 插件入口：Ask 文档判定与窗口挂载 |
| [`src/ask.tsx`](src/ask.tsx) | `AskWindow`、`MultiQuestionView`、请求绑定、回复编码与编号戳 |
| [`src/locales.ts`](src/locales.ts) | `ask` 语言命名空间 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [contracts 包](../contracts/README.zh.md) —— `AskRequestSchema`、`AskReplySchema`、`ASK_DEFAULTS` 与 `mergeAskConfig`。
- [ui-window-approval 包](../ui-window-approval/README.zh.md) —— 同级的工具审批中断窗口。
- [ui-window 包](../ui-window/README.zh.md) —— `WindowShell`、`mountWindow` 与控制台样式表。
- [client-runtime 包](../runtime/README.zh.md) —— 外壳宿主桥、i18n store 与 ask 通道。

-----

<a id="model-experience"></a>
## 模型体验

无，本包不贡献模型上下文。

#### KV 缓存影响

无；本窗口只渲染用户提问提示，从不触碰模型请求或提示文本。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明何时需要特别留意 Ask 窗口。它们是当前约束，不是待办事项清单。

- 窗口依赖桌面外壳的 `shell.ask.bind()`、`open()` 与 `close()`；在普通浏览器标签页中它会停留在等待占位，收不到问题。
- 请求校验把提问限制在 1–4 个问题、每题最多 8 个选项；不符合 `AskAnyRequestSchema` 的请求会被拒绝并记录日志，窗口保持等待。
- 插件以默认配置挂载 `AskWindow`；组件的 `configOverride` 属性目前尚未接入 persona 或插件设置。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
