---
description: "@lucky/gateway 的 dsh 适配器 —— 把引擎中立的消息网关绑定到 lucky 后端的回合、会话日志、凭据与 dsh 审批/提问瀑布，并发布控制台读取的 `gateway` ctx 服务。"
kind: "package-reference"
---

# @lucky/dsh-gateway

[English](README.md) | 中文

## Summary

`@lucky/dsh-gateway` 是 lucky 消息网关的 dsh 侧。引擎 —— 平台适配器、入站分发、投递、流式、媒体、停泊机制、会话重置时钟与语音模式 —— 位于 [`@lucky/gateway`](../../packages/gateway/gateway/README.zh.md)，不导入任何 agent 引擎。本包提供 dsh 的那一半：驱动回合的 `GatewayHostPort`（经后端的 `agentBridge`，与聊天路由同一条接缝）、经 `ctx.sessionQuery` 读取绑定会话的最后事件、经 `ctx.credentials` 解析与存储凭据，以及前置在 dsh `approval/request` 与 `user-questions/request` 瀑布上的监听器，把问题送进 gateway 回合发起的聊天。它把引擎发布为后端 API 路由读取的 `gateway` ctx 服务，并在 `~/.lucky/gateway.json` 存在时启动引擎。

## Table of Contents

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者注记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

bundle patch 声明该行（`lucky-gateway` → `@lucky/dsh-gateway`）；本包绑定它挂载的引擎。`apply()` 立即发布 `gateway` 服务，并在凭据提供方就绪（`ctx.inject(['credentials'])`）且 `~/.lucky/gateway.json` 存在后启动引擎：每个启用的实例在后台连接，因此慢的或坏掉的平台不会拖住别的东西。销毁时返回引擎关闭 Promise，因此 Cordis 与 HMR 会等每个适配器关闭后再替换该行，仍在途的连接也会被丢弃而不是发布。

### dsh 端口

| 端口 | dsh 来源 |
|---|---|
| `createSession()` | `agentBridge.createSession` —— dsh 的会话控制器铸造实例绑定的 id |
| `turn(sessionId, text, opts)` | `agentBridge.turn` —— 驱动 `invoke`，聊天路由自己的回合接缝；权限保持会话的 dsh 预设，`chat: false` 让它留在 lucky 的窗口面之外 |
| `lastActivity(sessionId)` | `ctx.sessionQuery.readSession(SessionId(...))` —— 日志最后事件时间，否则 `createdAt`；查询引擎缺失或日志不可读时返回 null（并记日志） |
| `resolveCredential(ref)` / `describeCredential(ref)` | `ctx.credentials.resolve` / `.describe` |
| `setCredential(ref, value)` | `setStoredCredential`（`@lucky/dsh-core/credentials.js`）—— 与控制台路由相同的持久写入 |

桥接按消息解析：本插件先于后端注册桥接生效。

### 停泊中继

`parks.ts` 在 dsh 的 `approval/request` 与 `user-questions/request` 瀑布上**前置**注册两个应答器，因为 dsh 的 api-remotes 转发器先于所有 bundle 插件组合，否则会把只有聊天的停泊抢给一个没人看的窗口。提示渲染、回复语法、每实例一个停泊的保持与截止时间都是引擎的；本文件加上 dsh 规则层（`matchPermissionPattern` / `rememberApproval` —— 窗口自己的裁决所用的同一匹配器与规则库），并在每条送不到的路径上下放。传输已断的 gateway 回合会被直接拒绝而不是下放 —— dsh 卡片同样没人看。

### 服务暴露什么

`gateway` ctx 服务就是契约里的 `AgentGatewayService`：`status`、`logs`、`config`、`updateConfig`、`reconnect`、`setSessionBinding`、`credentialRef`、`credentialValue`、`setCredential`、`send`、`resetSession`、`handleWebhook`、`handleFeishu`、`turnTargetOf`、`voiceTargetOf`、`voiceModeOf`、`setVoiceMode`、`voiceChannelJoin`、`voiceChannelLeave` 与 `voiceChannelInfo`。只有 dsh 宿主启动后才能访问；provider RPC 命名空间 `gateway.*` 与入站 HTTP 路由（`/hooks/webhook/*`、`/hooks/feishu/webhook`）委托给它。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

### 设计理念

- **引擎是引擎中立的，本包是接缝。** `packages/gateway/gateway` 下没有任何文件导入 `@deepseek-ai/*`。所有 dsh 形状的东西 —— ctx 服务、瀑布、凭据写入、会话日志读取 —— 都在这里，因此另一个 agent 集成可以绑定同一个引擎而不必改它。
- **每进程一个引擎。** 引擎的适配器注册表、指标与定时器是模块状态；`createGateway(host)` 在每次（重）启动时替换端口并返回服务面，因此宿主重启会重建 dsh 绑定，而引擎状态照旧延续。
- **快照属于引擎。** `status` 与 `logs` 读取引擎自己的表与日志环；插件不留副本。

### 源文件地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `name` / `Config` / `apply`；dsh 的 `GatewayHostPort`；`gateway` 服务委托；启动门与销毁 |
| [`src/parks.ts`](src/parks.ts) | 引擎停泊机制之上的两个前置 dsh 瀑布应答器 |

引擎及其完整源文件地图见 [`@lucky/gateway`](../../packages/gateway/gateway/README.zh.md)。
</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`packages/gateway/gateway/README.zh.md`](../../packages/gateway/gateway/README.zh.md) —— 引擎、宿主端口、配置与平台适配器。
- [`packages/dsh/core/src/gateway-bridge.ts`](../../packages/dsh/core/src/gateway-bridge.ts) —— `agentBridge`：本适配器端口调用的会话创建与回合驱动。
- [`packages/api/server/src/routes/org/gateway.ts`](../../packages/api/server/src/routes/org/gateway.ts) —— 委托给服务的入站 webhook/飞书挂载；控制台 `gateway.*` RPC 处理器在 [`packages/api/server/src/rpc/org.ts`](../../packages/api/server/src/rpc/org.ts)。
- [`packages/permissions/permissions/src/match.ts`](../../packages/permissions/permissions/src/match.ts) —— 中继在询问人类之前咨询的 `matchPermissionPattern` / `rememberApproval`。

-----

<a id="model-experience"></a>
## 模型体验

本包不贡献任何提示词段落、不注册任何工具。模型看到 gateway 对话的方式与任何回合相同：入站文本及其附件块，以及 agent 自己的停泊裁决。引擎 README 完整记录了媒体与停泊模型。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制属于引擎；适配器另加一条。

- **消息到达时桥接必须已存在** —— 后端尚未提供 `agentBridge` 时到达某实例的消息会让回合失败（`agent bridge unavailable`）；插件先于桥接注册生效，因此端口按消息解析而不是缓存。
- **宿主重启会销毁服务** —— 旧的 `gateway` 服务属于被销毁的树；下一棵树重新发布并重跑启动门。间隙中的请求看到宿主未就绪。
- **引擎记录的所有限制** —— 按实例（不按聊天）的对话、每实例同时一个停泊、自动重连静默、流式取决于平台、发送者准入可选开启、语音出站仅限 Discord。见 [`@lucky/gateway` 的限制](../../packages/gateway/gateway/README.zh.md#known-limitations-and-deferred-work)。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>供维护者参考的工作上下文 —— 点击展开</summary>

停泊应答器必须保持前置，且每条送不到的路径都要 `next()` —— 否则会悄悄抢走不属于它的停泊。`gateway` 服务名是后端唯一的句柄；引擎包名（`@lucky/gateway`）与插件包名（`@lucky/dsh-gateway`）是两个独立包，互不重导出对方的插件行。引擎的模块状态是进程级、随启动存续的，因此 dsh 宿主重启只重新绑定端口并重跑 `initGateway`，不重建状态。
</details>
