---
description: "lucky 的通用会话控制台接缝的 dsh 适配器：把 dsh 会话日志门面发布为 AgentSessionConsoleService（ctx.sessionConsole），供会话页读取。"
kind: "package-reference"
---

# @lucky/dsh-sessions

[English](README.md) | 中文

## 概述

`@lucky/dsh-sessions` 是 `AgentSessionConsoleService` 的 dsh 实现。dsh 拥有持久会话日志——header、`session/title` 事件、模型选择投影和 token meter 都在它的会话存储里——而 `@lucky/session` 已把这份日志折成 lucky 的读模型。本插件把该门面发布为 `ctx.sessionConsole`，会话页的路由因此只面对一个引擎无关的形状，其他 agent 适配器也能在自己的存储上实现同一接缝。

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

bundle patch 把它挂成 `lucky-sessions` 行，无需其他配置。它等待 dsh 的会话服务（`inject: ['sessions', 'sessionController', 'sessionPersistence', 'sessionProjections']`）并 provide `ctx.sessionConsole`。

| 方法 | dsh 操作 |
|---|---|
| `list({ light })` | `listSessions()` / `listSessionsLight()`——完整折叠或仅 header 的列表 |
| `get(id)` / `create(request)` / `remove(id, caller)` / `reset(id)` / `isDeleted(id)` | 基于 dsh 日志的会话生命周期 |
| `setModel(id, modelId)` / `setEffort(id, effort)` | dsh 自己的模型选择与 effort 词表 |
| `views(id)` / `stats(id, views?)` / `reasoning(modelId?)` / `firstPrompt(id)` | dsh 的投影（blank 位、上下文压力、token meter）折成 lucky 的读模型 |
| `archivedMessages` / `archivedMessagePage` | 详情视图与聊天界面翻页用的转录窗口 |
| `deleteMessage` / `truncateFromMessage` / `replaceMessage` | 只追加日志的占位实现；dsh 日志不能改写历史 |

### 何时选择它

只要连接的 agent 是 dsh——默认情况——就用它。其他 agent 适配器实现同一个 `AgentSessionConsoleService`，路由和控制台代码无需改动。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

- **日志归 dsh。** 这里不创建任何会话存储；门面通过 `@lucky/session` 读写运行中的 dsh 树，其折叠逻辑（`config`、`messages`、`stats`）就是原样搬到接缝后的既有逻辑。
- **记录保持不透明。** 契约返回引擎记录；路由把它们映射成 lucky 窗口已经在用的 wire 类型，接缝不新增第二套呈现层。
- **一个接缝，两种引擎。** `plugins/lucky-bundle/cordis.patch.yml` 为 dsh 挂载本行；非 dsh provider 实现同一接口，会话页随之跟随。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) —— 本插件实现的 `AgentSessionConsoleService` 契约。
- [`@lucky/session`](../../packages/session/session/src/index.ts) —— 适配器委托的 dsh 会话日志门面。

-----

<a id="model-experience"></a>
## 模型体验

没有面向模型的表面：接缝服务于控制台的会话页。回合、工具与提示词段仍归引擎自己的行。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **dsh 树必须在运行。** 服务 provide 在已启动的树上；host 启动期间路由报告引擎不可用。
- **归档会话保持归档。** dsh 的删除是单向 workspace 归档；`isDeleted` 报告它，创建会拒绝已用掉的 id。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

契约表面刻意等于会话页的操作集。新能力加进 `AgentSessionConsoleService` 并在此实现（以及每个其他适配器），绝不在路由侧直接导入 dsh 内部。

</details>
