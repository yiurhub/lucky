---
description: "lucky 的通用远端 URL + 浏览器认证接缝的 dsh 适配器：把 dsh 带 token 的入口 URL 与浏览器会话认证发布为 AgentRemoteUrlService（ctx.remoteUrl）。"
kind: "package-reference"
---

# @lucky/dsh-remote-url

[English](README.md) | 中文

## 摘要

`@lucky/dsh-remote-url` 是 `AgentRemoteUrlService` 的 dsh 实现。接缝与所有消费方归 lucky —— host 状态、`/api/v1/dsh/info`、桌面 agents 窗口、浏览器打开入口、lucky web 的认证门与远程地址登录都只负责调用和展示结果。dsh 适配器用 dsh 自己的 URL token 设计回答：触发 dsh 的 `webserver/entry-url` 贡献点（由 dsh 的 authentication-token 插件返回 `connection.authenticatedUrl(baseUrl)`），把 `?token=` → 签名 cookie 的交换经本地 webServer 交给 dsh 已注册的 `webserver/request` 处理器，并通过 dsh 的 `connection.authentication` 校验会话 cookie。其他 agent 适配器可用自己的 token 方案实现同一接口。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)

-----

<a id="use-this-package"></a>
## 使用本包

bundle patch 把它挂成 `lucky-remote-url` 行。它注入 dsh 的 `webServer` 并 provide `ctx.remoteUrl`。

| 方法 | dsh 操作 |
|---|---|
| `entryUrl(baseUrl?)` | 为 `baseUrl ?? webServer.getOrigin()` 触发 `webserver/entry-url`，返回 open 入口的带 token URL，没有则 null |
| `authenticatedUrl(baseUrl)` | 当入口带 `token` 查询时返回 `entryUrl(baseUrl)` |
| `authorizeIndex(request, response)` | 有效 `?token=` 转发给 dsh 自己的 `webserver/request` token 交换（保留 Host 头使 cookie 绑定 lucky 的 authority）；有效 cookie 返回 true；否则写 401/503 |
| `isAuthenticated(request)` | 用请求头调用 `connection.authentication.authenticate` |

### 何时选用

dsh 是连接中的 agent（默认）时使用。其他 agent 适配器实现同一接口，lucky 的调用方与界面无需 agent 专用代码即可跟随。代理适配器不自己发明 token 逻辑。

-----

<a id="understand-the-implementation"></a>
## 理解实现

适配器自己不做任何 token 逻辑：dsh 的 authentication-token 插件已经监听 `webserver/entry-url` 并推入 `authenticatedUrl(baseUrl)`，与 dsh web 启动器打印的是同一套交换。适配器只查询该贡献点，再通过引擎无关契约把 URL 返回。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `DshRemoteUrl` 服务，基于 dsh `webserver/entry-url` 的 `entryUrl()` |
