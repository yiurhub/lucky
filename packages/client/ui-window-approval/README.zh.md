---
description: "Approval 窗口的客户端插件：用于工具调用人工决策的弹窗，提供结构化参数、懒加载差异预览，以及拒绝 / 允许一次 / 允许始终裁决。"
kind: "package-reference"
---

# @lucky/ui-window-approval

[English](README.md) | 中文

## 概述

`@lucky/ui-window-approval` 提供 Approval 窗口：当 agent 的工具调用暂停等待人工决策时打开的独立弹窗。它显示工具名、可选的沙箱与 preset 标签、原因行、结构化参数行，并在请求携带差异时懒加载差异预览。用户可选择拒绝（Esc 或关闭窗口同样算拒绝）、允许一次或允许始终；裁决以 dsh 的 `allowed-once` / `rejected` 决策或 Lucky 持久化规则的 `allowed-always` 扩展发出。窗口从不自行关闭——回复送达后由桌面外壳关闭。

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

本包声明 `lucky.client`（`platform: "web"`，`windows: ["approval"]`），并导出 `./client` → `src/client.tsx`（插件）与 `./approval.js` → `src/approval.tsx`（窗口组件）。专门的 `approval.html` 入口（`apps/web/src/entries/approval.tsx`）应用主题，并在 `windowName = 'approval'` 下启动 `@lucky/ui-theme/client` 与本插件；插件只在该文档中挂载 `ApprovalWindow`。

运行时由桌面外壳调用 `shell.approval.open(token)` 打开窗口，并通过 `shell.approval.bind()` / `approval:bind` 外壳事件绑定请求 token。请求载荷遵循 `@lucky/contracts/approval-config.js` 的 `ApprovalRequestSchema`，经 `lucky:approval` BroadcastChannel 的 `onApprovalRequest` 到达；裁决通过 `approvalReply(token, { behavior, option })` 发出，随后调用 `shell.approval.close()`。内容尺寸调整走 `shell.approval.resize(w, h)`。`APPROVAL_DEFAULTS` 定义 460×540 最小尺寸、无边框、`modal-panel` 置顶的窗口。没有用户配置。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 懒加载 `ApprovalWindow` 与 `@lucky/ui-window/style-console.css`；`apply(ctx)` 在 `ctx.windowName !== 'approval'` 时直接返回，否则通过 `@lucky/ui-window` 的 `mountWindow` 在 `Suspense` 内以 fiber effect 挂载组件。

`src/approval.tsx` 负责决策流程。绑定后它订阅 `onApprovalRequest`，并用 `ApprovalRequestSchema.safeParse` 校验每个载荷（非法载荷记录日志后丢弃）。Escape 与窗口关闭按钮均触发拒绝；不存在回车批准快捷键。`decide()` 由 `settled` ref 防重入，添加 `is-closing` 退场类，等待 170 ms，发送回复，再调用 `shell.approval.close()`：拒绝发送 `{ behavior: 'deny', option: 'rejected' }`，允许一次发送 `{ behavior: 'allow', option: 'allowed-once' }`，允许始终发送 `{ behavior: 'allow', option: 'allowed-always' }`。`approval:cancel` 外壳事件同样触发拒绝；下一个请求到达时在 layout effect 中移除 `is-closing`。

参数经 `ArgsView` / `ArgRow` 渲染：多行或较长字符串变为可折叠的 `CodeBlock`（10 行或 700 字符后截断，带“显示全部”切换），字符串数组渲染为标签并在 16 项后截断，布尔值渲染为开关，对象递归到深度 2 后回退为 JSON，存在差异时隐藏参数。`src/approval-diff.tsx` 是懒加载分块，渲染文件行、`+`/`−` 统计以及由 `parseDiff`（`@lucky/ui-components/diff.js`）和 `DiffCard`（`@lucky/ui-settings-sessions/sessions/diff-viewer.js`）驱动的并排延迟差异卡片。尺寸每个请求只计算一次：宽度取最宽 `.d2h-code-side-line` × 2 + 180，并限制在 460、`screen.availWidth` 的 90% 与 1440 px 之间；高度为标题栏 + 滚动主体 + 底栏 + 28 px；无差异请求在下一帧完成适配，有差异请求等待 `DiffCard` 的 `onReady` 后重新适配。`src/locales.ts` 以 `zh` 与 `en` 消息注册 `approval` 命名空间。

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 插件入口：Approval 文档判定与窗口挂载 |
| [`src/approval.tsx`](src/approval.tsx) | 请求绑定、参数渲染、裁决流程与自动适配 |
| [`src/approval-diff.tsx`](src/approval-diff.tsx) | 懒加载差异预览分块 |
| [`src/locales.ts`](src/locales.ts) | `approval` 语言命名空间 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [contracts 包](../contracts/README.zh.md) —— `ApprovalRequestSchema`、`ApprovalReplySchema` 与 `APPROVAL_DEFAULTS`。
- [ui-window-ask 包](../ui-window-ask/README.zh.md) —— 同级的提问中断窗口。
- [ui-window 包](../ui-window/README.zh.md) —— `WindowShell`、`mountWindow` 与控制台样式表。
- [ui-settings-sessions 包](../ui-settings-sessions/README.zh.md) —— 差异预览使用的 `DiffCard` 查看器。

-----

<a id="model-experience"></a>
## 模型体验

无，本包不贡献模型上下文。

#### KV 缓存影响

无；本窗口只渲染工具调用的审批提示，从不触碰模型请求或提示文本。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明何时需要特别留意 Approval 窗口。它们是当前约束，不是待办事项清单。

- 没有桌面外壳（`shell.approval.bind()` 不可用）时，窗口不绑定 token，并一直停留在等待占位。
- 布局每个请求只适配一次，并在延迟差异绘制完成后重新适配一次；窗口从 460×540 的最小尺寸开始，宽度上限为可用屏幕的 90% 且不超过 1440 px，因此更宽的差异会滚动而不是继续加宽。
- 裁决集合固定为拒绝、允许一次与 Lucky 持久化规则的允许始终（dsh 本身没有允许始终结果）；关闭窗口或按 Escape 始终算作拒绝。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
