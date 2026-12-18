---
description: "Agent 引擎无关契约：lucky 后端消费的服务树，以及 agent 适配器实现的 provider 协议。"
kind: "package-reference"
---

# @lucky/agent-contract

[English](README.md) | 中文

## Summary

`@lucky/agent-contract` 是 lucky 与它运行的 agent 引擎之间的边界。它用结构化类型（不 import 任何引擎）声明 lucky 模块读取的服务树（`sessions`、`sessionController`、`sessionProjections`、`agents`、`workspaceRegistry`、`llm`、`tools`、`commands`、`fs`、`mcp` 等）、订阅的树事件，以及适配器要实现的 provider 生命周期。控制台面向的接入面——`mcp`、`skillStore`、`toolCatalog`、`providers`、`permissions`、`gateway`——是同一棵树上的可选成员：引擎不提供哪一个，对应的控制台面板就自然隐藏。dsh 是默认适配器；另一个 agent 项目就是一个实现同一契约的包。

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

必需服务列在 `REQUIRED_SERVICES`；`assertAgentContext` 在适配器缺能力时让启动直接失败，避免路由里出现莫名其妙的 `null`。

## 理解实现

契约刻意保持结构化。`AgentContext.on` 对 lucky 用到的事件（`session/event`、`session/created`、`session/disposed`、`connection/request`、`settings/document-updated`）有类型重载，其余事件落到宽松重载。`AgentTurnsService` 是唯一的回合入口：`invoke` 返回回复字符串或异步帧流，`ensure` / `resolvePark` / `isChatDriven` / `dispose` 覆盖会话的实时 agent。

## 已知限制

- 契约只描述 lucky 今天消费的能力；lucky 新功能如果碰到新的引擎能力，要在这里加方法，并在每个适配器实现。
- 流帧在契约边界上是 `unknown` —— wire 词汇是 lucky 自己的（`@lucky/agent/wire.js`），由调用方解码。
