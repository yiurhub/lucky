---
description: "内置浏览器插件：在 Lucky 各窗口与后端 locale RPC 之间同步共享的界面语言偏好。"
kind: "package-reference"
---

# @lucky/locale-sync

[English](README.md) | 中文

## 概述

`@lucky/locale-sync` 让每个 Lucky 窗口的界面语言与引擎持久化的 locale 设置保持一致。启动时它通过 `locale` RPC 命名空间读取后端语言并采纳到共享的客户端 i18n store；用户选择语言时，通过 `locale.set` 写回。在 dsh 自带设置界面等其他位置做出的更改会以 `locale.changed` 事件到达，并被采纳而不再回写。首次宿主调用推迟一个任务周期，使本地持久化的语言（`localStorage` 键 `dsh:locale`）先完成绘制，再加载懒加载的远程栈。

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

无需配置：web 构建把它组合为所有窗口的内置插件（`"lucky": { "client": { "platform": "web", "windows": ["*"] } }`，导出 `./client` → `src/client.ts`）。它加载于主文档与托盘入口；专门的 `ask.html` 与 `approval.html` 入口只启动主题插件和各自的窗口插件。插件通过 `@lucky/client-runtime/i18n.js` 的 `bindLocaleRemote` 与 `adoptRemoteLocale` 绑定远程侧。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.ts` 导出 `name` 与 `apply(ctx)`。主体运行在 `ctx.effect` 内，用 `setTimeout(..., 0)` 把绑定推迟到窗口首帧之后；effect 的清理函数会取消定时器，并同时释放远程绑定与 socket 订阅。

启动后，`bindLocaleRemote` 接收 `{ read, write }`：`read()` 调用 `invokeOrNull('locale.get')`，仅接受合法的语言 id（否则返回 `null`）；`write(locale)` 发出 `invokeEnvelope('locale.set', { locale })` 而不等待结果。带 `sessionFilter: false` 的 `connectEvents` 订阅监听 `locale.changed`，把合法的 `payload.locale` 交给 `adoptRemoteLocale`，只更新本地 store 而不回写。同一来源的窗口通过共享语言键上的 `storage` 事件保持一致。

| 文件 | 职责 |
|---|---|
| [`src/client.ts`](src/client.ts) | 插件入口：延迟绑定远程、采纳 `locale.changed`、清理 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [client-runtime 包](../runtime/README.zh.md) —— i18n store、`bindLocaleRemote`、`adoptRemoteLocale` 与远程 RPC 客户端。
- [theme-sync 包](../theme-sync/README.zh.md) —— 面向亮/暗/跟随系统偏好的并行同步插件。
- [api-server 包](../../api/server/README.zh.md) —— `locale.get` / `locale.set` RPC 处理器与 `locale.changed` 总线事件。

-----

<a id="model-experience"></a>
## 模型体验

无，本包不贡献模型上下文。

#### KV 缓存影响

无；本插件不发起模型调用，也不改动提示词内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明本同步何时需要特别留意。它们是当前约束，不是待办事项清单。

- 读写依赖所连接 agent 的语言设置服务（`ctx.localeSync`）；引擎未就绪或未提供该服务时，`locale.get` 返回 `null`，`locale.set` 失败，只保留本地持久化的语言。
- 语言 id 按 BCP 47 风格的模式 `^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$` 校验；非法值会被静默丢弃，没有用户可见提示。
- 写入是不等待结果的 envelope，因此后端写入失败不会反馈到窗口，本地选择会一直生效到下一次读取或事件。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
