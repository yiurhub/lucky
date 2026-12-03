---
description: "外部 MCP 家族地图：引擎中立的控制台 seam，加上用 dsh 自己的 mcp-manager 实现它的 dsh 适配器。"
kind: "package-group"
---

# mcp/ —— 外部 MCP 客户端家族

[English](README.md) | 中文

## 摘要

MCP 家族把 lucky 的控制台接到外部 Model Context Protocol 服务器，但不拥有它们。`@lucky/mcp` 只讲引擎中立的 `AgentMcpService` seam（`ctx.mcp`，定义在 `@lucky/agent-contract`）；dsh 适配器把 dsh 自己的 `dsh-mcp-manager` 机队投影出来 —— 挂载服务器、持久化条目、把工具注册到 `ctx.tools`、跑 OAuth 的都是它。这样切分是刻意的：agent 保持 MCP 的唯一所有者，死服务器无法阻塞回合，lucky 也不会长出一套平行的存储、重连或工具生命周期实现。lucky 只做客户端 —— 本家族中没有任何东西提供 MCP 服务。

## Table of Contents

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者注记](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`mcp/`](mcp/README.zh.md) | `AgentMcpService` 之上的控制台 seam：行映射、带探测/回滚的写入编排、重启、授权启动、引擎事件转接，以及一次性的旧 `mcp.json` 导入 | ——（纯模块，读 `ctx.mcp`） |
| [`@lucky/dsh-mcp`](../../plugins/lucky-mcp/src/index.ts) | dsh 适配器：基于 `dsh-mcp-manager` 实现 `AgentMcpService`（list/write/probe/restart/authorize），dsh 的 MCP 层就是默认引擎实现 | 提供 `mcp` |

-----

<a id="related-documentation"></a>
## 相关文档

- [`mcp/` README](mcp/README.zh.md) —— 控制台 seam、写入校验契约与旧配置导入。
- [根 README](../../README.md) —— 单仓布局，以及后端、桌面客户端与 dsh 宿主如何关联。
- [CLAUDE.md](../../CLAUDE.md) —— 本家族所遵循的架构约定，含 dsh-first 原则与启动阶段契约。

-----

<a id="dev-note"></a>
## 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

无。

</details>
