---
description: "agent 领域地图：引擎中立的 agent 契约，以及启动 config.json 所选中适配器的运行时选择器。"
kind: "package-group"
---

# agent/ —— agent 边界族

[English](README.md) | 中文

## 概述

agent 族是 lucky 与它所运行的具体 agent 引擎之间的边界。`contract/` 声明引擎中立的服务树、提供方生命周期与宿主 Remote 命名空间契约；`runtime/` 按 `config.json` 的 `agent.runtime` 选择适配器，用 lucky 的启动钩子启动它，并暴露共享访问器。dsh 是默认实现，位于 [`dsh/`](../dsh/README.zh.md)（`@lucky/dsh-core`）；其他引擎是实现了同一契约的适配器包，安装后无需改动 lucky 源码。两个包都不注册自己的 ctx 服务：运行时通过 `getAgentContext()` 交出适配器的服务树。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`contract/`](contract/README.zh.md) | 引擎中立的服务树、提供方协议、可选控制台接缝与宿主 Remote 契约 | — |
| [`runtime/`](runtime/README.zh.md) | 选择并启动配置的适配器，在共享全局保存它，暴露 `getAgentContext` / `getAgentTurns` / 运行时信息 | — |

-----

<a id="related-documentation"></a>
## 相关文档

- [@lucky/agent-contract](contract/README.zh.md)——每个适配器实现的契约。
- [@lucky/agent-runtime](runtime/README.zh.md)——适配器选择与启动。
- [dsh 族](../dsh/README.zh.md)——契约背后的默认实现。
- [boot 族](../boot/README.zh.md)——启动运行时的 `agent` 阶段。
- [api 族](../api/README.zh.md)——其处理器通过契约委派的 provider 服务器。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

引擎相关代码属于适配器包，绝不属于本领域或 lucky 后端。契约保持结构化（不 import 任何引擎）；为引擎支持的某项控制台能力增加接缝，意味着在契约里加一个可选接缝并在适配器实现，而不是在 lucky 侧直接 import。默认 dsh 适配器由 `@lucky/agent-runtime` 中的 `dsh` id 选择。

</details>
