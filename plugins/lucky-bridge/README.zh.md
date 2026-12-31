---
description: "通往 dsh Web UI 的会话导航桥 —— 一个纯客户端的 dsh bundle，把 dsh 自己的会话导航暴露成页面全局，供桌面 shell 执行。"
kind: "package-reference"
---

# @lucky/dsh-bridge

[English](README.md) | 中文

## 概述

`@lucky/dsh-bridge` 只搬运一件事 —— "打开这个会话" —— 从 lucky 控制台的一次点击到 dsh Web UI，别的什么都不做。导航状态住在 dsh 页面内部：`uiWorkspace` 是页面自己的 cordis 上下文里的服务，宿主进程摸不到，别的窗口也摸不到。所以本插件的全部载荷就是它的浏览器半 —— 因为包声明了 `dsh.client` 而被装进 dsh Web 客户端 —— 它把 dsh 自己的 `ctx.uiWorkspace.openSession` 暴露成一个页面全局。桌面 shell 是 agents 窗口的主人，控制台的点击到达时用 Electron 的 `executeJavaScript` 调这个全局：调用在页面内部、跑在 dsh 自己的服务上。没有路由、没有轮询、没有落盘状态。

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

dsh 插件行由 bundle patch 声明，而非本包：

```yaml
- id: lucky-bridge
  name: '@lucky/dsh-bridge'
```

装上这一行就是全部配置：浏览器半随 dsh Web 客户端自身的 bundle 加载而抵达。宿主面不挂载任何东西。没有配置项，也没有磁盘状态。

### 何时选用

只要在 lucky 自己的会话列表里的一次点击应该落到 dsh Web UI 中的那段对话，就该用它。它刻意做得极小且单向：它不开窗口，不知道"会话列表"是什么，除了被要求打开的 id 之外不携带任何数据。

### 两侧

**浏览器侧。** `client.js` 通过 dsh 自己的客户端加载器注册（`window.__ModuleLoader__.load`，id 等于包名），在其 fiber 存续期间设置 `window.__OPEN_SESSION__ = (sessionId) => ctx.uiWorkspace.openSession(sessionId)`，随后以 `console.debug('__lucky_bridge_ready__')` 标记宣告就绪。仅此而已 —— 没有定时器，没有 fetch。

**Shell 侧。** 控制台点击调 `openSessionInDsh(id)`（`@lucky/client-runtime/apis/sessions`）：有 shell 时是一次桥调用（`shell.dsh.openSession`），主进程开或聚焦 agents 窗口，随后在 dsh 视图里执行页面全局（若桥已宣告就绪）；首次打开的点击会先把 id 入队，等标记到达后执行（30 秒过期）。没有 shell（浏览器标签页）时，点击打开 dsh UI 自己的 URL，由其恢复逻辑决定显示什么。

### 可观测的成功与失败

落地的一次点击除了 dsh 页面发生导航之外没有任何用户可见的确认：按设计，请求在两端都是静默的。一个在 30 秒等待内始终没宣告桥的 dsh 应用会让窗口停在自己的恢复逻辑上 —— 点击退化为"打开 agents 窗口"，绝不报错。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释桥为什么长这样；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

- **一个页面全局，因为导航住在页面里。** dsh 的转发事件白名单对仓外插件是关闭的（远端事件注册是单源的，被 dsh 自己的 api-remotes 插件占着），宿主侧没有任何服务能导航页面，页面也没有别的入口 —— 但 lucky 的客户端 bundle 合法地拿到页面的 `ctx`，shell 也合法地能在自己拥有的窗口里执行。这两个接缝接起来就是整座桥。
- **id 以 JSON 字面量搭载，绝不是代码。** 主进程把 `JSON.stringify(sessionId)` 嵌进执行的脚本；页面侧收到的是一个字符串。
- **磁盘上不留，网络上不走。** 不挂路由、不发请求；插件完全无状态。
- **客户端半是静态 bundle，不是构建产物。** 包的 `exports` 映射把 `./client` 指向 `client.js`，因为 dsh Web 客户端就是原样加载它的；它不从 dsh 的客户端模块里取任何东西，这正是工厂的 `require` 参数用不上的原因。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`client.js`](client.js) | 浏览器半：模块加载器注册，以及包着 `ctx.uiWorkspace.openSession` 的页面全局 |
| [`src/index.ts`](src/index.ts) | 插件形状 —— `name`、空的 `Config`、no-op 的 `apply`（客户端 bundle 就是插件的全部） |

### 调用路径

控制台点击 → `openSessionInDsh` → `shell.dsh.openSession`（桥 IPC）→ 主进程 `dsh:open-session` 处理器 → `openWindow('agents')` → 对 dsh 视图 `executeJavaScript` → `window.__OPEN_SESSION__(id)` → `ctx.uiWorkspace.openSession(id)`。桥尚未挂载时，主进程（`apps/desktop/src/agents-dsh.ts`）把 id 入队并在 `__lucky_bridge_ready__` 控制台标记到达时执行，30 秒过期。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

包级契约不够用时，读这些：

- [`apps/desktop/src/agents-dsh.ts`](../../apps/desktop/src/agents-dsh.ts) —— `registerDshOpenSession`，持有重试的 shell 半。
- [`packages/client/runtime/src/apis/sessions.ts`](../../packages/client/runtime/src/apis/sessions.ts) —— `openSessionInDsh`，点击的入口。
- [`packages/client/ui-settings-sessions/src/sessions-panel.tsx`](../../packages/client/ui-settings-sessions/src/sessions-panel.tsx) —— 那次点击本身。
- [`plugins/lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) —— 挂载本插件的那一行。
- [根 README](../../README.md) —— 后端、桌面客户端与 dsh 宿主如何关联。

-----

<a id="model-experience"></a>
## 模型体验

无 —— 没有提示词面、没有工具、没有任何模型可见的文本。桥在两个用户界面之间搬运一个会话 id，回合从不参与其中。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制描述桥今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **只有桌面能导航** —— 没有 shell（浏览器标签页）时，点击打开的是 dsh UI 自己的 URL，走页面的恢复逻辑，而不是被请求的那个会话：那个上下文里没有 lucky 够得着的页面。
- **启动慢于 30 秒的页面丢掉这次点击** —— 重试窗口耗尽即丢弃请求；窗口停在自己的恢复逻辑上。
- **没有确认回路** —— 调用方只知道页面有没有执行全局，从不知道会话是否真的打开了（dsh 已不认识的 id 会在 `openSession` 内部抛错，由页面侧兜住）。
- **客户端半需要 dsh 的 Web 客户端** —— 它通过 `window.__ModuleLoader__` 注册并注入 `uiWorkspace`，在任何其它宿主里都不起作用。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是面向维护者的工作上下文，明确不具备权威性 —— 已发布的行为与限制以上文各节及代码为准。唯一的维护坑是全局名在三处是字面量（客户端 bundle、主进程执行的脚本，仅此两处 —— preload/contracts 面命名的是 IPC 通道，不是全局名）；改了其中一处而没改另一处，桥会在双方都不报错的情况下悄悄失效。本包在仓库里还有一处不寻常：它出的是一份手写的浏览器 bundle 而不是构建产物 —— `client.js` 被 dsh Web 客户端原样消费，所以它必须保持零依赖，并保持 dsh 期望的模块加载器形状。

</details>
