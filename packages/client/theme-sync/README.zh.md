---
description: "内置浏览器插件：在 Lucky 各窗口与后端 theme RPC 之间同步共享的亮/暗/跟随系统主题偏好。"
kind: "package-reference"
---

# @lucky/theme-sync

[English](README.md) | 中文

## 概述

`@lucky/theme-sync` 让每个 Lucky 窗口的亮/暗/跟随系统偏好与引擎持久化的主题设置保持一致。启动时它通过 `theme` RPC 命名空间读取后端模式并采纳到主题运行时；用户切换主题时，通过 `theme.set` 写回。dsh 的 agents 窗口中的更改会以 `theme.changed` 事件到达，并被采纳而不再回写。首次宿主调用推迟一个任务周期，使本地持久化的模式（`localStorage` 键 `dsh:theme-mode`）先完成绘制，再加载懒加载的远程栈。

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

无需配置：web 构建把它组合为所有窗口的内置插件（`"lucky": { "client": { "platform": "web", "windows": ["*"] } }`，导出 `./client` → `src/client.ts`）。它加载于主文档与托盘入口；专门的 `ask.html` 与 `approval.html` 入口只启动主题插件和各自的窗口插件。插件通过 `@lucky/ui-theme/theme.js` 的 `setThemeRemote` 与 `adoptRemoteMode` 绑定远程侧；模式状态、文档属性与 `ctx.theme` 服务都位于 `@lucky/ui-theme`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.ts` 导出 `name` 与 `apply(ctx)`。主体运行在 `ctx.effect` 内，用 `setTimeout(..., 0)` 把绑定推迟到窗口首帧之后；effect 的清理函数会取消定时器，并同时释放远程绑定与 socket 订阅。

启动后，`setThemeRemote` 接收 `{ read, write }`：`read()` 调用 `invokeOrNull('theme.get')`，仅接受 `light`、`dark` 或 `system`（否则返回 `null`）；`write(mode)` 发出 `invokeEnvelope('theme.set', { mode })` 而不等待结果。带 `sessionFilter: false` 的 `connectEvents` 订阅监听 `theme.changed`，把合法的 `payload.mode` 交给 `adoptRemoteMode`，只更新共享运行时而不回写。销毁时用 `setThemeRemote(null)` 清除远程绑定，后续本地切换不再写入后端。

| 文件 | 职责 |
|---|---|
| [`src/client.ts`](src/client.ts) | 插件入口：延迟绑定远程、采纳 `theme.changed`、清理 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-theme 包](../ui-theme/README.zh.md) —— 主题运行时、`setThemeRemote` / `adoptRemoteMode` 与 `ctx.theme`。
- [locale-sync 包](../locale-sync/README.zh.md) —— 面向界面语言偏好的并行同步插件。
- [api-server 包](../../api/server/README.zh.md) —— `theme.get` / `theme.set` RPC 处理器与 `theme.changed` 总线事件。

-----

<a id="model-experience"></a>
## 模型体验

无，本包不贡献模型上下文。

#### KV 缓存影响

无；本插件不发起模型调用，也不改动提示词内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明本同步何时需要特别留意。它们是当前约束，不是待办事项清单。

- 读写依赖所连接 agent 的主题设置服务（`ctx.themeSync`）；引擎未就绪或未提供该服务时，`theme.get` 返回 `null`，`theme.set` 失败，只保留本地持久化的模式。
- 模式仅限 `light`、`dark` 与 `system`；来自后端或事件的其它值会被忽略。
- 写入是不等待结果的 envelope，因此后端写入失败不会反馈到窗口，本地选择会一直生效到下一次读取或事件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
