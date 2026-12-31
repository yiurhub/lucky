---
description: "在 dsh 宿主树上提供 lucky-agent 插件注入的宿主服务树 ctx.lucky，把 dsh 的 plugin-manager 事件转发到 lucky 的事件总线，并持有托盘行注册表。"
kind: "package-reference"
---

# @lucky/plugin-host

[English](README.md) | 中文

## 概述

`@lucky/plugin-host` 是在 dsh 宿主树上提供 lucky 宿主插件服务 `ctx.lucky`（profile 目录、config、events、log、agent、sessions、personas、adapters、tray）的 dsh 行。它还把 dsh 的 `plugin-manager/install-state`、`plugin-manager/install-log` 与 `plugin-manager/changed` 事件转发到 lucky 的事件总线，让控制台的实时安装日志与 `plugins:changed` 刷新走同一条 socket。`builtinLuckyPlugins()` 从清单里列出 `@lucky/cc-switch`、`@lucky/tts-default` 与 `@lucky/stt-default` 供插件清单使用，`./tray.js` 子路径则承载宿主插件贡献的托盘行注册表。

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

lucky bundle patch 把它挂成 `lucky-host` 行。宿主插件是安装进当前 profile 的 dsh 行；它们的行 `inject: ['lucky']`，并经由 `ctx.lucky` 注册。已安装的 lucky 插件由 dsh 自己的 profile loader 组合，安装/更新/选中走 dsh 的 `PluginManager`。

### 何时选用

每个 lucky 组合都需要它：没有这一行 `ctx.lucky` 就缺席，任何注入 `lucky` 的宿主插件行都不会 apply。它不接受选项，也不拥有自己的配置 —— 它只暴露其他包已经拥有的服务。

### `ctx.lucky` 暴露什么

| 成员 | 来源 |
|---|---|
| `profileDir` | 当前 profile 目录（`pluginRoot()`） |
| `config()` | 实时热重载的 lucky 配置（`loadConfig()`） |
| `events` | 进程级的 `@lucky/events` 总线 |
| `log` | 作用域日志器（`lucky-plugins`） |
| `agent()` | 引擎启动后来自 `@lucky/agent-runtime` 的实时 `AgentContext` |
| `sessions()` | 来自 agent 会话控制台的会话 id；运行时未就绪时为 `[]` |
| `personas()` / `persona(id)` | 经 `@lucky/persona` 读取的角色卡 |
| `adapters.register` / `adapters.registerSource` | registry 适配器与来源注册（`@lucky/registry`） |
| `tray.register(item, click?)` | 一行托盘菜单；返回它的 disposer |

### 该行转发什么

| dsh 事件 | lucky 总线事件 |
|---|---|
| `plugin-manager/install-state` | `plugin-manager:install-state`，载荷 `{ requestId, state: phase }` |
| `plugin-manager/install-log` | 每个非空行发一条 `plugin-manager:install-log`，载荷 `{ requestId, line }` |
| `plugin-manager/changed` | 清空托盘行，再发 `plugins:changed`，载荷 `{}` |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节说明这一行把什么接在一起；可观察契约已在[使用本包](#use-this-package)中完整说明。

### 设计理念

- **是服务门面，不是存储。** `makeServices()` 用委托给拥有各事实的包（`@lucky/settings`、`@lucky/agent-runtime`、`@lucky/persona`、`@lucky/registry`）的函数拼出 `LuckyHost`；宿主行自己不留副本。
- **事件是翻译，不是原样转发。** dsh 的 plugin-manager 载荷变成 lucky 的扁平总线形状：安装日志块按行拆分并 trim、丢弃空行、忽略没有 `requestId` 的块。
- **托盘行活在一个模块级 map 里。** `src/tray.ts` 拥有有序注册表（`order ?? 100`，再按注册顺序）、只删自己条目的 disposer，以及每次 plugin-manager 变更都会跑的清空逻辑。
- **内置元数据从清单读取。** `builtinLuckyPlugins()` 经 `createRequire` 解析每个内置包的 `package.json`，返回 `{ id, version?, description? }`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件：`ctx.provide('lucky', …)`、plugin-manager 事件转发、`builtinLuckyPlugins()` |
| [`src/tray.ts`](src/tray.ts) | 托盘行注册表：注册、列出、调用、清空 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`@lucky/agent-sdk`](../agent-sdk/README.zh.md) —— 本服务实现的 `LuckyHost` 类型，宿主插件读取它。
- [`@lucky/plugin-manager`](../manager/README.zh.md) —— `profileDir` 与插件清单背后的 profile 读取器。
- [`@lucky/events`](../../util/events/README.zh.md) —— 转发事件所走的过程级总线。
- [`@lucky/agent-runtime`](../../agent/runtime/README.zh.md) —— `agent()` 与 `sessions()` 如何抵达实时引擎。
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) —— 挂载本插件的行。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包不贡献提示词段、工具定义或任何其他模型可见文本。

#### KV Cache 影响

无；本包从不改动模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **`ctx.lucky` 在引擎就绪之前就已提供** —— `agent()` 要等运行时就绪才解析，之前会失败，而 `sessions()` 在那之前回答 `[]`；调用方必须处理未就绪状态。
- **事件转发是单向且按设计有损的** —— 它只把三个 plugin-manager 事件翻译到 lucky 总线上；除上表列出的扁平形状外不携带其他载荷。
- **托盘行只有一层** —— `register` 接受可序列化的 `TrayMenuItem` 与可选的点击处理函数；更丰富的面板属于窗口插件。
- **每次 plugin-manager 变更都会清空托盘行** —— 存活的插件通过自己的 effect 重新注册，因此已断开插件的行会在它重新注册之前消失。
- **内置元数据在调用时解析** —— `builtinLuckyPlugins()` 从本包的 require 图读取三个内置包的清单；解析不到的包会在那里抛错。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

`name` 必须等于包名（`@lucky/plugin-host`），否则 dsh 永不加载这一行。转发载荷的形状正是控制台监听的东西；改掉某个总线事件名或扁平字段，会静默弄坏实时安装日志。托盘注册属于插件的 `ctx.effect`，这样卸载时返回的 disposer 才会运行；而 `plugin-manager/changed` 清空 map，正是为了丢掉不再被组合的插件的行。

</details>
