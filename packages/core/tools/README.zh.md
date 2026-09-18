---
description: "后端、桌面渲染器与 dsh 工具插件共用的工具契约：工具作者在此声明一次，维护者靠它让声明与渲染保持一致。"
kind: "package-reference"
---

# @lucky/tools

[English](README.md) | 中文

## 概要

用 `@lucky/tools` 把工具声明一次，让每棵树都读到同一份声明。它提供 `defineTool` —— 基于 zod schema 的工具体加身份信息，参数类型从 schema 推导 —— 以及客户端工具卡片读取的 `ToolMeta` 渲染提示旁表。它不含任何工具体、不做注册、不做执行、也不依赖 dsh：dsh 工具插件把 `LuckyTool` 投影成 dsh 的 `ToolDefinition` 并注册进 `ctx.tools`，后端把工具体留在 `*.tool.ts` 模块里，桌面则把 Live2D 舞台工具声明在这里，因为它们的执行体跑在宠物渲染器里。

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

凡是要声明工具的地方都按包名引入。目前有三棵树这样做：后端的 `*.tool.ts` 模块（位于 `@lucky/mcp`、`@lucky/persona`）、`@lucky/live2d` 里的 Live2D 舞台工具声明（其函数体跑在桌面渲染进程里），以及负责注册的 `@lucky/dsh-tool-*` 插件。

### 何时选择它

凡是模型会当作工具调用的东西都用它，因为身份、schema 与渲染提示属于同一份声明。非模型可见的辅助函数不要用它：本包不带运行时，比起一个普通对象也不多给什么 —— 从不注册工具的消费者没有理由依赖它。

### tools 给你什么

- **一个工厂。** `defineTool(fn, opts)` 接收工具体与身份信息（`name`、`description`、一个 zod `schema`），返回 `LuckyTool<S>`，其 `invoke(args, config?)` 就是那个工具体；`args` 的类型是 `z.infer<S>`，所以工具体读字段时不需要再标注类型。
- **一份调用配置。** `ToolRunConfig` 是工具体拿到的取消与绑定信息：`signal`（dsh 侧的注册总会传入 `exec.signal`）与 `configurable.sessionId`（仅当调用方绑定了会话时存在）。
- **一张渲染提示表。** `ToolMeta` 既是接口也是装饰器：`defineTool(fn, opts, ToolMeta({ … }))` 或 `ToolMeta({ … })(defineTool(…))` 会把条目以工具自身的名字写进 `toolMeta`，并原样返回同一个工具对象。

| `ToolMeta` 字段 | 含义 |
|---|---|
| `displayKeys` | 从工具参数中取出作为卡片标签的键，例如 `["command"]` |
| `customLabel` | 优先级高于 `displayKeys` 的标签提取函数，用于需要组合多个字段的标签；返回 `""` 时回退到 `displayKeys` |
| `mutates` | 卡片把该调用渲染为 `edit` |
| `readOnly` | 卡片把该调用渲染为 `read` |

各消费者对提示如何变成卡片是一致的：`bash` 是 `execute`；否则 `mutates` 是 `edit`、`readOnly` 是 `read`、两者都没有是 `other`。标签取 `customLabel(args)` 返回的非空字符串，否则由 `displayKeys` 的非空值以空格连接而成。

### 可观察的成功与失败

用 `defineTool` 声明的工具原样携带自己的 schema；负责注册的插件用 `zod-to-json-schema` 转换它，转换抛错时回退到开放的 `{ type: 'object', properties: {} }`，因此即使 schema 无法投影，声明也总能注册成功。`ToolMeta` 作用于工具时返回同一个对象，所以装饰器既能配合 `export const`，也能直接在交给注册的对象上调用。读取一个没人声明过的名字的 `toolMeta[name]` 得到 `undefined`，插件据此渲染成不带类型的裸工具名，而不是当作失败。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节说明一份声明如何抵达三个消费者；可观察的契约见 [使用本包](#use-this-package)。

### 设计理念

按归属拆分：契约拥有身份、zod schema 与渲染提示；宿主拥有 schema 投影、注册与执行；客户端拥有卡片。这也是本包只有一个运行时依赖（`zod`）、完全不依赖 dsh 的原因 —— 既没有 dsh 也没有宿主的桌面渲染器，引入的是与插件相同的模块。因此工具的*工具体*放在它能运行的地方：服务端工具放在后端的模块图里，舞台工具放在宠物渲染器里（其宿主侧工具体只返回存根）。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 全部契约：`defineTool`、`LuckyTool`、`ToolRunConfig`、`ToolMeta` 接口与装饰器，以及 `toolMeta` 旁表 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

契约不够用时读这些：

- [agent 包](../agent/README.md) —— 调用这些工具的面向 agent 的表面（派发、注册表、wire）。
- [core 域地图](../README.md) —— core 域持有什么，以及哪些东西它刻意留给 dsh。
- [session 包](../../session/session/README.md) —— `ToolRunConfig` 可能携带的会话 id，以及调用落入的会话记录。
- [Monorepo 指南](../../../CLAUDE.md) —— 三棵消费者树的位置，以及工具如何被投影到 `ctx.tools`。

-----

<a id="model-experience"></a>
## 模型体验

通过消费者间接体现。模型看到的每个工具的名字、描述与 JSON Schema，来自插件对其 zod `schema` 的推导；`ToolMeta` 字段只属于客户端，永远不会到达模型。本包自身不向提示词添加任何内容。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了契约何时不合适。它们是本包当前的约束，不是任务清单。

- **提示表以工具名为键且是进程全局的** —— 同名声明的两个工具共用一个条目，后写覆盖先写，且没有注销机制或按作用域区分的版本。
- **装饰器只改表、不改对象** —— 它返回被传入的那个工具，所以声明本身不会被就地标注；忽略返回值的调用方也能写入条目，这让漏赋值变得无声。
- **zod schema 只被投影，不被解析** —— 参数校验属于消费者（dsh 会校验生成的参数 schema）；想要已解析入参的工具体必须自己解析。
- **不注册、不执行** —— 本包无法向宿主挂载任何东西，除自己声明的类型外，它不知道会话、信号或卡片为何物。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

契约刻意做成纯数据，好让渲染器无需宿主即可引入；这也是旁表是一个普通的可变 record、而不是带销毁协议的注册表的原因。待解的问题是：当第二个消费者需要在挂载时覆盖某个提示时，提示表是否应该移到注册对象上（从而变成按作用域、可销毁的）。

</details>
