---
description: "api 家族地图：lucky 所服务的 HTTP 接口面，以及跨越该接口的线上形态。"
kind: "package-group"
---

# api/ —— HTTP 接口家族

[English](README.md) | 中文

## 概要

api 家族是后端与其所有客户端之间的边界——web 应用的各个窗口、桌面外壳的主进程、OpenAI 兼容客户端，以及消息平台 webhook。监听器本身用 `server/`：中间件链、六个资源路由、OpenAI 兼容面与 WebSocket 事件桥。作答与控制台解析目标都据以声明的用量线上形态用 `types/`。处理器属于 `server/` 的路由目录，它们调用的逻辑属于各能力包——本家族的叶子应始终是契约或挂载点，而绝不是服务。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`server/`](server/README.md) | Hono app：中间件、各路由目录（`core`、`chat`、`session`、`capability`、`org`、`openai`）、OpenAPI 文档与 `/api/v1/chat/events` 桥 | —（委派给嵌入式 host 的 ctx 服务） |
| [`types/`](types/README.md) | 用量线上形态，为服务端作答与控制台读取只声明一次；只有类型，无运行时 | — |

-----

<a id="related-documentation"></a>
## 相关文档

- [@lucky/api-server](server/README.md)——每个路由目录、其挂载路径与中间件顺序。
- [@lucky/api-types](types/README.md)——用量契约。
- [@lucky/bootstrap](../boot/bootstrap/README.md)——监听器兜底调用的初始化，以及各路由所用的读取缓存。
- [@lucky/dsh-core](../dsh/core/README.md)——dsh、chat 与会话路由背后的 host。

-----

<a id="dev-note"></a>
## 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

要守住的是两个叶子之间的切分：跨越线上的形态是类型（`types/`），一切触碰监听器的都是服务端代码（`server/`）。某条路由若开始长出自己状态，那就是“该逻辑属于它所委派的能力包”的信号。

</details>
