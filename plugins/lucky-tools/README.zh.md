---
description: "把 lucky 的逐工具插件 —— mcp_auth、edit_persona 与四个 Live2D 舞台工具 —— 挂载到 ctx.tools 上的那条 dsh 行，面向新增或排查 lucky 工具的人。"
kind: "package-reference"
---

# @lucky/dsh-tools

[English](README.md) | 中文

## Summary

`@lucky/dsh-tools` 是 lucky 内置工具变得对模型可见所经由的那一条 dsh 行。每个 lucky 工具本身就已经是一个独立、dsh 形状的插件，各自注册进 `ctx.tools`；本包的 `apply()` 把它们整体作为子 fiber 挂载在自己的上下文上 —— `@lucky/dsh-tool-mcp`（`mcp_auth`）、`@lucky/dsh-tool-persona`（`edit_persona`），以及本包自己的 `live2d.ts` 子插件（四个 Live2D 舞台工具）。它自身不声明任何工具：实体分别住在 `@lucky/mcp`、`@lucky/persona` 与 `@lucky/live2d`，注册由各子插件拥有，聚合包贡献的只是那条让它们保持挂载的 bundle patch 行。它唯一的上下文依赖是 `inject = ['tools']`。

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

bundle patch 只声明这一行，别无其它：

```yaml
- id: lucky-tools
  name: '@lucky/dsh-tools'
```

dsh 按包名寻址一行，因此目录（`plugins/lucky-tools`）与包名（`@lucky/dsh-tools`）是两个必须各自保持原样的身份。`Config` 是一个空 schema —— 这里没有可配置的东西；行为由各子插件承载。

### 挂载做了什么

`apply()` 遍历 `TOOL_PLUGINS` —— 依次为 `toolMcp`、`toolPersona`、`toolLive2d` —— 并把每一项作为本插件上下文的子 fiber 挂载。挂载被拒时会被捕获并以 warn 级记录（`tool plugin mount failed: …`）；它绝不会让启动或聚合包失败。处置这个 fiber 会连带处置子插件，而每个子插件的处置会注销它注册过的工具。

### 何时选用

只要某个 lucky 工具应当可被模型调用，就用它：这条行就是把工具放进目录的东西，新增一个工具意味着把它的插件模块加进 `TOOL_PLUGINS`。不要为聚合包已经挂载的工具再加一行 —— 两行会争抢同一批 `ctx.tools` 槽位。若逐工具的行将来移进 patch 层或某个 profile bundle 列表，本包会缩到什么都不剩；子插件并不依赖它。

### 用户可见的效果

- `mcp_auth`、`edit_persona`、`live2d_expression`、`live2d_expression_stack_control`、`live2d_set_param` 与 `play_motion` 出现在控制台的工具列表（`GET /api/v1/tools`）中，并按来源（`builtin` 与 `live2d`）归属。
- Live2D 子插件遵循 `~/.lucky/tools.json`：在那里被禁用的舞台工具根本不会被注册，因此把它重新打开的唯一入口是控制台 —— 工具路由在每次开关后推送 `sync()`。
- 那个开关只到得了这里。`mcp_auth` 与 `edit_persona` 无条件注册，因此它们在同一个存储里的条目只是一种模型永远看不到的偏好。

### 名字冲突

已被 dsh 自带定义占用的名字会保住槽位：逐工具子插件在 `ctx.tools.get(name)` 能解析出东西时跳过注册，而本包自己的注释也记着 `ctx.tools.register` 在同一层内遇到重复会抛错。被保留的 Code Mode 传输名 `run_code` 被两个子插件显式拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释聚合包如何挂载子插件、以及一个子插件贡献了什么；可观测效果已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **一行，多工具。** dsh 每行加载一个插件，而 lucky 的工具本身就是插件；聚合包存在的意义是让 patch 层只保留一个条目，而不是每个工具一个。`ctx.plugin` 之下的一切都是普通 cordis fiber 机制。
- **挂载，而非重写。** 工具实体是对 `@lucky/mcp`、`@lucky/persona` 与 `@lucky/live2d` 的真实模块边 —— 不是副本。因此一个子插件只拥有三件事：`ctx.tools.register` 调用、zod → JSON Schema 投影、以及待执行调用卡片提示。
- **注册即可见。** 没有注册的工具就不在回合所绑定的目录里，这正是 Live2D 子插件用"注册与注销"而不是"请求时过滤"来落实设置开关的原因。
- **失败被隔离。** 挂载不上的子插件意味着少一个工具，而不是后端死掉：聚合包记一条日志，其余子插件照常。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 聚合插件：`name`/`inject`/`Config`、`TOOL_PLUGINS` 列表、受隔离的 `mount`、`apply` |
| [`src/live2d.ts`](src/live2d.ts) | Live2D 子插件：`toDefinition`、`~/.lucky/tools.json` 的 `enabled` 映射、带 `sync`/`list`/`stop` 的 `luckyLive2dTools` 服务 |

### 子插件注册了什么

每个子插件把一个 `LuckyTool` 适配成 dsh 的 `ToolDefinition`：`name` 与 `description` 原样通过，zod `schema` 转成 JSON Schema 作为 `parameters`，`output.schema` 保持开放并配一个把返回值渲染成单个文本块的 renderer，`execute` 带 `exec.signal` 调用 lucky 实现，`presentCall` 读取该工具的 `toolMeta` 条目（先 `customLabel`，否则把 `displayKeys` 取到的值拼起来）给一张通用卡片起标题，卡片 kind 为：`bash` 是 `execute`、meta 声明 `mutates` 是 `edit`、只读是 `read`、其余是 `other`。只转发 `signal` —— 需要自己解析会话的实体会读到 lucky 的默认会话。

### Live2D 子插件

它不是一个逐工具模块：它是一个名为 `luckyLive2dTools` 的 `Service`，通过 `ctx.effect` 注册，因此 fiber 的处置同时处置这些注册。`sync()` 读取 `enabled` 映射（文件缺失或条目缺失都视为启用），注册 `LIVE2D_TOOLS` 中所有处于开启且无主的声明，并摘掉被存储关掉的那些。`list()` 以名称加描述返回声明 —— 控制台需要它，因为被禁用的工具在 dsh 注册表里不存在，否则就再也列不出来。舞台工具的宿主侧实体报告"由客户端执行"；真正执行的是宠物渲染器。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`../lucky-tool-mcp/src/index.ts`](../lucky-tool-mcp/src/index.ts) —— `mcp_auth` 子插件。
- [`../lucky-tool-persona/src/index.ts`](../lucky-tool-persona/src/index.ts) —— `edit_persona` 子插件。
- [`../../packages/core/tools/src/index.ts`](../../packages/core/tools/src/index.ts) —— 每个子插件都会读取的 `defineTool` 与 `ToolMeta` 侧表。
- [`../../packages/live2d/live2d/src/tools.ts`](../../packages/live2d/live2d/src/tools.ts) —— `LIVE2D_TOOLS` 声明与舞台挂接契约。
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) —— 组合行及其邻居。
- [根 README](../../README.md) —— 后端、桌面客户端与 dsh 宿主如何关联。

-----

<a id="model-experience"></a>
## 模型体验

### lucky 的内置工具

#### 模型看到什么

六个工具定义，由各子插件组装：`mcp_auth`（一个必填字符串 `server`）、`edit_persona`（五个可选字段，至少填一个），以及舞台工具 `live2d_expression`、`live2d_expression_stack_control`、`live2d_set_param` 与 `play_motion`。每个都带着其声明写下的描述，包括它为什么存在、返回什么。

#### Token 影响

在注册存续期内，每个已注册工具为每次请求贡献一份定义 —— 描述加参数 schema。本包不添加任何提示词段落与系统提示词文本；属于它的只有这些工具行。

#### KV Cache 影响

定义在注册存续期内固定，因此稳定的目录会复现稳定的工具前缀。一次注册或注销（一次 Live2D 开关、一次宿主重启）会改变集合，前缀随之重建一次。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制描述本包今天不做什么。

- **子插件挂载失败只是一行日志** —— 插件挂载不上的工具就是不在目录里、也不在控制台列表里，下次启动之前没有任何东西会重试它。
- **工具集是静态的** —— `TOOL_PLUGINS` 是模块常量，因此一个工具只能通过加进这里并重建插件 lib 才能加入；没有运行时新增。
- **设置开关只到得了 Live2D 子插件** —— 工具路由会为每个工具记录 `enabled`，但只通过 `luckyLive2dTools` 推送注册重同步，因此禁用 `mcp_auth` 或 `edit_persona` 不会改变模型看到的任何东西。
- **冲突是静默的** —— 当 dsh 自带定义已占用某个名字时，子插件直接跳过且不告警；该工具保持 dsh 的行为。
- **卡片投影是重复的** —— 同一对 `toDefinition`/`presentCallOf` 存在于每个子插件里，且 Live2D 那一份的 schema 转换与另外两份不同。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

两条红线。`name` 必须等于包名（`@lucky/dsh-tools`），否则 dsh 永远不会加载这一行；`inject = ['tools']` 是子插件 apply 时注册表必然存在的保证。第二条是 Live2D 子插件里的 schema 投影：它走 zod 自己的 emitter，随后做一次 `JSON.parse(JSON.stringify(…))` 往返，因为 emitter 会在 `~standard` 键下留一个 Standard-Schema 载体对象，它不是无损 JSON，而 dsh 会拒绝投影任何参数里带它的工具 —— 控制台于是一个工具都读不到。另外两个子插件用的是 `zod-to-json-schema` 加 `target: 'openApi3'` 并剥掉 `$schema`；这个差异是真实存在的，在"统一"这三个模块之前值得先知道。卡片投影本身在三个子插件里是刻意复制的（模块图不同，而元数据表的消费方就这三个），因此卡片形状的任何改动都必须落到三处，否则卡片会按工具分化。

</details>
