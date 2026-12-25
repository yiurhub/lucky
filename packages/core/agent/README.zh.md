---
description: "lucky 后端面向 agent 的表面 —— 回合入口、在跑的对话注册表与聊天 wire 帧 —— 供维护者把 RPC 处理器与 bootstrap 接到 dsh 原生 agent 驱动上。"
kind: "package-reference"
---

# @lucky/agent

[English](README.md) | 中文

## 概要

当某个模块需要与 agent 打交道却又不该自己拥有一个 agent 时，用 `@lucky/agent`。它提供所有聊天与网关调用都会走的回合入口，每个面向 agent 的读取都会用的在跑对话注册表，以及 `chat.send` RPC 经 `/api/events` WebSocket 发布的 wire 帧。它自己不拥有循环、不拥有引擎：回合跑在 dsh 原生 agent 驱动上，因此它导出的东西大多要么是那个驱动的再导出，要么是围绕它无循环的核心。它自己不启动 dsh 宿主、不存储会话数据、也不做权限门禁 —— 那些分别属于 `@lucky/dsh-core`、`@lucky/session` 和 dsh 本身。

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

从处理器、bootstrap 与工具里按包名引入。后端的 `chat.send` RPC 调用 `invoke`，`agents.list` RPC 读取注册表，health 路由读取就绪状态对，capability RPC 处理器触达 `ensureAgent`；bootstrap 注册 `main` agent；客户端 runtime 为 agent 列表引入 `AgentListItem` 与 `AgentStatus`，让两侧保持字段兼容，而不是各自维护镜像类型。

### 何时选择它

需要 agent 的*表面*时用它：发起一个回合、列出或寻址 agent、发出或消费一个聊天帧。需要驱动本身时改用 `@lucky/dsh-core` —— 宿主启动与就绪、重启监督、firehose、会话读模型。需要会话日志及其元数据时改用 `@lucky/session`。

### agent 给你什么

- **回合入口。** `invoke(prompt, opts)` 以 `string` 返回助手文本；当调用方要求流式时返回 `AsyncGenerator<IResponseMessage>`。`InvokeOptions` 携带 `sessionId`、`streaming` 位、`unattended`（会话的审批策略变为 `never`，因此网关/技能/子 agent 的回合永远不会停在一个没人能回答的审批上）、`chat`（该回合的 park 是否属于 lucky 的交互表面；默认取 `!unattended`）、`signal`、`cwd`、用于无头场景的 `system` 前缀、经 dsh 附件仓准入的 `images`，以及释放已 park 回合的 `resume`/`continue` 组合。`ensureAgent(sid, opts)` 建立（恢复，否则创建）该会话的原生 agent；`resolvePark(sid, verdict)` 解决一个已 park 的回合并返回当时是否有等待者；`isChatDrivenSession(sid)` 区分两种 park 去处。
- **就绪状态。** `isAgentInitialized()` 与 `agentReady()` 就是 `@lucky/dsh-core` 的 `isDshHostReady()` 那个就绪标志，`startDshHost` 也原样再导出。`initAgent()` 是一个可 await 的空操作：调用方保留首回合前的初始化步骤，但原生驱动只需要 dsh 宿主，而宿主由 `dsh` 启动阶段拉起。
- **注册表。** 一个以名字为键的模块级在跑 agent 映射：`registerAgent`、`unregisterAgent`、`getAgent` 与 `listAgents`。`listAgents()` 就是 `agents.list` RPC 的 wire 顺序：`main` 固定在 0 行，其余按最近活跃排序。`AgentListItem` 是该方法的行，`AgentRecord` 是它背后的运行时记录。
- **wire 契约。** `IResponseMessage` 及其 `data` 承载的载荷类型：`ContentData`、`ThinkingData`、`ThoughtData`、`IAskQuestion`、`IConfirmation`、`ToolGroupItem`/`ToolGroupItemStatus`、`PlanEntry`、`AcpTerminalOutputContent`、`FinishUsage`、`TipsData`、`AgentStatusData` —— 以及 `frameText(data)`，`content` 帧的正文抽取：裸字符串、`{content}`，或 dsh 的 part 列表（其中只有 text 块是正文，reasoning 与工具块各归其表面）。

注册表持有活跃对话记录；`customTitle` 镜像 dsh 的 `session/title` 日志事件，`description`、`status`、`parentName` 与时间戳则仅存于运行时。

### 可观察的成功与失败

未注册的名字从不抛错：`getAgent` 返回 `undefined`，`listAgents` 直接略过它。会话没有 park 时 `resolvePark` 返回 `false`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节说明这个表面是如何接起来的；可观察的契约见 [使用本包](#use-this-package)。

### 设计理念

本包是 lucky 自有 agent 循环随 dsh 集成被移除后剩下的兼容层。这里只有两种形状的模块，别无其他：对 dsh 驱动的薄再导出（`invoke`、`ensureAgent`、`resolvePark`、`isChatDrivenSession`、`startDshHost`），以及从来不需要循环的无循环状态（注册表、wire 契约）。注册表是模块级映射而不是服务，因为它的读者 —— RPC 处理器与 bootstrap —— 都活在同一个进程里，且都不需要被插件触达。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 桶模块：驱动再导出、就绪别名、`initAgent` 空操作、`agentReady`、`evaluateToolApproval`，以及对下面三个核心模块的 `export *` |
| [`src/registry.ts`](src/registry.ts) | 在跑 agent 注册表：`AgentRecord`、`AgentListItem`、各个变更函数与 wire 顺序 |
| [`src/state.ts`](src/state.ts) | `DEFAULT_SESSION` |
| [`src/wire.ts`](src/wire.ts) | `IResponseMessage` 信封、`data` 承载的全部载荷类型，以及 `frameText`（content 帧的正文抽取） |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

表面不够用时读这些：

- [dsh-core 包](../../dsh/core/README.md) —— 本表面所包裹的驱动：宿主启动、firehose 与会话读模型。
- [core 域地图](../README.md) —— core 域持有什么，以及它留给 dsh 的东西。
- [session 包](../../session/session/README.md) —— 本包寻址的每个 `sessionId` 背后的会话日志。
- [Monorepo 指南](../../../CLAUDE.md) —— 启动阶段、dsh 宿主，以及本表面包裹的流水线。

-----

<a id="model-experience"></a>
## 模型体验

注册表与 wire 帧都是模型看不到的客户端与进程状态。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了该表面何时不合适。它们是本包当前的约束，不是任务清单。

- **注册表是进程内内存** —— 这里不持久化任何记录；重启会丢失全部运行时字段，只有持久归属为 `session/title` 事件的 `customTitle` 才能由读者重建。
- **`initAgent()` 什么都不做** —— 它作为可 await 的一步保留给按已移除的循环编写的调用方；原生驱动只需要 dsh 宿主，而宿主由 `dsh` 启动阶段拉起。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

这个模块的存在，是为了让移除循环这件事不必重写每一个调用方：它保留旧名字（`invoke`、`initAgent`、`isAgentInitialized`），而底下的驱动是 dsh 的。

</details>
