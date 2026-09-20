---
description: "把 lucky 的 edit_persona 工具注册到 ctx.tools 上的 dsh 工具插件 —— 一个工具，自身没有行为；面向改动「模型如何编辑当前角色卡」的人。"
kind: "package-reference"
---

# @lucky/dsh-tool-persona

[English](README.md) | 中文

## Summary

`@lucky/dsh-tool-persona` 只把一个工具 —— `edit_persona` —— 注册到 dsh 的 `ctx.tools` 注册表上。工具的实体对象（`editPersonaTool`）留在 lucky 自己的模块图里 —— 一条通往 `@lucky/persona` 的真实模块边，不是副本 —— 本包只拥有 dsh 需要的三件事：`ctx.tools.register` 调用、工具参数的 zod → JSON Schema 投影、以及待执行调用卡片提示。它读取的是与其它所有 lucky 工具消费方同一张 `toolMeta` 侧表，因此渲染提示、以及把卡片变成 edit 的 `mutates` 标志，只在其自己的文件里声明一次。它自身不读写任何角色文件；每一次写入都归 `@lucky/persona`。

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

只要用户要求角色改变其行为、说话方式或感受，它就生效 —— 这是一次期望由模型自己完成、并落盘以便在重启后存活的角色卡编辑。从不提出这类要求的用户，永远不会看到这个工具被调用。

### 用户可见的效果

`edit_persona` 出现在控制台的工具列表（`GET /api/v1/tools`）中并归属 `builtin`，也出现在每个回合所绑定的目录里；它的待执行卡片渲染为一次 edit，当调用带上了 `name` 时以新名字作标题。它不受 `~/.lucky/tools.json` 管辖：读那个存储的是聚合包的 Live2D 子插件，不是本插件，因此没有任何开关能把它摘掉。一次成功的调用会重写磁盘上的角色文件，因此下一回合的角色提示词段落就会带上这次改动。

### 何时让位

dsh 自带的同名定义会保住槽位。注册之前，`apply()` 会跳过任何能通过 `ctx.tools.get(name)` 解析出东西的工具，并直接拒绝被保留的 Code Mode 传输名 `run_code`。两者都是静默的：本插件什么都不注册，该名字保持原本拥有它的行为。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

可观测行为已在[使用本包](#use-this-package)中覆盖；本节讲的是那份投影，以及它所落到的实体。

### 设计理念

- **是一条注册接缝，不是一个工具。** 工具的身份、描述与 zod schema 声明在 `@lucky/persona`；本模块把那个对象适配成 dsh 的 `ToolDefinition` 形状。丢掉本插件丢的是目录里的工具，绝不是实现。
- **一份契约，三个消费方。** 该工具用 `@lucky/tools` 的 `defineTool` 构建、用 `ToolMeta` 包裹，因此这里的卡片提示与桌面端读到的是同一张表 —— 没有任何东西按消费方重复声明。
- **写入路径是服务的。** 实体只做合并并调用 `writePersona`；本插件从不碰文件，因此磁盘形状与缓存失效只留在一个地方。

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

`presentCallOf` 给一张 `generic` 卡片起标题：标签先取 `meta.customLabel(args)`，否则把 `meta.displayKeys` 中为字符串的值用空格拼起来 —— 这里 `displayKeys` 是 `['name']`，因此补丁带名字时标题为 `edit_persona (<新名字>)`，否则就是裸名字。kind 是 `edit`，因为该工具的 meta 声明了 `mutates: true`；只读 meta 会给出 `read`，`bash` 会给出 `execute`。

### 被注册的那个工具

`edit_persona` 接收五个可选字段 —— `name`、`character`、`traits`（字符串数组）、`voice`、`emotionVector`（字符串数组）—— 并用一条 refine 要求至少填一个，然后把它们合并到磁盘上已有的角色卡之上。`id` 永不可写，`live2d_model` / `live2d_config` 原样带过，因此一次调用既不能把文件挪走，也扰动不了舞台配置。实体会从 `config?.configurable?.sessionId` 解析会话（回退到 lucky 的默认会话），再解析绑定到该会话的角色卡，并在 id 为空或解析出的角色卡没有磁盘文件时以错误字符串作答。成功时写入合并后的角色卡并返回 `Persona "<id>" updated. Changed: <字段列表>.`

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`../../packages/persona/persona/src/edit-persona.tool.ts`](../../packages/persona/persona/src/edit-persona.tool.ts) —— 本插件所投影的声明，含它的 `ToolMeta` 提示。
- [`../../packages/persona/persona/README.md`](../../packages/persona/persona/README.md) —— 角色服务：存储、默认种子、会话绑定。
- [`../../packages/core/tools/src/index.ts`](../../packages/core/tools/src/index.ts) —— `defineTool` 与 `ToolMeta` 侧表。
- [`../lucky-tools/src/index.ts`](../lucky-tools/src/index.ts) —— 挂载本插件的聚合包。
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) —— 组合行，聚合包在那里声明。

-----

<a id="model-experience"></a>
## 模型体验

### edit_persona 工具

#### 模型看到什么

一份名为 `edit_persona` 的工具定义，带五个可选参数（schema 至少要求其一）与一段描述，说明它编辑什么、被省略的字段保持不动，以及它做不到的两件事：改动 Live2D 配置，或凭空创建一张尚未挂上的角色卡。

#### Token 影响

在插件挂载期间，每次请求都带一份定义 —— 描述加参数 schema —— 加上任何一次调用的结果文本，以及间接地，后续回合由角色提示词段落携带的、被改过的角色卡文本。

#### KV Cache 影响

定义在注册存续期内固定。一次成功的编辑会改变角色提示词段落，从而在下一回合让缓存的提示词前缀失效一次。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制描述本插件今天不做什么。

- **注册无法在运行时撤销** —— 工具在 `apply` 中注册一次，只有 fiber 被处置（宿主重启或重新挂载）时才离开；没有存储或路由会注销它。
- **设置开关到不了它** —— 这里不读 `~/.lucky/tools.json`，因此针对 `edit_persona` 的 `enabled: false` 条目改变不了任何模型可见的东西。
- **会话没有被转发** —— 投影只传 `signal`，因此实体的 `configurable.sessionId` 查找永远回退到 lucky 的默认会话（`main`）。工具编辑的是绑定到那个会话的角色卡，不一定是本回合所属会话的那张。
- **结果是不受约束的文本** —— `output.schema` 是 `{}`，`render` 把实体返回的任何东西作为单个文本块发出。
- **转换失败的 schema 降级为开放对象** —— 回退值是 `{ type: 'object', properties: {} }`，于是模型看到的是一个完全没有参数的工具，而不是看不到这个工具。
- **两个错误分支都是防御性的** —— 未绑定的会话仍会解析到磁盘上的默认角色卡，因此"没有挂载角色卡"与"没有磁盘文件"是抵御服务级故障的守卫，而不是正常会话会走到的状态。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

`name` 必须等于包名（`@lucky/dsh-tool-persona`），否则 dsh 永远不会加载本插件；`inject = ['tools']` 是 `apply` 运行时注册表必然存在的保证。这里 import 的 `z` 是 schemastery，只用于 `Config`；工具自己的 schema 是 zod，经 `zod-to-json-schema` 抵达 dsh，因此那个 emitter 读不出的 zod 形状会以开放对象回退的形式暴露，而不是以报错的形式。投影三件套 —— `jsonSchemaOf`、`presentCallOf`、`toDefinition` —— 是 `@lucky/dsh-tool-mcp` 与聚合包 Live2D 子插件中同名函数的刻意复制品，因为三者经由不同的模块图加载；卡片形状的任何改动必须落到三处。会话回退是这里唯一值得做决策、而不是绕过去的行为：工具实体已经在读 `configurable.sessionId`，没提供它的只有投影这一处。`run_code` 守卫不是装饰：那个名字是 dsh 保留的传输名，注册它会是一次硬失败。

</details>
