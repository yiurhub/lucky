---
description: "引擎中立的会话表面 —— 共用的数据形状与 schema、token 计数器、工作目录解析、按会话键控的绑定清理辅助，以及活动会话指针。"
kind: "package-reference"
---

# @lucky/session

[English](README.md) | 中文

## 概要

凡是模块需要共用的会话词汇或本包的纯辅助函数，都用 `@lucky/session`。它提供每棵树都直接引入、不再各自维护镜像的契约 —— zod 的 `SessionConfig` schema、面向渲染器的 `SessionMessage` / `SessionListItem` / `MessagePage` / `SessionStats` / `SessionViews` 形状，以及 dsh 的轨迹种类词汇表 —— 外加 BPE token 计数器、工作目录解析器、按会话键控的 `config.json` 绑定清理辅助，以及进程级活动会话指针。它自己没有任何存储，也不暴露任何 HTTP 表面：会话日志及其生命周期门面（创建、读取、列出、打补丁、删除、重置、会话记录、统计）住在已接入的 agent 适配器里 —— dsh 对应 `@lucky/dsh-core` —— 并且只通过 `AgentSessionConsoleService` 契约抵达 lucky。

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

从会话与聊天路由、bootstrap、persona 服务、dsh 驱动与客户端 runtime 里按包名引入。桶模块导出整个表面；子路径引入（`@lucky/session/cwd.js`、`@lucky/session/bindings.js`）直达某个模块。

### 何时选择它

需要共用形状、token 计数、cwd 校验、绑定映射清理或活动会话指针时用它。不要用它碰会话日志：会话持久化、活动会话存储、会话记录与统计都是 agent 适配器的 —— 通过 `AgentSessionConsoleService` 契约读写它们（dsh 由 `@lucky/dsh-core` 实现）。

### session 给你什么

- **契约。** `SessionConfigSchema` / `SessionConfig`、`SessionMessage`、`SessionAttachment`、`SessionStats`、`SessionViews`、`ContextPressureProjection`、`TrajectoryKind`、`MessagePage`、`SessionListItem` 与 `estimateTokens`。
- **Token 计数。** `countTokens` 与 `token.js` 上 gpt-tokenizer 自带的 `gptCountTokens`。
- **工作目录。** `resolveSessionCwd(input)` 解析会话固定目录的路径，目录不存在时回答 `undefined`。
- **绑定清理。** `pruneSessionKeys(map, keep)` 与 `forgetMissingSessions(live)` 从 `config.json` 的映射里丢掉已不存在会话的条目；空的 keep 集合会被拒绝，好让一次失败的读取无法抹掉整张映射。
- **活动会话指针。** `setActiveSession(id)` 与 `getActiveSessionId()` —— 一个模块级单例，会话路由翻转它，好让可选的会话 id 默认落到用户最后所在的会话。

持久的会话字段属于 agent 适配器与 `config.json`，不属于本包：`id`/`createdAt`/`cwd` 在 dsh 会话日志头部，`title` 在 `session/title` 日志事件里，`model`/`effort` 在日志的选择记录里，绑定的 persona 在 `config.json` 的 `personas` 映射里。

### 可观察的成功与失败

`resolveSessionCwd` 对不存在或非目录的路径回答 `undefined`；`forgetMissingSessions` 从不抛错（失败时记日志并返回 `0`），并拒绝空的 live id 列表。活动会话指针在某个会话路由绑定之前初始为 `null`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节说明辅助函数的布局；可观察的契约见 [使用本包](#use-this-package)。

### 设计理念

本包是纯数据与小辅助函数。这里没有任何东西引入 dsh 宿主或触碰会话日志，因此宿主下线时引入本包不付出代价。清理辅助只在发现滞留绑定时，才经由 `@lucky/settings/store.js` 读写 `config.json`。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 桶模块：契约、token、cwd、绑定清理与活动指针导出 |
| [`src/types.ts`](src/types.ts) | 共用的数据契约：`SessionConfigSchema`、面向渲染器的消息/列表/统计形状与 `estimateTokens` |
| [`src/token.ts`](src/token.ts) | BPE token 计数，外加 gpt-tokenizer 感知消息结构的计数器 |
| [`src/cwd.ts`](src/cwd.ts) | `resolveSessionCwd` —— 会话固定目录所用的工作目录解析器 |
| [`src/bindings.ts`](src/bindings.ts) | `pruneSessionKeys` 与 `forgetMissingSessions` —— 按会话键控的 `config.json` 清理 |
| [`src/active.ts`](src/active.ts) | 进程级的活动会话指针 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

辅助函数不够用时读这些：

- [session 域地图](../README.md) —— 本包所属的家族。
- [dsh-core 包](../../dsh/core/README.md) —— 为 dsh 掌管会话日志门面、读模型与统计的引擎适配器。
- [agent contract 包](../../agent/contract/README.md) —— 控制台路由读取的 `AgentSessionConsoleService` seam。
- [Monorepo 指南](../../../CLAUDE.md) —— 磁盘布局，包括哪些存储在 dsh home 下、哪些在 `~/.lucky/` 下。

-----

<a id="model-experience"></a>
## 模型体验

无 —— 没有提示词表面。这里的形状描述的是控制台与会话面板渲染什么；一个回合收到的提示词由 dsh 侧的插件组装。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了本包何时需要特别小心。它们是本包当前的约束，不是任务清单。

- **没有生命周期门面** —— 创建/读取/列出/打补丁/删除、会话记录与统计都在 agent 适配器的 `AgentSessionConsoleService` 背后（dsh 对应 `@lucky/dsh-core`）；本包只带共用的形状与辅助函数。
- **绑定清理需要真实的 keep 集合** —— `forgetMissingSessions` 与 `pruneSessionKeys` 是显式清理；空的 keep 集合会被刻意拒绝。
- **活动指针是进程状态** —— 每次后端启动都会重置为 `null`，直到某个会话路由绑定它。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

保持本包的依赖轻量：后端与浏览器侧代码都引入它，因此这里不能触及 dsh 宿主、`node:fs` 或任何 Node 专属依赖。dsh 专属的读写属于 `@lucky/dsh-core`。

</details>
