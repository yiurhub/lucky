---
description: "从 lucky 后端到 dsh Web UI 的会话导航桥 —— 宿主自有 web 服务器上的一条取走即清空路由，加上把交回的会话打开的浏览器半。"
kind: "package-reference"
---

# @lucky/dsh-bridge

[English](README.md) | 中文

## Summary

`@lucky/dsh-bridge` 只搬运一件事 —— "打开这个会话" —— 从 lucky 的后端到 dsh Web UI，别的什么都不做。这个请求无法搭上 dsh 的转发事件白名单（一个仓外插件无法扩展的闭集），而客户端面的插件与自己的宿主面之间也没有私有通道，于是桥改用两半都能触及的唯一接缝：在 dsh 自己的 web 服务器上注册的一条命名路由。宿主半在内存里持有一个待处理会话 id，取走即清空地交出去；浏览器半因为包声明了 `dsh.client` 而被装进 dsh Web 客户端，它轮询该路由，并对拿到的结果调用 `ctx.uiWorkspace.openSession`。任何导航状态都不落盘，页面里也没有暴露给外部调用者的东西。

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

dsh 插件行由 bundle patch 声明，而非本包：

```yaml
- id: lucky-bridge
  name: '@lucky/dsh-bridge'
```

装上这一行就是全部配置：插件生效时宿主半挂上自己的路由并发布 `luckyBridge` 服务，而浏览器半随 dsh Web 客户端自身的 bundle 加载而抵达。没有配置项，也没有磁盘状态。

### 何时选用

只要在 lucky 自己的会话列表里的一次点击应该落到 dsh Web UI 中的那段对话，就该用它。它刻意做得极小且单向：它不开窗口，不知道"会话列表"是什么，除了被要求打开的 id 之外不携带任何数据。

### 两侧

**宿主侧。** `LuckyBridgeService`（`luckyBridge`）只有两个方法：`setPending(sessionId)` 记下下一次轮询该打开的会话，`takePending()` 把它交出去并清空。30 秒内无人认领的请求读作空 —— 一次点击不该去导航一个要几分钟后才启动起来的页面。那次轮询之前的第二次 `setPending` 会替换第一次，因为用户最近一次点击才是意图。

**路由。** `GET /lucky/session-open` 回答 `{ sessionId }`（没有待处理时为 `null`）。其它方法回答 405。响应带 `cache-control: no-store`。

**浏览器侧。** `client.js` 通过 dsh 自己的客户端加载器注册（`window.__ModuleLoader__.load`，id 等于包名），并每秒轮询同一个路径。它把收到的内容经 `ctx.uiWorkspace.openSession(sessionId)` 打开；打开失败会被捕获并记日志，因为轮询必须比它活得久。宿主已停或仍在启动会让这次 fetch 失败，下一拍会重试。

**后端侧。** 记录请求的路由是会话路由里的 `POST /api/v1/sessions/:id/dsh-open`：存储里没有该 id 时 `404`，id 记下后 `{ok:true}`，记不下时 `{ok:false, reason}`（`host-down`、`bridge-absent`、`error`）—— 后者是调用方"保持原样"的信号。桌面的会话列表调用它，并无论如何都打开 agents 窗口，因此桥缺失或仍在启动都让今天的行为保持不变。

### 可观测的成功与失败

落地的一次点击除了 dsh 页面发生导航之外没有任何用户可见的确认：按设计，请求在两端都是静默的。记不下的点击同样静默 —— `ok:false` 加一个原因，绝不是用户会看到的错误。dsh 已不认识的 id 会在 `openSession` 内部大声失败，并被轮询兜住，因此一个坏请求无法让循环停下。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释桥为什么长这样；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

- **用一条命名路由，因为别的都够不着。** dsh 的转发事件白名单对仓外插件是关闭的，而同一个插件的两个面之间没有私有通道；宿主自己的 web 服务器是两边都能寻址的唯一界面。
- **取走即清空，而不是队列。** 一次点击意味着一次导航，取走请求的那次轮询就是清空它的那次 —— 之后的任何轮询都无法重复打开同一个会话。
- **磁盘上什么都不留。** 待处理请求最多在服务实例里活 30 秒；宿主重启会丢下它，而这对一次用户已经看到失败的导航来说正是正确的结果。
- **客户端半是静态 bundle，不是构建产物。** 包的 `exports` 映射把 `./client` 指向 `client.js`，因为 dsh Web 客户端就是原样加载它的；它不从 dsh 的客户端模块里取任何东西，这正是工厂的 `require` 参数用不上的原因。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `name`、`inject: ['webServer']`、带 `setPending` / `takePending` 与 30 秒 TTL 的 `luckyBridge` 服务、JSON 回复辅助函数，以及路由注册 |
| [`client.js`](client.js) | 浏览器半：模块加载器注册、每秒一次的轮询，以及带定时器清理的 `uiWorkspace.openSession` 调用 |

### 轮询

定时器由 `ctx.effect` 拥有，因此处置该插件 fiber 时会连同其它一切一起清掉它。轮询在三个层次上兜住自己的失败 —— fetch 失败即返回、下一拍重试；非 OK 响应同理；抛错的 `openSession` 按次捕获 —— 这正是让一个已被删除的会话 id 无法阻断后续所有导航的原因。

Electron 会节流隐藏窗口里的定时器，因此 agents 窗口在关闭时轮询慢于每秒一次是预期行为，不是缺陷。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

包级契约不够用时，读这些：

- [`packages/api/server/src/routes/session/sessions.ts`](../../packages/api/server/src/routes/session/sessions.ts) —— `POST /api/v1/sessions/:id/dsh-open`，请求的记录方。
- [`packages/client/runtime/src/apis/sessions.ts`](../../packages/client/runtime/src/apis/sessions.ts) —— `openSessionInDsh`，尽力而为的调用方。
- [`packages/client/ui-settings/src/sessions-panel.tsx`](../../packages/client/ui-settings/src/sessions-panel.tsx) —— 发出请求并打开 agents 窗口的那次点击。
- [`plugins/lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) —— 挂载本插件的那一行。
- [根 README](../../README.md) —— 后端、桌面客户端与 dsh 宿主如何关联。

-----

<a id="model-experience"></a>
## 模型体验

无 —— 没有提示词面、没有工具、没有任何模型可见的文本。桥在两个用户界面之间搬运一个会话 id，回合从不参与其中。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>


这些限制描述桥今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **同时只有一个待处理请求** —— 第一次轮询之前的第二次点击会替换它；没有队列，也没有历史。
- **请求 30 秒后过期** —— 启动得比这更晚的页面永远看不到它，宿主侧也不会重试。
- **取走即清空意味着单消费者** —— 有多个 dsh Web 客户端同时轮询时，一次请求只会被其中一个拿到；这是有意为之，但当第二个窗口看起来无视点击时值得知道。
- **宿主重启后什么都不剩** —— 待处理 id 在内存里，宿主重启时在途的请求就是丢了。
- **处理器除方法之外什么都不检查** —— dsh 的路由表按处理器写的原样提供命名路由，因此桥没有加任何按调用方的校验：能打到 dsh web 服务器该路由的人都能读到、并消费掉一个待处理会话 id。
- **客户端半需要 dsh 的 Web 客户端** —— 它通过 `window.__ModuleLoader__` 注册并注入 `uiWorkspace`，在任何其它宿主里都不起作用。
- **没有确认回路** —— 后端只知道请求是否被**记录**，从不知道 dsh 页面是否真的打开了那个会话。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是面向维护者的工作上下文，明确不具备权威性 —— 已发布的行为与限制以上文各节及代码为准。唯一的维护坑是路由路径在两半里都是字面量（宿主的 `src/index.ts` 与客户端 bundle），因为没有任何东西能跨 tsx/bundle 边界 import；改了其中一处而没改另一处，桥会在双方都不报错的情况下悄悄失效。本包在仓库里还有一处不寻常：它出的是一份手写的浏览器 bundle 而不是构建产物 —— `client.js` 被 dsh Web 客户端原样消费，所以它必须保持零依赖，并保持 dsh 期望的模块加载器形状。

</details>
