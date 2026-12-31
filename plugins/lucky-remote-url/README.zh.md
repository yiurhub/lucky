---
description: "lucky 的通用远端 URL + 浏览器认证接缝的 dsh 适配器：把 dsh 带 token 的入口 URL 与浏览器会话认证发布为 AgentRemoteUrlService（ctx.remoteUrl）。"
kind: "package-reference"
---

# @lucky/dsh-remote-url

[English](README.md) | 中文

## 概述

`@lucky/dsh-remote-url` 是 `AgentRemoteUrlService` 的 dsh 实现。接缝与所有消费方归 lucky —— host 状态、`dsh.info` RPC、桌面 agents 窗口、浏览器打开入口、lucky web 的认证门与远程地址登录都只负责调用和展示结果。dsh 适配器用 dsh 自己的 URL token 设计回答：触发 dsh 的 `webserver/entry-url` 贡献点（由 dsh 的 authentication-token 插件返回 `connection.authenticatedUrl(baseUrl)`），把 `?token=` → 签名 cookie 的交换经本地 webServer 交给 dsh 已注册的 `webserver/request` 处理器，并通过 dsh 的 `connection:authentication` 校验会话 cookie。其他 agent 适配器可用自己的 token 方案实现同一接口。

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

bundle patch 把它挂成 `lucky-remote-url` 行。它注入 dsh 的 `webServer` 并 provide `ctx.remoteUrl`。

| 方法 | dsh 操作 |
|---|---|
| `entryUrl(baseUrl?)` | 为 `baseUrl ?? webServer.getOrigin()` 触发 `webserver/entry-url`，返回 open 入口的带 token URL，没有则 null |
| `authenticatedUrl(baseUrl)` | 当入口带 `token` 查询时返回 `entryUrl(baseUrl)` |
| `authorizeIndex(request, response)` | 有效 `?token=` 转发给 dsh 自己的 `webserver/request` token 交换（保留 Host 头使 cookie 绑定 lucky 的 authority）；有效 cookie 返回 true；否则写 401/503 |
| `isAuthenticated(request)` | 用请求头调用 `connection:authentication.authenticate` |

### 何时选用

dsh 是连接中的 agent（默认）时使用。其他 agent 适配器实现同一接口，lucky 的调用方与界面无需 agent 专用代码即可跟随。

-----

<a id="understand-the-implementation"></a>
## 理解实现

适配器自己不做任何 token 逻辑：dsh 的 authentication-token 插件已经监听 `webserver/entry-url` 并推入 `authenticatedUrl(baseUrl)`，与 dsh web 启动器打印的是同一套交换。适配器只查询该贡献点，再通过引擎无关契约把 URL 返回。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `DshRemoteUrl` 服务，基于 dsh `webserver/entry-url` 的 `entryUrl()` |

-----

<a id="further-exploration"></a>
## 进一步探索

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) —— 本插件实现的 `AgentRemoteUrlService` 契约。
- [`packages/dsh/core/src/host.ts`](../../packages/dsh/core/src/host.ts) —— 为宿主状态与 agents 帧读取入口 URL 的内嵌宿主。
- [`packages/api/server/src/middleware/web-auth.ts`](../../packages/api/server/src/middleware/web-auth.ts) —— web head 的浏览器会话闸门，调用 `authorizeIndex` / `isAuthenticated`。
- [`plugins/lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) —— 挂载本插件的行。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包不贡献提示词段、工具定义或任何其他模型可见文本。

#### KV Cache 影响

无；该适配器从不改动模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **dsh web 服务器与 connection 必须存在。** 本插件注入 `webServer`、`connection` 与 `connection:authentication`；没有它们插件不加载，`ctx.remoteUrl` 缺席。
- **认证失败即关闭** —— 没有组合出 token 提供方时 `authorizeIndex` 返回 503，带 token 的请求缺少 Host 头时返回 401，并且只把 token 交换经 dsh 自己的 web 服务器转发，自己不铸造 cookie。
- **只有带 token 的入口 URL 才算已认证** —— 入口 URL 不带 `token` 查询时 `authenticatedUrl` 返回 null，`entryUrl` 取第一个 open 贡献，否则取第一条。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作上下文——点击展开</summary>

适配器不拥有任何 token 逻辑：入口 URL 来自 dsh 的 `webserver/entry-url` 贡献，`?token=` 交换带着调用方 Host 头转发给 dsh 自己的 `webserver/request` 处理器，好让签名 cookie 绑定 lucky 的 authority。保持转发与失败即关闭的分支不变；本地实现 cookie 会与 dsh 的 token 校验器漂移。

</details>
