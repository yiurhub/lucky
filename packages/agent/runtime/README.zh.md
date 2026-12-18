---
description: "按配置选择 agent 引擎适配器，并通过 agent 契约暴露它的服务树与回合面。"
kind: "package-reference"
---

# @lucky/agent-runtime

[English](README.md) | 中文

## Summary

`@lucky/agent-runtime` 是 lucky 后端触碰 agent 引擎的唯一入口。它从 `config.json` 的 `agent.runtime`（默认 `dsh`）解析适配器，带着 lucky 的 boot hook 启动它，把 provider 放在 `Symbol.for` 全局上让所有模块实例读到同一份，并给树的其余部分一对访问器：`getAgentContext()` 取服务，`getAgentTurns()` 取回合面。

## 使用本包

```ts
import { getAgentContext, getAgentTurns, isAgentRuntimeReady } from '@lucky/agent-runtime'

if (isAgentRuntimeReady()) {
  const ctx = await getAgentContext()
  const sessions = await ctx.sessionPersistence.list()
  const reply = await (await getAgentTurns()).invoke('hello', { sessionId })
}
```

`startAgentRuntime({ bootHook })` 由启动阶段调用一次；hook 在每次启动后运行，包括监督器重启。

## 理解实现

provider 协议来自 `@lucky/agent-contract`。`context()` 在 provider 的 `start()` 返回前就已发布，所以 boot hook 能读到刚交给它的树——`getAgentContext()` 因此先返回已发布的树，只有树还没起来时才等待 `start()`。`assertAgentContext` 在启动后运行：适配器缺少必需服务时直接启动失败。

### 选择引擎

| `agent.runtime` | Provider |
|---|---|
| `dsh`（默认） | `@lucky/dsh-core/runtime-provider.js`（lucky 的 dsh 适配器） |
| 其它字符串 | 同名包，必须导出 `createProvider()` |

适配器负责引擎生命周期、服务树映射和回合面；lucky 的模块不再直接 import 任何引擎。能更新自身实现层的适配器还会暴露 `updates`；`getAgentUpdateProvider()` 返回该 provider，桌面更新协调器把它与桌面版本一同检查。

## 已知限制

- 每个进程一个 runtime：重复启动返回第一个 provider。
- provider 在启动时解析；改 `agent.runtime` 需要重启进程。
