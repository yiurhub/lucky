---
description: "gateway 领域地图：通过 GatewayHostPort 把平台适配器绑定到 agent 的引擎中立消息网关引擎。"
kind: "package-group"
---

# gateway/ —— 消息网关族

[English](README.md) | 中文

## 概述

gateway 族把配置好的消息机器人实例变成 agent 会话。`gateway/` 拥有引擎中立的网关引擎：平台适配器、入站分发、出站投递、媒体、各 agent 集成都要中继的停泊机制、会话重置时钟与按聊天的语音模式，仅通过 `GatewayHostPort` 绑定到具体 agent。引擎不导入任何 agent 运行时；dsh 适配器是 [`plugins/lucky-gateway`](../../plugins/lucky-gateway/README.zh.md)（`@lucky/dsh-gateway`），它提供 dsh 端口并把该引擎发布为 `gateway` ctx 服务。引擎本身不注册 ctx 服务。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`gateway/`](gateway/README.zh.md) | 消息网关引擎：平台适配器、入站/出站路径、媒体、停泊、会话重置与语音模式 | —（由 `plugins/lucky-gateway` 发布 `gateway` ctx 服务） |

-----

<a id="related-documentation"></a>
## 相关文档

- [@lucky/gateway](gateway/README.zh.md)——引擎及其宿主端口。
- [`plugins/lucky-gateway`](../../plugins/lucky-gateway/README.zh.md)——发布 `ctx.gateway` 的 dsh 适配器。
- [@lucky/agent-contract](../agent/contract/README.zh.md)——引擎满足的 `AgentGatewayService` 契约。
- [settings/schemas.ts](../settings/settings/src/schemas.ts)——面板读取的 `gateway` 配置形状。
- [api/server/src/routes/org/gateway.ts](../api/server/src/routes/org/gateway.ts)——入站 webhook 路由。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

保持引擎与具体引擎实现无关：每个 agent 能力（创建会话、驱动回合、读取活动、解析凭据、朗读回复、转写 PCM 片段）都经由 `GatewayHostPort` 回调传入，由 dsh 适配器实现。平台适配器代码放在 `gateway/src/` 引擎旁边；新的 agent 集成是一个新的适配器包，而不是在这里加分支。

</details>
