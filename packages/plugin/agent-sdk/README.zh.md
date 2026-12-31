---
description: "lucky-agent 插件作者契约：宿主服务树（ctx.lucky）、Cordis 插件形状，以及浏览器客户端插件与注册表类型。"
kind: "package-reference"
---

# @lucky/agent-sdk

[English](README.md) | 中文

## 概述

`@lucky/agent-sdk` 是 lucky-agent 插件的类型契约。宿主插件是声明 `dsh.bundle.patch` 的 dsh 行包；它的行注入 `lucky`，通过 `ctx.lucky`（`config`、`events`、`log`、`agent`、`sessions`、`personas`、`persona`、`adapters`、`tray`）读取产品服务。内置插件通过 `ctx.lucky.adapters` 注册 registry 来源与适配器；TTS/STT 提供插件注入 `tts` / `stt` Cordis 服务，并在 `ctx.effect` 中向它们注册。浏览器半边导出 `./client`，从 `@lucky/client-runtime` 重导出 client 插件模块、控制台页面、窗口与注册表类型。`lucky-agent` 关键词和 `lucky.client` 清单同时约束两边。本包只含类型：不带运行时代码。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 宿主插件

`@lucky/plugin-host` 在宿主树上提供 `ctx.lucky`；宿主插件注入它，并在 `ctx.effect` 中注册自己的工作，卸载时自动撤回：

```ts
import type { Context } from '@deepseek-ai/cordis'
import type { PluginModule } from '@lucky/agent-sdk'

export const name = 'my-plugin'
export const inject: PluginModule['inject'] = ['lucky']

export function apply(ctx: Context) {
  ctx.lucky.log.info('my-plugin loaded')
  ctx.effect(() => ctx.lucky.events.on('session:active-changed', () => { /* ... */ }))
}
```

### 何时选用

编写 lucky-agent 插件的任一面时使用：需要经 `ctx.lucky` 取产品服务的宿主行，或经客户端内核注册控制台页面、窗口、宠物动作、表面或工具的浏览器插件。只直接消费 `@lucky/agent-contract` 或 `@lucky/client-runtime` 的内置 lucky 包不需要它。

### 浏览器插件

客户端代码从 `@lucky/agent-sdk/client` 导入浏览器契约；注册必须由 `ctx.effect` 持有，插件卸载时才会撤回。

```ts
import type { ClientPluginModule } from '@lucky/agent-sdk/client'

export const apply: ClientPluginModule['apply'] = (ctx) => {
  // 经客户端插件宿主注册，并由 ctx.effect 持有
}
```

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节说明契约重导出了什么；消费方用法已在[使用本包](#use-this-package)中完整说明。

### 设计理念

- **只有类型，运行时在别处。** 宿主类型描述 `@lucky/plugin-host` 实现的 `LuckyHost` 服务形状；浏览器类型从 `@lucky/client-runtime/plugins/host.js` 与 `registry.js` 重导出，运行时归它们所有。
- **一处模块增强。** `declare module '@deepseek-ai/cordis' { interface Context { lucky: LuckyHost } }` 让每个宿主插件无需导入宿主包也能拿到有类型的 `ctx.lucky`。
- **两个包面。** `./` 是宿主契约（类型在 `src/index.ts`，构建在 `lib/index.js`）；`./client` 是浏览器契约（`src/client.ts` / `lib/client.js`）。
- **清单就是身份。** lucky-agent 插件靠 `lucky-agent` 关键词或 lucky 清单字段识别；浏览器面额外声明 `lucky.client` 并导出 `./client`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `LuckyHost`、`PluginModule`、Cordis 的 `Context.lucky` 增强与 `TrayMenuItem` 重导出 |
| [`src/client.ts`](src/client.ts) | 浏览器契约：从 `@lucky/client-runtime` 重导出 client 插件、控制台页面、窗口、宠物与注册表类型 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`@lucky/plugin-host`](../host/README.zh.md) —— 提供 `ctx.lucky` 并实现 `LuckyHost` 的 dsh 行。
- [`@lucky/plugin-manager`](../manager/README.zh.md) —— profile 里如何识别 lucky-agent 包及其声明面。
- [`@lucky/client-runtime`](../../client/runtime/README.zh.md) —— 浏览器插件契约背后的运行时。
- [`@lucky/agent-contract`](../../agent/contract/README.zh.md) —— 宿主插件经 `ctx.lucky.agent()` 抵达的引擎中立服务树。
- [`@lucky/registry`](../../registry/registry/README.zh.md) —— `ctx.lucky.adapters` 暴露的来源与适配器注册。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包不贡献提示词段、工具定义或任何其他模型可见文本。

#### KV Cache 影响

无；本包从不改动模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **这里不发布运行时代码** —— 本包只导出类型；宿主运行时在 `@lucky/plugin-host`，浏览器运行时在 `@lucky/client-runtime`。
- **宿主契约是服务的快照** —— `LuckyHost` 就是 `ctx.lucky` 今天暴露的表面；需要表面之外服务的插件直接访问那个包。
- **浏览器契约是重导出而非定义** —— 形状来自 `@lucky/client-runtime`；那里破坏性变更就会成为插件作者的破坏性变更。
- **这里不校验清单 schema** —— 按 `lucky-agent` 关键词或 lucky 字段识别归 `@lucky/plugin-manager`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

`LuckyHost` 是 `@lucky/plugin-host`（实现）与每个 lucky-agent 宿主插件（消费方）共用的一份类型；新增成员意味着同一次改动里在 `makeServices()` 实现它。`src/client.ts` 必须保持只做类型重导出，好让浏览器 bundle 永不拉进宿主代码；保持 `exports` 映射里的 `.` 与 `./client` 条目与它们的 `src/`、`lib/` 目标一致。

</details>
