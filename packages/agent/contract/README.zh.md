---
description: "Agent 引擎无关契约：lucky 后端消费的服务树，以及 agent 适配器实现的 provider 协议。"
kind: "package-reference"
---

# @lucky/agent-contract

[English](README.md) | 中文

## Summary

`@lucky/agent-contract` 是 lucky 与它运行的 agent 引擎之间的边界。它用结构化类型（不 import 任何引擎）声明 lucky 模块读取的服务树（`sessions`、`sessionController`、`sessionProjections`、`agents`、`workspaceRegistry`、`llm`、`tools`、`commands`、`fs`、`mcp` 等）、订阅的树事件，以及适配器要实现的 provider 生命周期。控制台面向的接入面——`mcp`、`skillStore`、`toolCatalog`、`providers`、`permissions`、`gateway`——是同一棵树上的可选成员：引擎不提供哪一个，对应的控制台面板就自然隐藏。dsh 是默认适配器；另一个 agent 项目就是一个实现同一契约的包。技能仓库缝报告每条已安装行记录的上游来源（`AgentSkillOrigin`），并接受可选的原地 `update`；它的 Remote 命名空间在目录方法之外增加了 `checkUpdates` 与 `updateSkill`。本包还在 `remote.js` 中声明宿主的 **Remote 契约**——建立在 provider 层 RPC（`POST /api/<namespace>/<method>`）之上的客户端可调用命名空间/方法表，基于 dsh 的 Typert 协议，使 provider 服务端与客户端 Remote 栈读同一份声明。

## 使用本包

```ts
import type { AgentContext, AgentRuntimeProvider, AgentTurnsService } from '@lucky/agent-contract'

export function createProvider(): AgentRuntimeProvider {
  return {
    id: 'my-engine',
    async start(options) { /* 启动；启动后调用 options.bootHook(ctx) */ },
    stop: async () => {},
    restart: async () => {},
    info: () => ({ id: 'my-engine', version, generation, ready, port, authUrl }),
    context: () => liveTree ?? undefined,
    turns: () => liveTurns ?? undefined,
  }
}
```

适配器包由 `config.json` 的 `agent.runtime` 选择：内置 id `dsh` 映射到 `@lucky/dsh-core/runtime-provider.js`；其它值按包名导入。安装包 + 改这一个字段就能把 lucky 适配到新引擎，不用改 lucky 源码。

`AgentRuntimeProvider` 的可选成员 `updates` 是 agent 通用更新提供层：适配器为自己的实现层实现 `AgentUpdateProvider`（`info` / `check` / `prepare` / `apply`），lucky 桌面的自动更新经 `getAgentUpdateProvider()` 使用它。没有更新源的引擎直接省略 `updates`。

必需服务列在 `REQUIRED_SERVICES`；`assertAgentContext` 在适配器缺能力时让启动直接失败，避免处理器里出现莫名其妙的 `null`。

### Remote 契约

```ts
import {
  REMOTE_NAMESPACES,
  bindRemoteService,
  createRemoteHostContribution,
  createRemoteInfo,
  remoteDescriptors,
} from '@lucky/agent-contract/remote.js'
```

`REMOTE_NAMESPACES` 列出每个 lucky 托管的命名空间及其 Cordis 服务键与方法：基础（`skillStore`、`mcp`、`toolCatalog`、`providers`、`config`、`registry`、`usage`）、核心（`plugins`、`pluginManager`、`pluginInventory`、`pluginRegistryProbe`、`theme`、`model`、`dsh`、`agentUpdate`、`tray`）、媒体（`live2d`、`tts` 含 `synthesize`、`references`）、组织（`personas`、`permissions`、`memory`、`gateway`）与会话（`sessions`、`agents`、`chat` —— `send`、`attach`、`cancel`）。`createRemoteInfo()` 把该表转成客户端挂载的 Typert `TypertRemoteInfo`（输入是严格的 `z.record(string, unknown)` codec，结果 `unknown`，direct 调用）；`createRemoteHostContribution()` / `remoteDescriptors()` 把同一批描述符发布到宿主的 `ctx.typert` 注册表；`bindRemoteService(service, serviceKey, namespace?)` 把一个实时服务实例绑定为 Remote 命名空间接收方。

## Remote 传输分层

Lucky 是 provider 层，agent 引擎（默认 dsh）是本契约背后的实现层。客户端从不与引擎对话：客户端 Remote 栈向 provider 服务端的 `POST /api/<namespace>/<method>` 说 Typert 方法 RPC，服务端的 `rpc/` 处理器解析契约服务（或 lucky 自己的包）并返回方法结果。中间没有 OpenAPI/REST 资源层；剩下的 `/ws` WebSocket 与 HTTP 路由只承载推送事件、静态/媒体字节、webhook 与 health。

## 理解实现

契约刻意保持结构化。`AgentContext.on` 对 lucky 用到的事件（`session/event`、`session/created`、`session/disposed`、`connection/request`、`settings/document-updated`）有类型重载，其余事件落到宽松重载。`AgentTurnsService` 是唯一的回合入口：`invoke` 返回回复字符串或异步帧流，`ensure` / `resolvePark` / `isChatDriven` / `dispose` 覆盖会话的实时 agent。

Remote 声明按领域拆分——`remote-core.ts`、`remote-media.ts`、`remote-org.ts`、`remote-session.ts`——由 `remote.ts` 汇总 `REMOTE_NAMESPACES` 并包装 dsh 的 `createTypertRemoteInfo` / `bindTypertRemote`。本包为该 codec 词汇依赖 `@deepseek-ai/dsh-typert-protocol` 与 `zod`；契约其余部分仍是纯类型。

## 已知限制

- 契约只描述 lucky 今天消费的能力；lucky 新功能如果碰到新的引擎能力，要在这里加方法，并在每个适配器实现。
- 流帧在契约边界上是 `unknown` —— wire 词汇是 lucky 自己的（`@lucky/agent/wire.js`），由调用方解码。
- Remote 方法都是一元调用：输入是无类型 record，结果 `unknown`；流式/订阅式调用尚未声明（客户端 Remote 栈的 `openStream` 会抛 `remote streams are not enabled`；聊天流改走 `chat.*` RPC 加 `/ws` 推送帧）。
- Remote 命名空间只是 provider 层表面；agent 引擎的原生服务不会作为 Remote 命名空间暴露。
