---
description: "在 dsh 宿主上下文上直接提供 lucky 的宿主服务——ctx.tray、ctx.personas、ctx.adapters 与 ctx.luckyConfig——把 lucky 的总线事件转发到 Cordis 上下文，并把 dsh 的 plugin-manager 事件转发到 lucky 的总线。"
kind: "package-reference"
---

# @lucky/plugin-host

[English](README.md) | 中文

## 概述

`@lucky/plugin-host` 是在宿主上下文上直接提供 lucky 产品服务的 dsh 行：`ctx.tray`（托盘行注册表）、`ctx.personas`（角色卡）、`ctx.adapters`（registry 来源与适配器）与 `ctx.luckyConfig`（热重载的 lucky 配置）。它把 lucky 的进程事件总线转发到 Cordis 上下文，宿主插件按 dsh 习惯用 `ctx.on(...)` 订阅；同时把 dsh 的 `plugin-manager/install-state`、`plugin-manager/install-log` 与 `plugin-manager/changed` 事件转接到 lucky 事件总线，让控制台的实时安装日志与 `plugins:changed` 刷新走同一个 socket。`builtinLuckyPlugins()` 从各内置包清单列出 `@lucky/cc-switch`、`@lucky/tts-default` 与 `@lucky/stt-default` 供插件清单使用；`./tray.js` 子路径持有宿主插件贡献的托盘行注册表。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

lucky bundle patch 把它挂成 `lucky-host` 行。宿主插件是安装进当前 profile 的普通 dsh Cordis 插件；它们的行在 `inject` 里声明读取的服务名（如 `['tray']`、`['adapters']`），并把 `ctx.tray`、`ctx.personas`、`ctx.adapters`、`ctx.luckyConfig` 与 dsh 上下文自带的服务（`ctx.tools`、`ctx.skills`、`ctx.sessionConsole`、`ctx.logger`、`ctx.on`）并排使用。已安装的 lucky 插件由 dsh 自己的 profile 加载器组合，安装/更新/选择走 dsh 的 `PluginManager`。

### 何时选用

每个 lucky 组合都需要它：没有这一行 `ctx.tray`、`ctx.personas`、`ctx.adapters` 与 `ctx.luckyConfig` 就缺席，注入其中任一个的宿主插件行都不会 apply。它不接受选项，也不拥有自己的配置——它暴露的是其他包已经拥有的服务。

### 这一行提供什么

| 上下文服务 | 来源 |
|---|---|
| `ctx.tray.register(item, click?)` | 托盘行注册表；返回 disposer |
| `ctx.personas.list()` / `.get(id)` | 经 `@lucky/persona` 读取角色卡 |
| `ctx.adapters.register(reg)` / `.registerSource(source)` | registry 适配器与来源注册（`@lucky/registry`） |
| `ctx.luckyConfig.get()` | 实时、热重载的 lucky 配置（`loadConfig()`） |

profile 目录、日志、事件与 agent 服务不做包装：宿主插件直接用 dsh 自带的 `ctx.profileContext.dir`、`ctx.logger`、`ctx.on(...)`，以及已在 `ctx` 上的 agent 服务树（`ctx.tools`、`ctx.skills`、`ctx.agents`、`ctx.sessionConsole`……）。

### 这一行转发什么

| dsh 事件 | lucky 总线事件 / Cordis 事件 |
|---|---|
| `plugin-manager/install-state` | lucky 总线 `plugin-manager:install-state`，`{ requestId, state: phase }` |
| `plugin-manager/install-log` | lucky 总线 `plugin-manager:install-log`，每个非空行一条，`{ requestId, line }` |
| `plugin-manager/changed` | 清空托盘行，然后 lucky 总线 `plugins:changed`，`{}` |
| lucky 总线事件（`onAny`） | 转发到 Cordis 上下文，使 `ctx.on('plugins:changed', …)`、`ctx.on('session:active-changed', …)` 等可用 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节说明这一行接线了什么；可观察契约见 [使用本包](#use-this-package)。

### 设计理念

- **独立的 Cordis 服务，不是门面对象。** `Tray`、`Personas`、`Adapters` 与 `LuckyConfigStore` 各自继承 Cordis `Service` 并以自己的名字注册（`tray`、`personas`、`adapters`、`luckyConfig`）；每个都委托给拥有该事实的包（`@lucky/settings`、`@lucky/persona`、`@lucky/registry`），自己不留副本。
- **事件是翻译，不是原样转发。** dsh 的 plugin-manager 载荷变成 lucky 的扁平总线形状：安装日志块按行拆分并去尾空白、丢弃空行、忽略没有 `requestId` 的块。反方向上，lucky 的 `bus.onAny` 事件重发到 Cordis 上下文，宿主插件按 dsh 方式订阅。
- **托盘行住在模块级映射里。** `src/tray.ts` 拥有有序注册表（`order ?? 100`，再按注册顺序）、只删除自己条目的 disposer，以及每次 plugin-manager 变化时执行的清空。
- **内置元数据从清单读取。** `builtinLuckyPlugins()` 通过 `createRequire` 解析各内置包的 `package.json`，返回 `{ id, version?, description? }`。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件：四个 `Service` 类、总线/Cordis 事件桥、plugin-manager 事件转发、`builtinLuckyPlugins()` |
| [`src/tray.ts`](src/tray.ts) | 托盘行注册表：注册、列出、调用、清空 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`@lucky/agent-sdk`](../agent-sdk/README.zh.md) —— 本行实现、宿主插件读取的 `LuckyContext` 与服务接口。
- [`@lucky/plugin-manager`](../manager/README.zh.md) —— 控制台插件页背后的 profile 读取器与插件清单。
- [`@lucky/events`](../../util/events/README.zh.md) —— 被转发事件所走的过程级总线。
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) —— 挂载本插件的行。

-----

<a id="model-experience"></a>
## 模型体验

无；本包不贡献提示词段、工具定义或其他模型可见文本。

#### KV Cache 影响

无；本包从不改动模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **事件桥是单向且有损的设计** —— lucky 总线事件原样跨到 Cordis 上下文；dsh 的 plugin-manager 事件只翻译成上面列出的三种扁平 lucky 总线形状，不携带其他载荷。
- **托盘行只支持一级** —— `register` 接受可序列化的 `TrayMenuItem` 与可选点击处理；更丰富面板属于窗口插件。
- **托盘行在每次 plugin-manager 变化时清空** —— 存活的插件通过自己的 effect 重新注册，断连插件的行会消失直到它重新注册。
- **内置元数据在调用时解析** —— `builtinLuckyPlugins()` 从本包的 require 图读取三个内置包的清单；无法解析的包会在那里抛错。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

`name` 必须等于包名（`@lucky/plugin-host`），否则 dsh 不会加载这一行。转发的载荷形状是控制台监听的内容；改名总线事件或扁平化字段会静默破坏实时安装日志。托盘注册属于插件的 `ctx.effect`，所以返回的 disposer 在卸载时执行，`plugin-manager/changed` 清空映射会把已不在组合内的插件行移除。服务名声明在 `@lucky/agent-sdk` 的 `LuckyContext` 上——同一次提交里改两边，永远不要增强 `@deepseek-ai/cordis`。

</details>
