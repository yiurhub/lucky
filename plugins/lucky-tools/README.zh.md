---
description: "把 lucky 的整个工具池 —— mcp_auth、edit_persona 与四个 Live2D 舞台工具 —— 注册到 ctx.tools 上的那唯一一条 dsh 行，面向新增或排查 lucky 工具的人。"
kind: "package-reference"
---

# @lucky/dsh-tools

[English](README.md) | 中文

## Summary

`@lucky/dsh-tools` 是 lucky 内置工具变得对模型可见所经由的唯一注册点。它是一个插件，每个工具族一个模块 —— [`src/mcp.ts`](src/mcp.ts)（`mcp_auth`）、[`src/persona.ts`](src/persona.ts)（`edit_persona`）与 [`src/live2d.ts`](src/live2d.ts)（四个 Live2D 舞台工具）—— `apply()` 把每个模块作为子 fiber 挂载在自己的上下文上，于是各自以各自的服务名拥有自己的 `ctx.tools` 行。工具实体留在其归属包里（`@lucky/mcp`、`@lucky/persona`、`@lucky/live2d`），是真实的模块边，因此后端与桌面渲染器读的是同一份声明；zod → JSON Schema 投影则是一份实现，在 `@lucky/tools`（`src/dsh.ts`）里。新增一个工具是在这些模块旁边加一个模块，永远不是一个新插件。它唯一的上下文依赖是 `inject = ['tools']`。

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

bundle patch 只声明这条行，别的什么都不写：

```yaml
- id: lucky-tools
  name: '@lucky/dsh-tools'
```

dsh 按包名解析行，因此目录（`plugins/lucky-tools`）与包名（`@lucky/dsh-tools`）是两个必须各自保持原样的身份。`Config` 是空 schema —— 这里没有任何可配置项；各行由工具模块自己携带。

### 挂载做了什么

`apply()` 遍历 `TOOL_PLUGINS` —— 依次为 `toolMcp`、`toolPersona`、`toolLive2d` —— 并把每个模块作为本插件上下文的子 fiber 挂载。三者都是本包自己的文件（`./mcp.js`、`./persona.js`、`./live2d.js`）；挂载被拒时会被捕获并以 warn 级记录（`tool plugin mount failed: …`），绝不会让启动或本插件失败。处置这个 fiber 会连带处置子插件，而每个子插件的处置会注销它注册过的工具。

### 何时选用

只要某个 lucky 工具应当可被模型调用，就用它：这条行就是把工具放进目录的东西，新增一个工具意味着在这里加一个模块、在 `TOOL_PLUGINS` 里加一行。绝不要给新工具一个自己的包或一条自己的 patch 行 —— 第二行会争抢同一批 `ctx.tools` 槽位，而逐工具成包的形状已被尝试并否决；`live2d.ts` 这个模块就是所有工具遵循的形状。

### 用户可见的效果

- `mcp_auth`、`edit_persona`、`live2d_expression`、`live2d_expression_stack_control`、`live2d_set_param` 与 `play_motion` 出现在控制台的工具列表（`GET /api/v1/tools`）中，并按来源（`builtin` 与 `live2d`）归属。
- 每个子插件都遵循 `~/.lucky/tools.json`：在那里被禁用的工具根本不会被注册，因此把它重新打开的唯一入口是控制台 —— 工具路由在每次开关后推送 `sync()`。
- 待执行调用所画的卡片来自工具自己的 `toolMeta`：`edit_persona` 渲染为一次 edit，标题是新名字；`mcp_auth` 是一张带着服务器名的通用卡片。

### 名字冲突

已被 dsh 自带定义占用的名字会保住槽位：每个子插件所挂载的工具集在 `ctx.tools.get(name)` 能解析出东西时跳过注册，而本包自己的注释也记着 `ctx.tools.register` 在同一层内遇到重复会抛错。被保留的 Code Mode 传输名 `run_code` 由每个子插件所挂载的那同一个工具集显式拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释本插件如何挂载它的模块、以及每个模块贡献了什么；可观测效果已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **一个插件，一条行。** dsh 每行加载一个插件，而 lucky 把这一条行花在整个工具池上：一个工具是本包内部、作为子 fiber 挂载的一个模块。逐工具的包与逐工具的行都被否决了 —— 新增一个工具绝不能意味着新增一个插件。
- **挂载，而非重写。** 工具实体是对 `@lucky/mcp`、`@lucky/persona`、`@lucky/tts` 与 `@lucky/live2d` 的真实模块边 —— 不是副本。因此一个子插件只拥有一件事：`ctx.tools.register` 调用，且是经 `mountToolSet` 发出的。zod → JSON Schema 投影与待执行调用卡片提示是一份实现，在 `@lucky/tools`（`src/dsh.ts`）里。
- **声明留在它的领域包里。** `mcp_auth` 声明在 `@lucky/mcp`，`edit_persona` 声明在 `@lucky/persona`，舞台工具声明在 `@lucky/live2d`；这里的模块只负责点名那个 const 与服务名。正因如此，宠物渲染器与后端读的是同一份声明，而不是两份。
- **注册即可见。** 没有注册的工具就不在回合所绑定的目录里，这就是每个子插件都用"注册与注销"而不是"请求时过滤"来落实设置开关的原因。
- **失败被隔离。** 挂载不上的子插件意味着少一个工具，而不是后端死掉：本插件记一条日志，其余子插件照常。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件本体：`name`/`inject`/`Config`、`TOOL_PLUGINS` 列表、受隔离的 `mount`、`apply` |
| [`src/mcp.ts`](src/mcp.ts) | `mcp_auth` 子插件 —— 服务 `luckyToolMcp` |
| [`src/persona.ts`](src/persona.ts) | `edit_persona` 子插件 —— 服务 `luckyToolPersona` |
| [`src/live2d.ts`](src/live2d.ts) | Live2D 舞台工具子插件 —— 服务 `luckyLive2dTools` 下的 `LIVE2D_TOOLS` |

### 子插件注册了什么

每个子插件只调用 `@lucky/tools/dsh.js` 的 `mountToolSet(ctx, { service, tools, label })`，别的什么都不做。那次调用会 `ctx.effect` 出一个 `ToolSet`，由它把每个 `LuckyTool` 适配成 dsh 的 `ToolDefinition`：`name` 与 `description` 原样通过，zod `schema` 转成 JSON Schema 作为 `parameters`，`output.schema` 保持开放并配一个把返回值渲染成单个文本块的 renderer，`execute` 带 `exec.signal` 调用 lucky 实现、并把调用方会话（`exec.agent.session.header.id`）作为 `configurable.sessionId` 转发，`presentCall` 读取该工具的 `toolMeta` 条目（先 `customLabel`，否则把 `displayKeys` 取到的值拼起来）给一张通用卡片起标题，卡片 kind 为：`bash` 是 `execute`、meta 声明 `mutates` 是 `edit`、只读是 `read`、其余是 `other`。会话转发在所有实体自己解析会话的地方都有意义 —— 它编辑的人设、它说话的音色；没有会话的调用则读到 lucky 的默认会话。

服务名是控制台够到的桥：`DECLARATION_SERVICES`（`api/routes/capability/tools.ts`）列出 `luckyLive2dTools`、`luckyToolMcp` 与 `luckyToolPersona`，一次设置开关会向它们各自推送 `sync()`。

### 三个子插件

- **`mcp.ts`**（`luckyToolMcp`）注册 `mcp_auth`，声明在 [`@lucky/mcp`](../../packages/mcp/mcp/src/mcp-auth.tool.ts)。该工具接收一个必填字符串 `server`，其实体动态 import `@lucky/mcp/index.js` 并调用 `triggerMcpAuth(server)` —— 动态 import 是刻意的，这样加载本插件不会把 MCP 那一栈拖进模块图。成功时回答 `Authorized MCP server "<server>" — its tools are now available.`；失败时给出原因，并附上仍停泊着的服务器（`Servers awaiting auth: …`，或 `No servers are currently awaiting auth.`）。这次调用是交互式的：它打开浏览器并等待回调，因此工具在下一回合可用，而不是这一回合。
- **`persona.ts`**（`luckyToolPersona`）注册 `edit_persona`，声明在 [`@lucky/persona`](../../packages/persona/persona/src/edit-persona.tool.ts)。七个可选字段 —— `name`、`character`、`traits`（字符串数组）、`voice`（`## Voice` 块，是散文而不是引擎音色 id）、`ttsEngine`、`ttsVoice`、`emotionVector`（字符串数组）—— 并用一条 refine 要求至少填一个，然后合并到磁盘上已有的角色卡之上。`id` 永不可写，`live2d_model` / `live2d_config` 原样带过，因此一次调用既不能把文件挪走，也扰动不了舞台配置。实体会从 `config?.configurable?.sessionId` 解析会话（回退到 lucky 的默认会话），再解析绑定到该会话的角色卡；成功时写入合并后的角色卡并返回 `Persona "<id>" updated. Changed: <字段列表>.` 写入路径归服务所有 —— 本插件从不碰任何角色文件。
- **`live2d.ts`**（`luckyLive2dTools`）注册来自 `LIVE2D_TOOLS` 的四个舞台工具（[`@lucky/live2d`](../../packages/live2d/live2d/src/tools.ts)）。它们正是"子插件"这个形状存在的原因：声明住在一个渲染器也会 import 的包里，宿主侧实体报告"由客户端执行"，真正执行的是宠物渲染器。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`../../packages/core/tools/src/dsh.ts`](../../packages/core/tools/src/dsh.ts) —— `mountToolSet`、`ToolSet` 与 `toDefinition`：每个子插件所挂载的那份投影。
- [`../../packages/core/tools/src/index.ts`](../../packages/core/tools/src/index.ts) —— 每个子插件都会读取的 `defineTool` 与 `ToolMeta` 侧表。
- [`../../packages/mcp/mcp/src/mcp-auth.tool.ts`](../../packages/mcp/mcp/src/mcp-auth.tool.ts) —— `mcp_auth` 声明及其 `ToolMeta` 提示。
- [`../../packages/persona/persona/src/edit-persona.tool.ts`](../../packages/persona/persona/src/edit-persona.tool.ts) —— `edit_persona` 声明、schema 与卡片提示。
- [`../../packages/live2d/live2d/src/tools.ts`](../../packages/live2d/live2d/src/tools.ts) —— `LIVE2D_TOOLS` 声明与舞台挂接契约。
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) —— 组合行及其邻居。
- [根 README](../../README.md) —— 后端、桌面客户端与 dsh 宿主如何关联。

-----

<a id="model-experience"></a>
## 模型体验

### lucky 的内置工具

#### 模型看到什么

六个工具定义，由各子插件组装：`mcp_auth`（一个必填字符串 `server`）、`edit_persona`（七个可选字段，至少填一个），以及舞台工具 `live2d_expression`、`live2d_expression_stack_control`、`live2d_set_param` 与 `play_motion`。每个都带着其声明写下的描述，包括它为什么存在、返回什么。

#### Token 影响

在注册存续期内，每次请求都带一份已注册工具的定义 —— 描述加参数 schema。本插件不添加任何提示词段落与系统提示词文本；它做的只是这些工具行。

#### KV Cache 影响

定义在注册存续期内固定，因此稳定的目录会复现稳定的工具前缀。一次注册或注销（一次开关、一次宿主重启）会改变集合，前缀随之重建一次。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制描述本包今天不做什么。

- **子插件挂载失败只是一行日志** —— 插件挂载不上的模块就是不在目录里、也不在控制台列表里，下次启动之前没有任何东西会重试它。
- **工具集是静态的** —— `TOOL_PLUGINS` 是模块常量，因此一个工具只能通过加进这里并重建插件 lib 才能加入；没有运行时新增。这是刻意的形状，不是疏漏。
- **设置开关只到得了工具路由点名的那些桥** —— `DECLARATION_SERVICES`（`api/routes/capability/tools.ts`）是硬编码的桥服务名列表，开关只会向它们推送 `sync()`；因此若某个子插件加进了 `TOOL_PLUGINS` 却没把服务名加到那里，它就会把工具保留注册到下次启动，无论 `~/.lucky/tools.json` 怎么说。
- **冲突是静默的** —— 当 dsh 自带定义已占用某个名字时，子插件直接跳过且不告警；该工具保持 dsh 的行为。
- **投影是"一个 emitter 对一条 zod 线"** —— 每个子插件都走 `@lucky/tools` 里同一次 `zod-to-json-schema` 调用，因此某个工具的声明一旦迁到 zod 4，要重新审视的是那个 emitter，而不是给单个模块留后门。
- **转换失败的 schema 会退化为开放对象** —— 回退值是 `{ type: 'object', properties: {} }`，因此模型看到的是一个没有任何参数的工具，而不是看不到这个工具。
- **结果是不受约束的文本** —— `output.schema` 是 `{}`，`render` 把实体返回的任何东西作为单个文本块发出。
- **一次调用可能卡在人身上** —— `mcp_auth` 按设计是交互式的；调用它的回合会干等一次浏览器往返，而这里没有任何东西给它设界。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

两条红线。`name` 必须等于包名（`@lucky/dsh-tools`），否则 dsh 永远不会加载这一行；`inject = ['tools']` 是子插件 apply 时注册表必然存在的保证。另一条是投影用的 emitter：这些工具把 schema 声明在 zod 3 线上（`@lucky/mcp`、`@lucky/persona`、`@lucky/live2d` 都钉在 `3.25.76`），而读 v3 形状的是 `zod-to-json-schema` 加 `target: 'openApi3'` 并剥掉 `$schema` 键 —— zod 自己的 `toJSONSchema` 只读 v4，对这些 schema 会抛错，那会让该工具集的 `sync()` 失败、它的工具根本不会被注册。这个 emitter 现在住在 `@lucky/tools`（`src/dsh.ts`），三个子插件共用一份实现，因此卡片形状或 schema 转换的任何改动只需落一次。

新增一个工具意味着三处：在它的归属包里写声明；在这里按 `live2d.ts` 的形状加一个模块（自己的 `name`，形如 `@lucky/dsh-tools/<x>`，自己的服务名，一次 `mountToolSet` 调用）；再加一条 `TOOL_PLUGINS` 条目。之后还要把服务名加进 `DECLARATION_SERVICES`，否则控制台既列不出也开关不了它。逐工具成包不是一个选项：那个形状被建起来过，又被删掉了。

</details>
