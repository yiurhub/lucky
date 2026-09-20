---
description: "把 lucky 的 mcp_auth 工具注册到 ctx.tools 上的 dsh 工具插件 —— 一个工具，自身没有行为；面向改动「MCP 服务器需要授权时模型看到什么」的人。"
kind: "package-reference"
---

# @lucky/dsh-tool-mcp

[English](README.md) | 中文

## Summary

`@lucky/dsh-tool-mcp` 只把一个工具 —— `mcp_auth` —— 注册到 dsh 的 `ctx.tools` 注册表上。工具的实体对象（`mcpAuthTool`）留在 lucky 自己的模块图里 —— 一条通往 `@lucky/mcp` 的真实模块边，不是副本 —— 本包只拥有 dsh 需要的三件事：`ctx.tools.register` 调用、工具参数的 zod → JSON Schema 投影、以及待执行调用卡片提示。它读取的是与其它所有 lucky 工具消费方同一张 `toolMeta` 侧表，因此渲染提示只在其自己的文件里声明一次。这里不与任何 MCP 服务器通话：该工具所触发的 OAuth 流程属于 `@lucky/mcp`。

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

它今天没有自己的 patch 行：本插件由 `@lucky/dsh-tools` 作为子 fiber 挂载，而后者才是 bundle patch 声明的那条聚合行。本插件的文件头记着，一旦逐工具的行取代聚合包，它可以成为一个 loader 行。`Config` 是空 schema，注册是无条件的 —— 没有东西需要启用、配置或传入。它唯一的上下文依赖是 `inject = ['tools']`。

### 何时生效

只要回合的工具目录里应当提供 `mcp_auth`，它就生效：某个服务器停在 needs-auth 状态，或某个令牌过期后它的工具不见了。若某个 MCP 服务器从不需要授权，这个工具就永远不会被调用。

### 用户可见的效果

`mcp_auth` 出现在控制台的工具列表（`GET /api/v1/tools`）中并归属 `builtin`，也出现在每个回合所绑定的目录里。它不受 `~/.lucky/tools.json` 管辖：读那个存储的是聚合包的 Live2D 子插件，不是本插件，因此没有任何开关能把它摘掉。

### 何时让位

dsh 自带的同名定义会保住槽位。注册之前，`apply()` 会跳过任何能通过 `ctx.tools.get(name)` 解析出东西的工具，并直接拒绝被保留的 Code Mode 传输名 `run_code`。两者都是静默的：本插件什么都不注册，该名字保持原本拥有它的行为。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

可观测行为已在[使用本包](#use-this-package)中覆盖；本节讲的是产出它的那份投影。

### 设计理念

- **是一条注册接缝，不是一个工具。** 工具的身份、描述与 zod schema 声明在 `@lucky/mcp`；本模块把那个对象适配成 dsh 的 `ToolDefinition` 形状。丢掉本插件丢的是目录里的工具，绝不是实现。
- **一份契约，三个消费方。** 该工具用 `@lucky/tools` 的 `defineTool` 构建、用 `ToolMeta` 包裹，因此这里的卡片提示与桌面端读到的是同一张表 —— 没有任何东西按消费方重复声明。
- **贵的地方保持惰性。** 工具实体在调用时才 import `@lucky/mcp` 的服务，因此加载本插件不会把 MCP 那一栈拖进模块图。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件身份（`name`/`inject`/`Config`）、`jsonSchemaOf`、`presentCallOf`、`toDefinition`、`apply` |

### 那份投影

`toDefinition` 把一个 `LuckyTool` 映射成 dsh 定义：

| 字段 | 来源 |
|---|---|
| `name`、`description` | 工具声明（`description` 缺失时回退为空字符串） |
| `parameters` | `jsonSchemaOf` —— `zodToJsonSchema(schema, { target: 'openApi3' })` 并去掉 `$schema` 键 |
| `output` | 开放的 `schema` 加上一个把返回值渲染成单个文本块的 `render`（不是字符串时 `JSON.stringify(value, null, 2)`） |
| `execute` | `t.invoke(args, { signal: exec.signal })` —— 即 lucky 实现，取消被转发 |
| `presentCall` | 基于该工具 `toolMeta` 条目的 `presentCallOf` |

`presentCallOf` 给一张 `generic` 卡片起标题：标签先取 `meta.customLabel(args)`，否则把 `meta.displayKeys` 中为字符串的值用空格拼起来；有标签时标题为 `mcp_auth (github)`，没有时就是裸名字；kind 在 meta 声明 mutates 时为 `edit`、只读时为 `read`、`bash` 为 `execute`、这里是 `other` —— `mcp_auth` 的 meta 只声明了 `displayKeys`。

### 被注册的那个工具

`mcpAuthTool` 接收一个必填字符串 `server` —— MCP 服务器的显示名。其实体动态 import `@lucky/mcp/index.js` 并调用 `triggerMcpAuth(server)`：成功时回答 `Authorized MCP server "<server>" — its tools are now available.`；失败时附加当前等待授权的服务器（`Servers awaiting auth: …`）或 `No servers are currently awaiting auth.`。这次调用是交互式的 —— 流程会打开浏览器并等待回调 —— 工具在下一回合可用，而不是这一回合。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`../../packages/mcp/mcp/src/mcp-auth.tool.ts`](../../packages/mcp/mcp/src/mcp-auth.tool.ts) —— 本插件所投影的声明，含它的 `ToolMeta` 提示。
- [`../../packages/mcp/mcp/README.md`](../../packages/mcp/mcp/README.md) —— 该工具所解决的 OAuth 流程与停泊服务器状态。
- [`../../packages/core/tools/src/index.ts`](../../packages/core/tools/src/index.ts) —— `defineTool` 与 `ToolMeta` 侧表。
- [`../lucky-tools/src/index.ts`](../lucky-tools/src/index.ts) —— 挂载本插件的聚合包。
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) —— 组合行，聚合包在那里声明。

-----

<a id="model-experience"></a>
## 模型体验

### mcp_auth 工具

#### 模型看到什么

一份名为 `mcp_auth` 的工具定义，带一个必填字符串 `server`，描述里写明它存在的情境（某次工具调用报告 MCP 服务器需要 OAuth，或令牌过期后该服务器的工具消失）、它做什么（打开浏览器并等待回调）、以及效果何时落地（工具在下一回合可用）。

#### Token 影响

在插件挂载期间，每次请求都带一份定义 —— 描述加参数 schema —— 加上任何一次调用的结果文本。没有提示词段落，没有系统提示词文本。

#### KV Cache 影响

定义在注册存续期内固定；只有一次调用的结果文本会追加进对话。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制描述本插件今天不做什么。

- **注册无法在运行时撤销** —— 工具在 `apply` 中注册一次，只有 fiber 被处置（宿主重启或重新挂载）时才离开；没有存储或路由会注销它。
- **设置开关到不了它** —— 这里不读 `~/.lucky/tools.json`，因此针对 `mcp_auth` 的 `enabled: false` 条目改变不了任何模型可见的东西。
- **转换失败的 schema 降级为开放对象** —— 回退值是 `{ type: 'object', properties: {} }`，于是模型看到的是一个完全没有参数的工具，而不是看不到这个工具。
- **结果是不受约束的文本** —— `output.schema` 是 `{}`，`render` 把实体返回的任何东西作为单个文本块发出。
- **只转发 `signal`** —— 投影不传 `configurable.sessionId`，因此自己解析会话的实体会回退到 lucky 的默认会话。`mcp_auth` 不读会话，所以今天不受影响。
- **一次调用可能卡在人身上** —— 这个工具按设计是交互式的；调用它的回合会干等一次浏览器往返，而这里没有任何东西给它设界。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

`name` 必须等于包名（`@lucky/dsh-tool-mcp`），否则 dsh 永远不会加载本插件；`inject = ['tools']` 是 `apply` 运行时注册表必然存在的保证。这里 import 的 `z` 是 schemastery，只用于 `Config`；工具自己的 schema 是 zod，经 `zod-to-json-schema` 抵达 dsh，因此那个 emitter 读不出的 zod 形状会以开放对象回退的形式暴露，而不是以报错的形式。投影三件套 —— `jsonSchemaOf`、`presentCallOf`、`toDefinition` —— 是 `@lucky/dsh-tool-persona` 与聚合包 Live2D 子插件中同名函数的刻意复制品，因为三者经由不同的模块图加载；卡片形状的任何改动必须落到三处。往循环里加第二个工具意味着在这里加上它，并接受设置存储依旧管不到它。`run_code` 守卫不是装饰：那个名字是 dsh 保留的传输名，注册它会是一次硬失败。

</details>
