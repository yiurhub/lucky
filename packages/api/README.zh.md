---
description: "api 家族地图：lucky 所服务的 provider 层方法 RPC 接口面，以及跨越该接口的线上形态。"
kind: "package-group"
---

# api/ —— API 接口家族

[English](README.md) | 中文

## 概要

api 家族是后端与其所有客户端之间的边界——web 应用的各个窗口、桌面外壳的主进程，以及消息平台 webhook。监听器本身用 `server/`：一台纯 `node:http` 服务，业务 JSON 走 provider 层方法 RPC（`POST /api/:namespace/:method`，dsh 的 Typert wire 信封），另含剩余的静态/媒体/webhook/health 传输路由与 `/api/events` WebSocket 桥。作答与控制台解析目标都据以声明的用量线上形态用 `types/`。处理器属于 `server/` 的 `rpc/` 与 `routes/` 模块，它们调用的逻辑属于各能力包——本家族的叶子应始终是契约或传输层，而绝不是服务。没有 OpenAPI 文档。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`server/`](server/README.md) | 纯 `node:http` provider 服务：请求管线、provider 层 RPC 面（`src/rpc/` 承载各命名空间）、剩余传输路由（静态/媒体字节、webhook、health），以及 `/api/events` 桥 | —（处理器委派给 `@lucky/agent-contract` 服务与 lucky 包） |
| [`types/`](types/README.md) | 用量线上形态，为服务端作答与控制台读取只声明一次；只有类型，无运行时 | — |

-----

<a id="related-documentation"></a>
## 相关文档

- [@lucky/api-server](server/README.md)——请求管线、RPC 命名空间/方法表与剩余传输路由。
- [@lucky/agent-contract](../agent/contract/README.md)——RPC 处理器委派的服务树与 Remote 命名空间声明。
- [@lucky/api-types](types/README.md)——用量契约。
- [@lucky/bootstrap](../boot/bootstrap/README.md)——监听器兜底调用的初始化，以及各处理器所用的读取缓存。
- [@lucky/dsh-core](../dsh/core/README.md)——契约背后的默认实现。

-----

<a id="dev-note"></a>
## 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

要守住的是两个叶子之间的切分：跨越线上的形态是类型（`types/`），一切触碰监听器的都是服务端代码（`server/`）。某个处理器若开始长出自己状态，那就是“该逻辑属于它所委派的能力包”的信号。任何 JSON 都走 RPC 面；HTTP 路由只留给字节、流、webhook 或 health。

</details>
