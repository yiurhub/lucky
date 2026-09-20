---
description: "Lucky 在 dsh 侧的外部 MCP 池 —— 每个已配置服务器一行 @deepseek-ai/dsh-mcp-client，由 luckyMcp 挂载服务串起来 —— 面向排查某个服务器的工具落在哪里的维护者。"
kind: "package-reference"
---

# @lucky/dsh-mcp

[English](README.md) | 中文

## Summary

`@lucky/dsh-mcp` 是 lucky 外部 MCP 支持的 dsh 半边，它拥有的只是这个池：每个已配置服务器一行 `@deepseek-ai/dsh-mcp-client`，各自通过 `ctx.plugin` 挂载为独立 fiber，因此一个服务器的连接、重连循环、工具注册与拆卸都与该行同生共死。配置属于 lucky（`~/.lucky/mcp.json` 与 `config.json` 的 `mcpServers`）：lucky 把每个条目翻译成一条挂载 spec，把整个集合推送给本插件发布在 `ctx` 上的 `luckyMcp` 服务，再把每个服务器的状态读回去。桥是单向的 —— spec 进、状态出 —— 工具以 dsh 自己的 `mcp__<serverName>__<rawName>` 之名落在 `ctx.tools` 上，这里不做任何镜像或改名。本包没有工具、没有提示词段、也没有路由。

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

bundle patch 以指向 `@lucky/dsh-mcp` 的 `lucky-mcp` 行挂载它，该行不接受任何选项：`inject: ['tools']` 就是全部依赖 —— 插件只读 `ctx.tools`，从不写它 —— `Config` 是空对象，因为推送节奏来自 lucky 那一侧。

### 服务契约

lucky 的 MCP 模块以 `ctx.get('luckyMcp')` 解析该服务，并通过三个成员驱动它：

| 成员 | 含义 |
|---|---|
| `mount(specs, force = false)` | 用 `specs` 替换已挂载集合；入队，调用方从不等待 |
| `waitIdle()` | 到"目前已入队的每个挂载都已收敛（连上或失败）"时兑现 |
| `snapshot()` | 每个已挂载服务器一行：`id`、`serverName`、`transport`、`status`、`error`、实时 `toolNames` |

`mount()` 是发后即忘：推送被追加到内部 promise 链上，收敛过程抛错只记一条 warn 并被吞掉。`waitIdle()` 是收敛面，也是调用方获知结果的唯一途径。

### 挂载 spec

每次推送携带完整集合，插件按服务器做差分。

| 字段 | 含义 |
|---|---|
| `id` | 配置侧 id —— 每个挂载、状态条目与停止所寻址的键 |
| `serverName` | dsh `mcp-client` 命名空间（`[A-Za-z0-9_-]{1,32}`），也是 `snapshot()` 扫描 `ctx.tools` 所用的 `mcp__<serverName>__` 前缀 |
| `transport` | `stdio` 或 `streamable-http` |
| `command` / `args` / `env` / `cwd` | stdio 连接 |
| `url` / `headers` | streamable-http 连接 |

只有当一行的身份发生变化时才会重启：`specKey` 把 stdio spec 折叠为 `serverName, command, args, env, cwd`，把 http spec 折叠为 `serverName, url, headers`，因此两者都没变的编辑不会打扰一条活着的连接。从集合中消失的 id 会被停止并遗忘；`force` 无视身份重启每一行，刷新与重新授权就是为此。

### 可观测的成功与失败

`snapshot()` 对工具已注册的服务器报告 `connected`，对上次尝试失败的报告 `error` 并带消息，对仍在收敛中的报告 `mounting`。真正挂载的是 dsh 自己的客户端，它配置的每个字段都被显式填满 —— 直接 `ctx.plugin` 会绕过配置加载器本会施加的 Schemastery 默认值 —— 其中包含 `toolCallTimeoutMs: 60_000` 与 `failOnStartupError: false`。失败的行会先被处置，然后才把状态发布为 `error`，因为被拒绝的行在展开之前一直占着它的 `serverName` 预留。失败的推送绝不向调用方抛错，空推送则卸载一切。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释池如何收敛、状态如何折叠；可观测契约已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **连接是 dsh 的，时机是我们的。** 插件从不说 MCP：它把配置交给 dsh 的客户端，连接、重试预算与工具注册都属于那一行。这一侧拥有的只是收敛 —— 哪些 id 存在、背后是哪根活的 fiber、上次尝试留下了什么。
- **串行化，因为换行不是原子操作。** 收敛在一条 promise 链上一次跑一个：`mcp-client` 在加载时拒绝重复的 `serverName`，而替代行必须在旧 fiber 完全展开之后才能启动。
- **工具即事实。** `snapshot()` 在每次读取时从实时的 `ctx.tools` 工具名重算 `connected`，而不信任存储的状态，因此一个确凿注册了工具的行不可能被陈旧的尝试判死。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `luckyMcp` 服务、挂载 spec 与服务器状态类型、`specKey`/`mcpClientConfig` 翻译，以及插件行的 `apply` |

### 收敛

`reconcile()` 先遍历活着的挂载，停掉每一个不在新集合中的、身份发生变化的、或被本次推送强制重启的 id。随后遍历新集合，除非已存在一行且其身份未变、最后状态又不是 `error`，否则启动该服务器 —— 失败的行会在下次推送时自动重试，无需显式 force。`stop()` 把挂载与它的状态一起摘掉，再处置 fiber；`start()` 先发布 `mounting` 状态，用 `ctx.plugin` 挂载 dsh 的客户端，待 fiber 收敛后把状态翻成 `connected`，抛错时则处置已存在的 fiber 并记录 `error`。工具扫描是对 `ctx.tools.schemas()` 的前缀过滤，刻意从不缓存，因为注册会在重连时、也会在服务器自身的工具列表通知时变化。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

服务契约不够用时，读这些。

- [`@lucky/mcp`](../../packages/mcp/mcp/README.md) —— lucky 侧的配置存储、探针与 OAuth 流程，以及把本插件快照折叠成状态的读模型。
- [bundle patch](../lucky-bundle/cordis.patch.yml) —— 挂载本插件的行，以及 lucky 的其余 dsh 面。
- [`@lucky/dsh-core`](../../packages/dsh/core/README.md) —— 承载本行所在树的进程内宿主，以及推送集合的启动钩子。
- [Monorepo 指南](../../CLAUDE.md) —— 只做客户端的 MCP 立场与各存储的位置。

-----

<a id="model-experience"></a>
## 模型体验

### 外部 MCP 工具

#### 模型看到什么

没有本插件自己造的东西：它不添加提示词段，也不添加工具。出现的是每个已挂载服务器的工具，由 dsh 的客户端行注册为原生工具，名为 `mcp__<serverName>__<rawName>`，带服务器自身的描述与输入 schema。没有 tools 能力的服务器不贡献任何东西，被停止的行会移除它的定义。

#### Token 影响

那些行注册的工具定义在注册期间进入每一次请求；收敛后重现出相同名字与 schema 的集合，会产出完全相同的定义。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>


这些限制描述这个池今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **池是纯推送的** —— 这里没有任何东西重读配置文件；挂载集合存在只因为 lucky 推送过，而一次从未被推送的配置变更永远不会落地。
- **`connected` 只意味着行已生效，不意味着握手成功** —— dsh 的客户端在 `failOnStartupError: false` 下兑现，因此插件自己的状态天生乐观，靠 lucky 的 initialize 探针来修剪。
- **dsh 的默认值在这里被复述了一遍** —— 直接 `ctx.plugin` 绕过 Schemastery 配置默认值，因此上游新增或改动的字段在本插件挂载的行上不会生效，除非在这里也填上。
- **重试需要一次推送** —— `error` 中的行在下次收敛时重试，而没有任何东西去安排这次收敛；本包没有定时器。
- **这里没有按服务器的开关** —— 到达什么集合就挂载什么集合；把某个服务器排除在外是配置侧的决定，表现为"不存在该 spec"。
- **`snapshot()` 每次调用都读 `ctx.tools`** —— 便宜，但每行都是一次扫描，且状态映射是进程本地的，因此宿主重启后池从空开始，直到启动钩子再次推送。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是工作上下文，明确不具备权威性 —— 已发布的行为以上文各节及代码为准。一个持续存在的张力是那份乐观状态：当行的 `apply` 兑现时插件就说 `connected`，只有 `snapshot()` 的实时工具扫描让这件事变得诚实，因此对折叠逻辑的任何改动都必须保住"工具即事实"，否则 lucky 的读模型会失去它唯一真实的信号。第二个张力是身份键：`specKey` 决定什么会强制重连，把它放宽会让服务器根本不需要重启的编辑重启活着的连接 —— 收窄则会让真实变更悄悄留住一个旧进程。

</details>
