---
description: "Lucky 在已接入 agent 的 MCP 层之上的控制台接口 —— 通过引擎中立的 AgentMcpService（ctx.mcp）列出、添加、编辑、探测、重启与授权 MCP server。"
kind: "package-reference"
---

# @lucky/mcp

[English](README.md) | 中文

## 摘要

`@lucky/mcp` 是 external MCP 的控制台一侧。它不持有连接、不存 server 配置、不存 token：已接入的 agent 实现 `AgentMcpService`（`ctx.mcp`，定义在 `@lucky/agent-contract`），本包只在该 seam 与 lucky 的 HTTP/UI 之间做转换。dsh 的实现是 [`@lucky/dsh-mcp`](../../../plugins/lucky-mcp/src/index.ts)，它把 dsh 自己的 `dsh-mcp-manager` 机队（同一个负责挂载 server、把工具注册到 `ctx.tools` 的 row）投影出来。换一个 agent 适配器实现同一个 service，控制台无需改动。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型侧体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [维护者注记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

`/api/v1/mcp` 调用本包；设置控制台的 MCP 页调用该路由。本包不挂载任何 server —— 那是 agent 层自己启动路径上的事。

### 何时选择它

只要控制台需要展示与编辑已接入 agent 的 MCP server，就用它。不要再引入 lucky 侧 MCP 配置、连接或 token 文件：seam 存在的目的就是让 agent 保持 MCP 的唯一所有者，另起一套就是 dsh-first 规则禁止的重复造轮子。

### 操作面

| 函数 | 含义 |
|---|---|
| `listAgentMcpServers()` | 引擎的实时行：已配置条目 + 插件注册条目，带状态、工具数与授权 park |
| `agentMcpServerNames()` | 仅名称 —— tools 路由用它归属 `mcp__<server>__<tool>` |
| `addAgentMcpServer(body)` / `updateAgentMcpServer(id, body)` | 通过引擎持久化一个条目；由 manager 挂载并在自己的状态流上报告结果（OAuth 条目停在授权流程） |
| `removeAgentMcpServer(id)` / `setAgentMcpServerEnabled(id, enabled)` | 删除 / durable 开关 |
| `probeAgentMcpServer(id)` | 一次连接 + 工具列举，不碰在线实例（disabled 条目也可探测） |
| `restartAgentMcpServers()` | 用全新的重连预算重建所有已配置 server |
| `startAgentMcpAuthorization(id)` | 启动或加入引擎 OAuth 尝试；引擎在 watch 流上发布浏览器 URL 后由宿主直接打开系统浏览器 —— 不轮询，也没有客户端弹窗竞态 |

### 写入

新增与修改只通过引擎持久化条目。引擎的 manager 负责挂载并用它自己的状态流报告连接结果，面板跟随 `mcp.status-changed` 刷新。lucky 绝不自己再开一条校验连接：每次保存都 probe 会让 MCP server 看到一个条目两条客户端连接。面板的“测试”按钮是唯一的探测入口，因为那是用户明确要求的。

### 旧配置导入

启动时调用一次 `migrateLegacyMcpServers()`。已退休的 `~/.lucky/mcp.json`（以及 `config.json` 中被移除的 `mcpServers` 种子）通过同一个 service 导入引擎；全部落盘后文件改名为 `mcp.json.imported`。有失败条目时文件保留，下次启动重试。种子字段在下一次写 `config.json` 时消失。

-----

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内部 —— 点击展开</summary>

### 设计要点

- **MCP 归引擎。** 连接、重连、条目校验、持久化与 OAuth 全部属于 agent 适配器；本包只把 seam 的行映射成控制台的行形状，并转接它的状态事件。
- **一个 seam，多个 agent。** `AgentMcpService` 定义在 `@lucky/agent-contract`；dsh 插件用 `ctx.mcpManager` + settings 服务实现它。新的 agent 适配器是导出同一 service 的包，不是改这里。
- **结构性读取。** facade 从活动树上解析 `ctx.mcp`；宿主不在时列表为空、写入直接失败。
- **状态由引擎报告。** connected/connecting/reconnecting/disabled/error 来自引擎自己的状态联合；lucky 不会用探测去猜在线实例。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 整个控制台 seam：行映射、写入编排、探测映射、重启、授权启动、引擎事件转接、旧配置导入 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`@lucky/agent-contract`](../../agent/contract/src/index.ts) —— `AgentMcpService`、`AgentMcpServer`、`AgentMcpEntry`。
- [`plugins/lucky-mcp`](../../../plugins/lucky-mcp/src/index.ts) —— 基于 `dsh-mcp-manager` 的 dsh 适配器。
- [mcp 域 README](../README.md) —— 家族地图。
- [`@lucky/registry`](../../registry/registry/src/index.ts) —— 面板安装流程用的 MCP catalog / registry 搜索。

-----

<a id="model-experience"></a>
## 模型侧体验

每个已连接 server 的工具以 `mcp__<serverName>__<rawName>` 出现；注册期间工具描述与 schema 进入每次请求。reconcile/重连是替换而不是累积。授权是宿主/面板流程 —— 本包不注册面向模型的工具。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **OAuth 由引擎定义。** 只有配置了引擎自身 OAuth 选项的条目才会 park；静态 header server 的 401 按错误报告，而不是授权提示。
- **旧配置导入是单向的。** 导入的 client 没有 grant，需要在面板重新授权。
- **没有 lucky 侧 MCP server** —— 这里只是客户端控制面。

<a id="dev-note"></a>
### 维护者注记

<details>
<summary>维护上下文 —— 点击展开</summary>

seam 刻意保持窄（list/add/update/remove/enable/probe/restart/authorize）。需要新的引擎能力时，扩展 contract 里的 `AgentMcpService` 并由各适配器实现，而不是往这个 facade 上打补丁。

</details>
