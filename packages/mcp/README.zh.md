---
description: "外部 MCP 家族地图：lucky 的配置面，加上掌管每个服务器连接的 dsh 插件，面向浏览该分组的用户与维护者。"
kind: "package-group"
---

# mcp/ —— 外部 MCP 客户端家族

[English](README.md) | 中文

## Summary

MCP 家族把 lucky 的 agent 连到外部的 Model Context Protocol 服务器。`mcp/` 装着配置存储、挂载 spec 翻译、连通性探针与 OAuth 流程；dsh 插件掌管每个服务器的连接并把其工具注册到 `ctx.tools`。这样切分是刻意的：死服务器无法阻塞回合，lucky 也不会长出一套平行的重连或工具生命周期实现。lucky 只做客户端 —— 本家族中没有任何东西提供 MCP 服务。

## Table of Contents

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者注记](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`mcp/`](mcp/README.zh.md) | 配置存储（`mcp.json` + `config.json` 的 `mcpServers`）、挂载 spec 翻译、HTTP 连通性探针、OAuth 2.1 流程，以及设置面板据以绘制的读模型 | ——（纯模块） |
| [`@lucky/dsh-mcp`](../../plugins/lucky-mcp/src/index.ts) | dsh 插件：每个服务器挂载一个 `@deepseek-ai/dsh-mcp-client` 行，串行化收敛链，并提供快照 | 提供 `luckyMcp` |
| [`@lucky/dsh-tool-mcp`](../../plugins/lucky-tool-mcp/src/index.ts) | dsh 插件：注册 `mcp_auth` 工具（已被 dsh 自带定义占用的槽位保持不动） | 注册到 `ctx.tools` |

-----

<a id="related-documentation"></a>
## 相关文档

- [`mcp/` README](mcp/README.zh.md) —— 配置面、探针、OAuth 与读模型契约。
- [根 README](../../README.md) —— 单仓布局，以及后端、桌面客户端与 dsh 宿主如何关联。
- [CLAUDE.md](../../CLAUDE.md) —— 本家族所遵循的架构约定，含 dsh-first 原则与启动阶段契约。

-----

<a id="dev-note"></a>
## 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

无。

</details>
