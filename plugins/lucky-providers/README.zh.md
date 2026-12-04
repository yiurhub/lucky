---
description: "lucky 引擎中立 provider seam 的 dsh 适配器：把 dsh 的 llm-pi-ai settings 档案、credential store 与已注册 llm 路由投影为 AgentProvidersService（ctx.providers），不持有自己的存储。"
kind: "package-reference"
---

# @lucky/dsh-providers

[English](README.md) | 中文

## 摘要

`@lucky/dsh-providers` 是 `AgentProvidersService` 的 dsh 实现。dsh 本来就掌管持久 provider 事实：web profile 的 `@deepseek-ai/dsh-llm-pi-ai` 行把每个路由的档案存在其 settings section，密钥按约定 ref 存在 credential store，llm registry 注册适配器自带的路由（例如 `deepseek-official`）。本插件把这套状态发布为 `ctx.providers`，并通过同一批接缝写回——先密钥、后 section——让 lucky 控制台（以及未来其它引擎适配器的消费者）读写同一个引擎中立形状。它不持有自己的存储。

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

bundle patch 把它挂成 `lucky-providers` 行，无需其它配置。它等待 llm registry 与配置服务（`inject: ['llm', 'settings', 'credentials']`）并提供 `ctx.providers`。

| 方法 | dsh 操作 |
|---|---|
| `list()` | pi-ai section 已配置的档案（模型 + 已解析密钥），加上 `ctx.llm.listProviders()` / `listConfigurableProviders()` / `listModels()` 中 section 未配置的路由；自带路由为 `readOnly: true` |
| `add(row)` / `update(id, row)` | 先经 `setStoredCredential` 写密钥，再 `ctx.settings.mutate` 写 pi-ai 行命名空间的 `providers.<id>`；同时维护 lucky 的 sidecar（section 携带不了的行） |
| `remove(id)` | 同一写入配空档案：section 行被 unset，约定 ref 保留 `unused` 占位，与今天的删除完全一致 |
| `setApiKey(id, value)` | 只写 `deriveKeyRef(id)` 下的密钥 |
| `watch(listener)` | 扇出 `settings/document-updated`（仅 pi-ai 命名空间）、`llm/adapters-updated` 与 `credentials/record-updated`；每次重读 `list()` 并通知 |

命名空间是适配器固定的 `llm-pi-ai` 常量（`@deepseek-ai/dsh-llm-pi-ai` 自己注册它）；profile 行的 id 是组合细节，不是 settings 的 key。

### 何时选择它

只要接入的是 dsh（默认）就用它。换其它 agent 时由该适配器实现同一个 `AgentProvidersService`，控制台代码无需改动。

-----

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内部 —— 点击展开</summary>

- **持久事实归 dsh。** 这里不创建任何 provider 存储。档案在 pi-ai section（stock Models 页面编辑的那份），密钥在 credential store，自带路由在 llm registry；插件只做投影。
- **投影是单向的，且无需宿主即可测试。** `section-profile.ts` 把 lucky 形状的 provider 转成 section 的 pi-ai 档案（模型行整行传递、`input` 压到 `text`/`image`、`effort` 压到 `reasoningEfforts`），`section-profile.selfcheck.mts` 钉住往返。
- **sidecar 补 section 的盲区。** pi-ai 只携带 chat 行，所以非 chat 模型（tts / image / video / embedding）、模型全部非 chat 的 provider、以及 provider 级图标住在 `~/.lucky/provider-models.json`。插件写该文件，`@lucky/providers` 把它作为合并来源读取。写入发生在 section 写入之前，section 写入触发的采纳因此已能看到这些行。
- **每次启动重跑一次投影修复。** 存储的 `reasoningEfforts` 声明与投影不再一致的档案会被重写；不命名任何 credential ref 的档案会得到 pi-ai 调用时要求的非空 `unused` 占位。正确的行不动。
- **结构性服务面。** 插件通过本地小接口读 `ctx.get('llm' | 'settings' | 'credentials')`，不绑定具体 dsh 包版本。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) —— 本包实现的 `AgentProvidersService` 契约。
- [`@lucky/providers`](../../packages/providers/providers/README.zh.md) —— 消费该接缝的控制台快照、合并视图与 CRUD。
- [`@lucky/dsh-mcp`](../lucky-mcp/src/index.ts) —— MCP 接缝的同形兄弟适配器。

-----

<a id="model-experience"></a>
## 模型侧体验

间接生效：投影出的档案与密钥正是 pi-ai 适配器在调用时解析的内容。本插件不添加工具或提示词。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **section 必须是适配器的。** 插件写入固定的 `llm-pi-ai` 命名空间；部署若在 dsh 侧改了这个 settings 命名空间，这里也要同步。
- **section 写入是尽力而为。** 被拒绝的 section 写入会记录，密钥仍会落盘；下次启动重读 section 里实际存在的内容。
- **自带路由只读。** 它们不存在于任何存储，控制台无法编辑或删除；同 id 的已配置档案会遮蔽它。

<a id="dev-note"></a>
### 维护者注记

<details>
<summary>维护上下文 —— 点击展开</summary>

`section-profile.ts` 的投影是脆弱的一半：新的模型字段必须经过 `chatRows` 并经由 `list()` 的模型投影回来，而不能只存在于 lucky 自己的 schema —— 投影跳过的字段会在下次冷启动时丢失。改动 `EFFORT_LEVELS` / `effortDeclaration` 时应确认启动修复仍然收敛。

</details>
