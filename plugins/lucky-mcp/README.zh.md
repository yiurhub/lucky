---
description: "lucky 引擎中立 MCP seam 的 dsh 适配器：把 dsh-mcp-manager 的 server 机队投影为 AgentMcpService（ctx.mcp），不持有连接与存储。"
kind: "package-reference"
---

# @lucky/dsh-mcp

[English](README.md) | 中文

## 摘要

`@lucky/dsh-mcp` 是 `AgentMcpService` 的 dsh 实现。dsh 本来就掌管 MCP 全链路：web profile 挂载 `@deepseek-ai/dsh-mcp-manager`，由它为每个已配置 server 挂载一个 `dsh-mcp-client`，通过 settings 服务（profile patch）持久化条目，把工具以 `mcp__<serverName>__<tool>` 注册到 `ctx.tools`，并用 authorization/credentials 服务跑 OAuth。本插件只把这支机队发布为 `ctx.mcp`，让 lucky 控制台（以及未来 agent 适配器的消费者）读写同一个引擎中立形状。它不持有连接、不存 server、不存 token，也没有自己的探针或 OAuth 流程。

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

bundle patch 把它挂成 `lucky-mcp` 行，无需其它配置。它等待 manager 与配置服务（`inject: ['mcpManager', 'configEditor', 'settings']`）并提供 `ctx.mcp`。

| 方法 | dsh 操作 |
|---|---|
| `list()` | `ctx.mcpManager.list()` + manager 的实时 `config.servers`；dsh 状态联合映射为稳定词 |
| `add(name, entry)` / `update(name, entry, previousName?)` | 通过 `ctx.settings.mutate` 写 manager 行命名空间的 `servers.<name>`；改名时 unset 旧键 |
| `remove(name)` / `setEnabled(name, enabled)` | settings 在 `servers.<name>` 上 `unset` / `set` |
| `probe(name)` | `ctx.mcpManager.probe(name)` —— 一次连接 + 工具列举，不碰在线实例 |
| `restart(name?)` | 对单个或全部已配置 server 调 `ctx.mcpManager.restart` |
| `authorize(name)` | `ctx.mcpManager.startAuthorization(name)` |

OAuth 条目会自动带上 dsh 要求的稳定 `oauth.credentialKey`（`mcp-client/<serverName>`），改名时保留，已保存的 grant 不丢。

### 何时选择它

只要接入的是 dsh（默认）就用它。换其它 agent 时由该适配器实现同一个 `AgentMcpService`，控制台代码无需改动。

-----

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内部 —— 点击展开</summary>

- **机制归 dsh。** 这里不挂载任何 `dsh-mcp-client`；manager 行已经在做。插件只做 contract 与 dsh 服务之间的翻译。
- **写入走 Settings。** manager 行的 profile 条目 id 就是命名空间（`configEditor.configuration()` 找到 `@deepseek-ai/dsh-mcp-manager`），条目落在 profile patch 里，重启不丢，且没有 lucky 侧文件。
- **插件注册的 server 只列出、不拥有。** `configured: false` 的行只读展示，控制台不编辑。
- **结构性服务面。** 插件通过本地小接口读 `ctx.get('mcpManager' | 'configEditor' | 'settings')`，不绑定具体 dsh 包版本。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) —— 本包实现的 `AgentMcpService` 契约。
- [`@lucky/mcp`](../../packages/mcp/mcp/src/index.ts) —— 控制台侧 facade 与一次性旧配置导入。

-----

<a id="model-experience"></a>
## 模型侧体验

间接生效：manager 挂载 server，其工具以 `mcp__<serverName>__<tool>` 到达模型。本插件不添加工具或提示词。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **必须有 profile 行。** 没有 web profile 的 `mcp-manager` 行时插件保持未加载（`inject` 等待），`ctx.mcp` 不存在。
- **插件注册的 server 在这里只读。** 生命周期归其所属插件。

<a id="dev-note"></a>
### 维护者注记

<details>
<summary>维护上下文 —— 点击展开</summary>

contract 表面刻意等于控制台的操作集合。新增能力应进入 `AgentMcpService` 并在这里（以及每个适配器）实现，而不是绕开 manager 在 lucky 侧另开捷径。

</details>
