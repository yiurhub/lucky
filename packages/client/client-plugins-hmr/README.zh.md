---
description: "内置浏览器插件：跟随后端的插件图与产物重建帧，对已提供的客户端产物做热重载。"
kind: "package-reference"
---

# @lucky/client-plugins-hmr

[English](README.md) | 中文

## 概述

`@lucky/client-plugins-hmr` 让每个已打开的窗口始终与后端的浏览器产物保持一致。它通过事件 socket 跟随后端的 `plugins.changed` 图事件与 `plugins.rebuilt` 帧（`{ id, rev }`），并把对账工作委托给客户端插件内核。重建的已安装插件 bundle 只替换该条目；重建的 `@lucky/web` 文档会整页重载，因为内置插件编译在该文档中。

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

无需配置：web 构建把它组合为所有窗口的内置插件（`"lucky": { "client": { "platform": "web", "windows": ["*"] } }`，导出 `./client` → `src/client.ts`）。专门的 `ask.html` 与 `approval.html` 入口只启动主题插件和各自的窗口插件，因此其中不包含本插件。后端的客户端产物监视（`packages/api/server/src/web-build-watch.ts`）每 500 ms 对每个已安装插件 bundle 与构建文档做一次 stat 轮询（`LUCKY_PACKAGED=1` 时为每小时），并在总线上发出 `plugins.rebuilt`；事件 socket 将其转发给每个窗口。每次 socket（重）连都会收到 `gateway.ready`，从而触发一次完整的清单对账。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.ts` 导出 `name` 与 `apply(ctx)`。逻辑位于 `ctx.effect` 内：通过 `connectEvents`（`sessionFilter: false`）订阅事件 socket，把三类事件映射为 `@lucky/client-runtime/plugins/host.js` 中的内核调用：`gateway.ready` 与 `plugins.changed` 调用 `syncInstalledPlugins()`；`plugins.rebuilt` 调用 `reloadInstalledPlugin(id, rev)`，当 `id === SHELL_ARTIFACT_ID`（`@lucky/web`）时改为 `window.location.reload()`。

内核的同步路径拉取 `/client-plugins/manifest.json`（每行带 `id`、带版本号的 `url` 与 `rev`）并比较 `rev`：未变化的条目保留运行中的 fiber，变化的只替换自身条目，移除的条目执行 dispose。重载路径先把新版本 bundle 作为 Blob 模块加载成功，再拆除旧 fiber，因此下载失败时原条目继续运行。失败按条目记录在 `installedPluginState`（`{ syncing, failures }`）中，单个插件失败不影响其他插件。

| 文件 | 职责 |
|---|---|
| [`src/client.ts`](src/client.ts) | 插件入口：订阅事件 socket，把图事件与重建帧映射为内核同步和重载调用 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [client-runtime 包](../runtime/README.zh.md) —— 插件内核、清单对账与 `installedPluginState`。
- [contracts 包](../contracts/README.zh.md) —— `SHELL_ARTIFACT_ID` 与客户端插件清单形状。
- [plugin-manager 包](../../plugin/manager/README.zh.md) —— 产生 `plugins.changed` 的 profile 插件安装、移除与图变更。
- [api-server 包](../../api/server/README.zh.md) —— 发出 `plugins.rebuilt` 的产物监视。

-----

<a id="model-experience"></a>
## 模型体验

无，本包不贡献模型上下文。

#### KV 缓存影响

无；本插件不发起模型调用，也不改动提示词内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明何时需要特别留意本插件。它们是当前约束，不是待办事项清单。

- 版本来自文件系统元数据（mtime、ctime、size），三者都不变的内容修改不会被监视发现。
- web 文档重建会整页重载；内置插件编译在该文档内，不是已安装插件图中的独立条目。
- 条目级失败只记录在 `installedPluginState` 中而不显示在界面上，损坏的 bundle 会静默保留旧条目继续运行。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
