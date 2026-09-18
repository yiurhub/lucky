---
description: "lucky 后端面向 agent 的表面 —— 回合入口、在跑的 agent 注册表、模式偏好、聊天 wire 帧与子 agent 派发 —— 供维护者把路由、bootstrap 与工具接到 dsh 原生 agent 驱动上。"
kind: "package-reference"
---

# @lucky/agent

[English](README.md) | 中文

## 概要

当某个模块需要与 agent 打交道却又不该自己拥有一个 agent 时，用 `@lucky/agent`。它提供所有聊天与网关调用都会走的回合入口，每个面向 agent 的路由都会读的在跑 agent 注册表，持久化的模式偏好，`POST /api/v1/chat` 流式输出的 wire 帧，中断的回合恢复时使用的 park 裁决词汇，以及子 agent 派发原语（peer、nested、background）。它自己不拥有循环、不拥有引擎：回合跑在 dsh 原生 agent 驱动上，因此它导出的东西大多要么是那个驱动的再导出，要么是围绕它无循环的核心。它自己不启动 dsh 宿主、不存储会话数据、也不做权限门禁 —— 那些分别属于 `@lucky/dsh-core`、`@lucky/session` 和 dsh 本身。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

从路由、bootstrap 与工具里按包名引入。后端的 chat、agents、health、OpenAI 兼容与 capability 路由读取注册表并调用 `invoke`；bootstrap 注册 `main` agent 并还原模式；子 agent 工具经由它派发；桌面为它的 agent 列表引入 `AgentListItem` 与 `AgentStatus`，让两侧保持字段兼容，而不是各自维护镜像类型。

### 何时选择它

需要 agent 的*表面*时用它：发起一个回合、列出或寻址 agent、读取模式、发出或消费一个聊天帧。需要驱动本身时改用 `@lucky/dsh-core` —— 宿主启动与就绪、重启监督、firehose、会话读模型。需要会话日志及其元数据时改用 `@lucky/session`。

### agent 给你什么

- **回合入口。** `invoke(prompt, opts)` 以 `string` 返回助手文本；当调用方要求流式时返回 `AsyncGenerator<IResponseMessage>`。`InvokeOptions` 携带 `sessionId`、`streaming` 位、`unattended`（会话的审批策略变为 `never`，因此网关/技能/子 agent 的回合永远不会停在一个没人能回答的审批上）、`chat`（该回合的 park 是否属于 lucky 的交互表面；默认取 `!unattended`）、`signal`、`cwd`、用于无头场景的 `system` 前缀、经 dsh 附件仓准入的 `images`，以及释放已 park 回合的 `resume`/`continue` 组合。`ensureDshAgent(sid, opts)` 建立（恢复，否则创建）该会话的原生 agent；`resolvePark(sid, verdict)` 解决一个已 park 的回合并返回当时是否有等待者；`isChatDrivenSession(sid)` 区分两种 park 去处。
- **就绪状态。** `isAgentInitialized()` 与 `agentReady()` 就是 `@lucky/dsh-core` 的 `isDshHostReady()` 那个就绪标志，`startDshHost` 也原样再导出。`initAgent()` 是一个可 await 的空操作：调用方保留首回合前的初始化步骤，但原生驱动只需要 dsh 宿主，而宿主由 `dsh` 启动阶段拉起。
- **注册表。** 一个以名字为键的模块级在跑 agent 映射：`registerAgent`、`unregisterAgent`、`getAgent`、`listAgents`、`setAgentStatus`、`setAgentSummary`、`setPendingApproval`、`queueCommand`、`consumeCommand`、`touchAgent` 与 `findAgentBySession`。`listAgents()` 就是 `GET /api/v1/agents` 的 wire 顺序：`main` 固定在 0 行，其余按最近活跃排序。`AgentListItem` 是该路由的行，`AgentRecord` 是它背后的运行时记录。
- **模式偏好。** `getModeSnapshot`、`setMode`、`cycleMode`、`subscribeMode`、`hydrateMode` 以及 `AgentMode` 联合类型（`default`、`plan`、`accept-edits`、`bypass-permissions`）。shift+tab 循环走 `default → accept-edits → bypass-permissions`；`plan` 由它自己的命令设置，不在循环里。`DEFAULT_SESSION`（`"main"`）也在这里。
- **wire 契约。** `IResponseMessage` 及其 `data` 承载的载荷类型：`ContentData`、`ThinkingData`、`ThoughtData`、`IAskQuestion`、`IConfirmation`、`ToolGroupItem`/`ToolGroupItemStatus`、`PlanEntry`、`AcpTerminalOutputContent`、`FinishUsage`、`TipsData`、`AgentStatusData`。
- **审批评估。** `evaluateToolApproval` 从 `@lucky/permissions` 再导出；拥有并使用它的是 permissions 包。
- **派发**，位于显式子路径 `@lucky/agent/dispatch.js`（不在桶里）：`runPeerDispatch`、`runNestedTask`、`runAgentBackground`、`seedForkSession`、`dispatch` 对象，以及 worktree 辅助函数 `resolveGitRoot` / `createAgentWorktree` / `removeAgentWorktree`。

`AgentRecord` 有若干字段是某个持久字段的运行时投影。注册表持有取值，存储拥有它：

| 字段 | 持久归属 |
|---|---|
| `type`、`cli`、`group`、`pinned`、`pinOrder`、`sortOrder` | `config.json` 的 `sessionMeta` 映射 |
| `customTitle` | 一条 dsh `session/title` 日志事件 |
| `description`、`status`、`summary`、`pendingApproval`、`pendingCommand`、`parentName`、`isFork`、时间戳 | 仅运行时 —— 注册表映射 |

### 可观察的成功与失败

未注册的名字从不抛错：`setAgentStatus`、`setAgentSummary`、`setPendingApproval` 与 `touchAgent` 是空操作，`queueCommand` 返回 `false`，没有排队内容时 `consumeCommand` 返回 `undefined`。`consumeCommand` 读取时即清空槽位，所以命令只投递一次。派发从不把拒绝抛给调用方：peer 失败以 `[@name error] …` 的形式回到拼接后的答案里，nested 任务返回一个 kind 判别值（`done`；答案包含 `[needs input: …]` 时为 `needsInput`；调用方的 signal 已中止时为 `stopped`；否则 `error`），后台运行立即返回任务 id，并在结束时把结果注入父会话。会话没有 park 时 `resolvePark` 返回 `false`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节说明这个表面是如何接起来的；可观察的契约见 [使用本包](#use-this-package)。

### 设计理念

本包是 lucky 自有 agent 循环随 dsh 集成被移除后剩下的兼容层。这里只有两种形状的模块，别无其他：对 dsh 驱动的薄再导出（`invoke`、`ensureDshAgent`、`resolvePark`、`isChatDrivenSession`、`startDshHost`），以及从来不需要循环的无循环状态（注册表、模式偏好、wire 契约、park 词汇）。注册表是模块级映射而不是服务，因为它的读者 —— 路由、bootstrap、派发 —— 都活在同一个进程里，且都不需要被插件触达。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 桶模块：驱动再导出、就绪别名、`initAgent` 空操作、`agentReady`、`evaluateToolApproval`，以及对下面四个核心模块的 `export *` |
| [`src/registry.ts`](src/registry.ts) | 在跑 agent 注册表：`AgentRecord`、`AgentListItem`、`PendingApprovalWire`、各个变更函数与 wire 顺序 |
| [`src/state.ts`](src/state.ts) | `DEFAULT_SESSION` 与 `AgentMode` 联合类型 |
| [`src/mode-store.ts`](src/mode-store.ts) | 进程级模式取值、其订阅、shift+tab 循环，以及向权限存储的持久化 |
| [`src/wire.ts`](src/wire.ts) | `IResponseMessage` 信封及其 `data` 承载的全部载荷类型 |
| [`src/query/types.ts`](src/query/types.ts) | `ResumeValue` —— 交互层把 dsh 结果映射到的 park 裁决词汇 |
| [`src/dispatch.ts`](src/dispatch.ts) | 子 agent 派发器：peer、nested、background 三种运行，fork 播种，以及 git worktree 辅助函数 |

### 派发

每种派发都是同一个原语：子会话的原生 agent 把提示词当作一个无人值守的 followup 回合，抽干后的助手文本返回。不同之处在于会话与返回形状 —— peer 派发让每个被点名 agent 在**自己的**会话里跑，并按注册顺序拼接 `[@name replied]` 块；nested 任务在一个**全新子**会话里跑并阻塞等待其答案；后台运行即发即忘，结束时把结果作为注入的用户消息写进父会话。fork 播种在父级 `cwd` 上创建一个新会话（默认 persona，不复制历史）；worktree 辅助函数就是对操作系统临时目录执行普通的 `git worktree`。

### 模式

`mode-store` 持有一个进程级取值，变更时通知订阅者，并把每次变更经由 `@lucky/permissions` 的存储写出，使翻转能挺过重启；`hydrateMode()` 在权限存储初始化后于启动时还原它。这个取值是偏好：真正给回合设门禁的是 dsh 的权限预设，因此 `bypass-permissions` 仍会在 `ask` 与 `exit_plan_mode` 上停住 —— 它们是工具内部的打断，不是审批门禁。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

表面不够用时读这些：

- [dsh-core 包](../../dsh/core/README.md) —— 本表面所包裹的驱动：宿主启动、firehose 与会话读模型。
- [tools 包](../tools/README.md) —— 被派发的工具所依据的工具契约。
- [core 域地图](../README.md) —— core 域持有什么，以及它留给 dsh 的东西。
- [session 包](../../session/session/README.md) —— 本包寻址的每个 `sessionId` 背后的会话日志。
- [Monorepo 指南](../../../CLAUDE.md) —— 启动阶段、dsh 宿主，以及本表面包裹的流水线。

-----

<a id="model-experience"></a>
## 模型体验

两处间接影响，都由派发而非驱动拥有。排队的命令会在子 agent 的下一个回合边界被前置到它的下一条提示词里；结束的后台运行会以一条点名 agent 与任务 id 的用户角色消息注入父会话。这里的其余一切 —— 注册表、模式、wire 帧 —— 都是模型看不到的客户端与进程状态。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了该表面何时不合适。它们是本包当前的约束，不是任务清单。

- **注册表是进程内内存** —— 这里不持久化任何记录；重启会丢失全部运行时字段，只有持久归属为 `config.json` 的 `sessionMeta` 或 `session/title` 事件的字段，才能由各自的读者重建。
- **`initAgent()` 什么都不做** —— 它作为可 await 的一步保留给按已移除的循环编写的调用方；原生驱动只需要 dsh 宿主，而宿主由 `dsh` 启动阶段拉起。
- **peer 派发是拼接而非流式** —— 目标并发运行，调用方等待全部完成，所以一个慢 peer 会拖慢整个答案；一个失败的 peer 只以自己的错误行缩短拼接结果。
- **nested 与 fork 子级不共享历史** —— nested 任务在全新子会话里开始，fork 播种不复制任何转录：子级在父级 `cwd` 上、以默认 persona 创建，而指代源会话的参数被刻意弃用。`[needs input: …]` 约定是按模式从答案文本中解析出来的。
- **后台运行是尽力而为** —— 任务映射在内存里，运行内部的失败被捕获进注入文本而不是上报，cleanup 回调的错误被吞掉。
- **模式是偏好，不是门禁** —— `setMode` 写的是 UI 与下一次读取看到的东西；给回合设门禁的权威是 dsh 施加的权限预设，而 shift+tab 循环永远到不了 `plan`。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

这个模块的存在，是为了让移除循环这件事不必重写每一个调用方：它保留旧名字（`invoke`、`initAgent`、`isAgentInitialized`），而底下的驱动是 dsh 的。待解的问题是这些别名还要活多久 —— 一旦没有调用方引入 `initAgent` 或就绪别名，两者都是纯负担；但兼容表面也正是驱动可替换的原因。派发是第二个待解问题：它是协调器的继任者，带着两处有据可查的降级（nested 运行不共享父级历史，fork 不复制转录），目前还没有任何东西决定这两者是否该恢复。

</details>
