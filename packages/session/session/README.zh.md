---
description: "lucky 后端的会话表面 —— 基于 dsh 会话日志的生命周期、路由所服务的会话记录读取、聚合统计，以及 API 与桌面共用的会话数据契约与 token 计数。"
kind: "package-reference"
---

# @lucky/session

[English](README.md) | 中文

## 概要

凡是模块要读取或改动一段对话，都用 `@lucky/session`。它提供基于 dsh 会话日志的生命周期门面（创建、读取、列出、打补丁、删除、重置、标题、模型、effort、工作目录），会话路由与控制台所服务的会话记录读取，聚合统计与绑定模型的 effort 词汇表，以及每棵树都直接引入、不再各自维护镜像的纯数据契约：zod 的 `SessionConfig` schema、面向渲染器的 `SessionMessage` / `SessionListItem` / `MessagePage` 形状、dsh 的轨迹种类词汇表，以及 BPE token 计数器。它自己没有任何存储 —— 日志是 dsh 的、位于 dsh home 之下；日志承载不了的字段搭在 `config.json` 的映射里 —— 也不暴露任何 HTTP 表面。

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

从会话与聊天路由、bootstrap、persona 服务、dsh 驱动与客户端 runtime 里按包名引入。子路径引入（`@lucky/session/config.js`）直达某个模块；桶模块则导出面向路由的那一组。

### 何时选择它

模块需要某个会话的元数据、会话记录、统计或形状时用它。它不适合用来碰底层的日志：会话持久化、活动会话存储与模型选择机制都是 dsh 的，本包只经由它们自己的 API 去驱动。需要日志原始事件的消费者应该改读 `@lucky/dsh-core` 的读模型。

### session 给你什么

- **生命周期。** `createSession`（幂等 —— 重复创建返回既有配置、不覆盖 `createdAt`）、`getSession`、`getOrCreateSession`、`listSessions`、`patchSession`、`deleteSession(id, caller)`、`resetSession`、`setSessionTitle`、`setSessionModel`、`setSessionEffort`、`setSessionCwd` / `getSessionCwd` / `clearSessionCwd`、`isDeleted`，以及 `invalidateCacheFor`。`config.js` 上的 `splitModelId` 与 `resolveSessionCwd` 是消费方直接引入的两个辅助函数——dsh 驱动拆分模型 id，配置路由解析工作目录。
- **会话记录。** `loadFullMessages`（当前表面 —— 替换之后的视图）、`loadAllHistoricalMessages`（追加来源的转录，其用量挂在 assistant 行上，因此跨压缩保持不变）、`loadArchivedMessages` 与 `loadArchivedMessagePage`（按游标或锚点分页的窗口）、`sliceMessagePage`（共用的分页规则）、`getFirstUserPrompt`（一次转录读取），以及 `cachedFirstPrompt` —— 列表与启动预热共用的标题兜底，非空的 first prompt 在进程生命周期内只读一次，并由 `invalidateCacheFor`（`forgetFirstPrompt`）失效。
- **统计。** `computeSessionStats`（dsh 自己的投影 —— 提供方上报的累计 token 用量、上下文压力与轨迹种类计数 —— 外加由模型价格表推导的成本）、`sessionReasoning`（绑定模型的 dsh effort id 及其解析后的默认值），以及 `stats.js` 上的 `aggregateUsage`（汇总每一行 assistant 的用量字段）。
- **契约。** `SessionConfigSchema` / `SessionConfig`、`SessionMessage`、`SessionAttachment`、`SessionStats`、`TrajectoryKind`、`MessagePage`、`SessionListItem` 与 `estimateTokens`；`token.js` 上的 `countTokens`、`countTokensAll` 与 gpt-tokenizer 自带的 `gptCountTokens`。
- **活动会话指针。** `setActiveSession`、`getActiveSession`、`getActiveSessionId` —— 一个模块级单例，路由翻转它，好让可选的会话 id 默认落到用户最后所在的会话。
- **仅子路径的模块。** `ids.js`（规范的消息 id 与角色推导）、`read-state.js`（压缩后快速恢复的追踪器）、`selection.js`（`modelSelection` 折叠）、`effort-migration.js`（已退役 effort 域的一次性迁移），以及 `sessions.js`（再导出桶模块的兼容垫片）。

日志是唯一的元数据存储，但它承载不了一段会话行所显示的全部字段。持久的东西分布在三处：

| 字段 | 持久归属 |
|---|---|
| `id`、`createdAt`、`cwd` | dsh 会话日志的头部 |
| `title` | 日志里的 `session/title` 事件；`null` 标题经由 dsh 自己的 refresh 清除 |
| `model`、`effort` | 日志的 `model/selection` / `request/header` 记录，由 `selection.js` 折叠；经 dsh 的 `sessionController.selectModel` 写入 |
| `pinned`、`pinOrder`、`sortOrder`、`group`、`type`、`cli` | `config.json` 的 `sessionMeta` 映射 |
| 绑定的 persona | `config.json` 的 `personas` 映射 |

### 可观察的成功与失败

读取从不抛错：日志不可读或宿主下线时，`getSession`（以及 `setSessionCwd` 一类的查询）得到 `null`，`listSessions` 得到 `[]`，消息读取器得到空转录。权威方拒绝的写入返回 `false` —— 未知会话 id、空模型 id、dsh 拒绝的路由或 effort 级别、宿主下线时的写入。`setSessionCwd` 与 `clearSessionCwd` 是两个值得读第二遍的例外：日志头部不可变，所以它们的布尔值报告的是该绑定是否已经匹配（会话根本没有绑定时 `clearSessionCwd` 返回 true），而不是「已写入」。`createSession` 只在 persona 目录存在时绑定 persona，未知 id 保持未绑定；只在调用方显式传入模型时才固定模型 —— 空模型经由 providers 注册表跟随全局默认。`deleteSession` 在 dsh 的工作区注册表里归档该会话（单向步骤；其结局连同调用方标签一起记入日志）、销毁活动孪生、删除 `config.json` 绑定、清掉指向它的网关绑定并使缓存失效之后返回 `true` —— 归档之后的每一步都是尽力而为，所以 `true` 意味着「已归档」，而不是「每一步拆除都成功了」。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节说明该门面如何读取并使日志失效；可观察的契约见 [使用本包](#use-this-package)。

### 设计理念

一条规则塑造了这个包：dsh 会话日志是唯一的元数据存储，凡是日志表达不了的字段，都是以同一个会话 id 寻址、寄放在 `config.json` 映射里的二等字段。这也是为什么这里没有需要同步的 lucky 侧会话表，也是为什么真正落到日志上的写入都走 dsh 自己的 API（`selectModel`、标题服务、会话存储的 append/flush），而不是手写一套事件类型 —— dsh 的持久化在冷读时会拒绝未知记录类型。

读取是带变更信号的折叠。每个会话的配置按日志版本（活动孪生的观测，否则持久化修订号）做备忘，只有它变动时才重新折叠；统计按同一版本加上生效的模型 id 缓存，因为切换全局默认会改变推理元数据却不移动日志。所有依赖宿主的东西都藏在动态引入宿主模块之后，因此宿主下线时引入本包不付出代价 —— 它只是回答 `null`、`[]` 与 `false`。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 桶模块：面向路由的生命周期、会话记录、统计与指针导出 |
| [`src/types.ts`](src/types.ts) | 共用的数据契约：`SessionConfigSchema`、面向渲染器的消息/列表形状与 `estimateTokens` |
| [`src/token.ts`](src/token.ts) | 对单个字符串或字符串列表做 BPE token 计数，外加 gpt-tokenizer 感知消息结构的计数器 |
| [`src/config.ts`](src/config.ts) | 生命周期门面：日志折叠、`config.json` 映射、经 dsh 写入的模型/effort/标题、列举、删除、重置、缓存失效 |
| [`src/messages.ts`](src/messages.ts) | 会话记录读取器、分页规则，以及首条提示词的推导 |
| [`src/stats.ts`](src/stats.ts) | 聚合统计、成本计算、effort 词汇表，以及 `aggregateUsage` |
| [`src/active.ts`](src/active.ts) | 进程级的活动会话指针 |
| [`src/selection.ts`](src/selection.ts) | 独立的 `modelSelection` 折叠 —— 在一次匹配的请求消费掉它之前，`pending` 压过 `lastUsed` |
| [`src/ids.ts`](src/ids.ts) | 规范的消息 id 与角色推导（显式 id，否则 `tool:<id>`，否则内容哈希） |
| [`src/read-state.ts`](src/read-state.ts) | 压缩后快速恢复追踪器：已记录的路径、排除项与挑选规则 |
| [`src/effort-migration.ts`](src/effort-migration.ts) | 已移除 effort 存储域到原生请求绑定的一次性迁移 |
| [`src/sessions.ts`](src/sessions.ts) | 为旧路径调用方再导出桶模块的兼容垫片 |
| [`src/selection.selfcheck.mts`](src/selection.selfcheck.mts) | 选择折叠的 `node:test` 自检（用服务端的 `selfcheck` 脚本运行） |

### 折叠

`configFromLog` 把一次日志观测折叠成 `SessionConfig`：头部提供 `id`、`createdAt` 与 `cwd`；最后一条 `session/title` 事件提供标题；选择折叠提供模型与 effort；`config.json` 的 `sessionMeta` 提供列表 UI 状态；`updatedAt` 取最后一条事件的时间。当树仍然持有该会话时，活动孪生内存里的 `modelSelection` 投影会覆盖上去，所以刚刚做出的选择在下一次 flush 之前就可见。

`deleteSession` 先归档，因为 dsh 的删除是单向的工作区归档、没有任何表面会汇报它：点名调用方（`api:sessions`、`api:agent`、`gateway:reset`）的那行日志，是事后唯一能归因一个滞留归档的线索。`resetSession` 刻意保留日志 —— 转录是审计日志，不是状态 —— 只丢缓存。

### 缓存与失效

每次折叠都被缓存，且没有任何缓存带 TTL。配置折叠放在一个模块级备忘里，以会话 id 加日志的变更信号为键，`listSessions` 会把这个备忘裁剪到它刚刚列举过的会话。统计搭在 `@lucky/bootstrap/cache` 的 LRU 上，其键还携带日志版本与生效的模型 id，因此日志移动时 —— 或者切换全局默认模型（除此之外什么都没变）时 —— 它会自行重读。失效按精确键进行：`invalidateCacheFor(id)` 丢掉模块备忘、该会话的历史 LRU 键与 dsh 侧读缓存；在绕过本包写入之后调用它，是调用方的责任。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

门面不够用时读这些：

- [session 域地图](../README.md) —— 本包所属的家族。
- [dsh-core 包](../../dsh/core/README.md) —— 本门面所基于的读模型（`dshSessionLog`、`dshSessionViews`、转录折叠）。
- [agent 包](../../core/agent/README.md) —— 写入这些被读回的回合的回合入口。
- [tools 包](../../core/tools/README.md) —— 会话记录里工具行所依据的契约。
- [Monorepo 指南](../../../CLAUDE.md) —— 磁盘布局，包括哪些存储在 dsh home 下、哪些在 `~/.lucky/` 下。

-----

<a id="model-experience"></a>
## 模型体验

无 —— 没有提示词表面。这里的形状描述的是控制台与会话面板渲染什么；一个回合收到的提示词由 dsh 侧的插件组装。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了门面何时需要特别小心。它们是本包当前的约束，不是任务清单。

- **日志只可追加，所以逐条消息的改动未实现** —— `deleteSessionMessage`、`truncateSessionFromMessage` 与 `replaceSessionMessage` 为各自的调用方而存在，并总是返回 `false`；丢弃或改写一条消息是一次表面替换，属于 dsh 的压缩事务。
- **会话的工作目录在创建时固定** —— 它位于不可变的日志头部（并驱动 dsh 的工作区分组），因此 `setSessionCwd` 只能重述创建时的绑定；给会话换家意味着新建一个会话。
- **`resetSession` 保留转录** —— 它只丢缓存；对话按设计留在日志里。
- **缓存靠失效驱动，而非监听** —— 绕过本包的写入方必须调用 `invalidateCacheFor`；而既不动日志版本、又不动生效模型 id（对统计而言）的字段变更不会被重读。
- **若干模块仅在子路径下可用** —— `aggregateUsage`、`splitModelId`、`resolveSessionCwd`、`ids.js`、`read-state.js`、`selection.js` 与 `effort-migration.js` 不在桶里，消费者必须指名子路径。
- **`listSessions` 会藏行** —— 已归档会话与子 agent 子级被过滤掉（dsh 自己的侧边栏规则）；需要它们的调用方要自己读持久化列表。
- **统计依赖上报的用量** —— `contextWindow`、`maxTokens` 与 `cost` 来自模型配置，且在提供方上报用量之前 `cost` 一直是 undefined，因此一个还没跑完任何调用的会话显示 0 而不是报错。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

从构造上看，本包正处在迁移中途：会话记录读取器与配置折叠已是 dsh 原生，而逐条消息的三个变更函数与 read-state 追踪器的一部分，是已移除的 checkpoint 存储的遗留物，留着只是为了让它们的调用方还能编译。`src/sessions.ts` 是一个兼容垫片，其头部注释仍在指一个已不存在的模块布局。

</details>
