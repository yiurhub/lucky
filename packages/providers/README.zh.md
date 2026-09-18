---
description: "Provider 域地图：合并后的 provider 与模型视图、精选预置表，以及支撑 lucky 模型设置的用量与编程套餐查询。"
kind: "package-group"
---

# providers/ —— 模型 provider 域

[English](README.md) | 中文

## 概述

provider 域决定 lucky 里有哪些模型、从哪里访问它们、以及一次调用的价格。这里的唯一一个包在内存中维护 lucky 形态的 provider 存储，把它投影进 dsh 自己的 settings 区段与凭据存储，提供所有其他消费方（dsh 循环、chat 路由、TTS 注册表、用量账本）读取的合并视图，并回答 provider 卡片展示的用量问题——按厂商查编程套餐配额，或运行 provider 自己的 JavaScript。它不持有自己的密钥，也不发起模型调用。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 作用 | ctx key |
|---|---|---|
| [`providers/`](providers/README.md) | provider 存储及其 dsh settings/凭据桥接、合并视图、CRUD、`/models` 探测、models.dev 目录、精选预置，以及编程套餐与脚本化用量查询 | —（普通模块：`getEffectiveProviders()`、`getEffectiveModelConfig()`、`addProvider()` / `updateProvider()` / `deleteProvider()`、`queryProviderUsage()`） |

本域没有包注册 Cordis 服务：它们是按名导入的工作区模块，从子路径引入（`@lucky/providers/providers.js`、`/presets.js`、`/coding-plan.js`、`/usage-query.js`、`/usage-script.js`）。dsh 侧的接触面是存储桥接写入的 settings 区段与凭据存储，而不是 lucky 的某个 `ctx` key。

-----

<a id="related-documentation"></a>
## 相关文档

- [Provider 包参考](providers/README.md)——存储、桥接、目录与用量查询的完整说明。
- [`settings/`](../settings/settings/src/schemas.ts)——`Provider` / `Model` / `UsageScript` schema，以及种子行来源的 `config.json` 默认值。
- [`registry/`](../registry/registry/src/index.ts)——目录路由解析所依据的注册表来源（`presets`、`modelsdev`、`openai`、`anthropic`）。
- [`usage/`](../usage/usage/README.md)——按次调用为已解析模型行计价的账本。
- [`api/routes/core/provider.ts`](../api/server/src/routes/core/provider.ts)——本包之上的 HTTP 表面，包括 `/usage` 与 `/usage/test`。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本域只放一个包是有意为之：存储、预置与用量查询共享同一套词汇（provider key、模型 id、协议、`apiKeyField`）和同一个事实来源，拆分它们就意味着镜像 schema。面向 provider 的新行为应当落在 `providers/providers`，除非它不再依赖这套词汇，否则不要另立兄弟包。

</details>
