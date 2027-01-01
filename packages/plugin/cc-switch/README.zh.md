---
description: "lucky 内置的 cc-switch 插件 —— 在内存中读取本机已安装 cc-switch 应用的提供方预置、模型目录、图标、添加表单词汇与用量查询表，并把它们作为提供方来源与适配器注册到 lucky 的 provider 层。"
kind: "package-reference"
---

# @lucky/cc-switch

[English](README.md) | 中文

## 概述

本包是 lucky 的内置插件（位于 `packages/plugin/cc-switch`），实现内置 provider 来源。lucky 的 provider 层只提供接缝：`@lucky/registry` 存放插件注册的来源与适配器，`@lucky/providers` 在其上暴露路由。本插件在内存中读取本机已安装 cc-switch 应用的预置、模型列表、图标目录、图标资源与用量查询表——仓库里不拷贝也不维护这些资源。它注册一个 provider 来源与适配器，提供 `search`、`presets`、`icon`、`icons`、`catalog`、`detail`、`usageQuery`、`usageScriptDefaults` 与 `usageConfig` 钩子，在插件行挂载时于后台预热提取，使首次 provider/用量调用直接读取内存，并基于提取出的检测表实现原生 coding-plan / 余额查询。

去掉这个插件，provider 界面就没有该内置来源数据与原生用量查询，并以明确的适配器错误失败；核心不携带任何来源代码、资源或 provider 用量表。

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

lucky bundle 把本插件挂载为宿主树上的 `lucky-cc-switch` 行，`@lucky/plugin-host` 的 `builtinLuckyPlugins()` 会把它与其他内置包一起列进插件清单；无需配置。其注册由 effect 托管，因此 dsh HMR 可以干净地注销并重新注册。插件注册：

- 通过 `ctx.adapters.registerSource` 注册 provider 来源（`kind: provider`，id `cc-switch`，内置，适配器 `cc-switch`）
- 通过 `ctx.adapters.register` 注册适配器：`search`（统一 provider 搜索）、`presets`（添加 provider 的快速填充列表）、`form`（添加 provider 的协议格式、分类与认证字段选项及其提取标签，供 `providers.providerFormConfig`）、`icon`（图标字节，经 `/media/providers/:source/:slug` 提供）、`icons`（图标元数据目录，供 `providers.providerIcons` RPC）、`catalog`（`providers.providerCatalog` 模型行）、`detail`（`providers.catalogDetail`）、`usageQuery`（原生 `token_plan` / `balance` 查询）、`usageScriptDefaults`（新添加 provider 时播种的配置）与 `usageConfig`（模板、检测表、默认值与展示文案，供 `providers.providerUsageConfig`）

### 何时选用

它是 lucky 唯一自带的 provider 来源，由 lucky bundle 始终挂载；它需要同一台机器上安装 cc-switch 桌面应用。移除本插件后，provider 界面就失去内置预置、目录行、图标与原生用量查询。

### 可观测的成功与失败

能读到 cc-switch 应用时，provider 搜索、预置、图标、目录行与用量钩子都从内存提取结果作答；冷启动后的首次调用可能付出提取成本，行的后台预热把这件事移出 apply 路径。在找到或读到应用之前，搜索、预置、图标与目录行返回空，用量钩子回答 `undefined` 而不是抛错，提取会在短暂退避后重试。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节说明数据从哪来、如何缓存；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

- **读已安装的应用，不留副本。** Tauri 把 cc-switch 前端以明文 `/assets/...` 键加 Brotli 数据的形式嵌入；`cc-switch.ts` 定位已安装的可执行文件，按 mtime 每次只读一次，在内存中解压 JS 块，并用 Acorn 的标准 JS 解析器找出预置数组、图标映射、元数据与 zh 语言 JSON 字面量。本地应用更新在下一次读取时自然流入。
- **提取有缓存，失败会退避。** 提取结果按可执行文件的 mtime 缓存在操作系统临时目录下；失败的读取记住 30 秒后才重试。
- **用量查询来自提取出的表。** `coding-plan.ts` 与 `balance.ts` 用提取出的检测表识别 provider，并查询或解析各厂商的原生响应（含 Volcengine SigV4 签名）；`usage-query.ts` 应答模板请求并播种用量脚本。
- **添加表单词汇来自提取出的语言表。** `extractFormConfig` 从 zh 语言包的 JSON 字面量读取协议格式、分类与 Anthropic 认证字段标签，并用提取出的预置声明的分类补全分类列表，再通过 `providers.providerFormConfig` 提供。
- **预热而非惰性。** `apply` 用 `setImmediate` 调度 `warmCcSwitch()`（已 unref，释放时清除），让首次 provider 或用量调用直接读内存。
- **注册归 effect。** 来源、适配器与预热都在 `ctx.effect` 内注册，因此释放该行会注销来源与适配器。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件：来源与适配器注册、search、presets、form、catalog、detail、icon 与 usage 钩子 |
| [`src/cc-switch.ts`](src/cc-switch.ts) | 来源定位、资源提取、预置映射、图标元数据、添加表单词汇与用量配置提取（测试在 `tests/cc-switch.spec.ts`） |
| [`src/coding-plan.ts`](src/coding-plan.ts) | 基于提取检测表的 coding-plan 识别、按厂商查询/解析与 Volcengine SigV4 签名（测试在 `tests/coding-plan.spec.ts`） |
| [`src/balance.ts`](src/balance.ts) | 基于提取检测表的余额识别与按厂商响应解析（测试在 `tests/balance.spec.ts`） |
| [`src/usage-query.ts`](src/usage-query.ts) | 原生用量查询模板应答与用量脚本播种 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`@lucky/agent-sdk`](../agent-sdk/README.zh.md) —— lucky host 插件契约（`HostContext`）与 `ctx.adapters` 注册。
- [`@lucky/plugin-host`](../host/README.zh.md) —— 提供 `ctx.adapters` 并列出内置 lucky 包的宿主行。
- [`@lucky/registry`](../../registry/registry/README.zh.md) —— provider 来源与适配器接缝。
- [`@lucky/providers`](../../providers/providers/README.zh.md) —— 读取适配器钩子的 provider 路由。
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) —— 挂载本插件的 `lucky-cc-switch` 行。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包不贡献提示词段、工具定义或任何其他模型可见文本。

#### KV Cache 影响

无；本包从不改动模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **本机必须安装 cc-switch 应用** —— 没有可读的应用时，搜索、预置、图标与目录行返回空，表单与用量钩子回答 `undefined`；失败的读取在 30 秒后重试。
- **它是只读镜像** —— 仓库里不持久化任何东西；提取缓存在操作系统临时目录下、按可执行文件 mtime 作键，应用更新后在下一次读取时刷新。
- **搜索与目录只覆盖预置** —— 查询短于两个字符时 `search` 返回全部预置，否则匹配预置 id、名字、base URL 与模型 id；`detail` 的同级模型上限为 50。
- **预置的协议取 cc-switch 自己的声明** —— `apiFormat`，其次是 `settingsConfig.api` 里的 pi-ai 协议 id，原样保留。cc-switch 自家应用族的预置两者都不带，按其配置的 env 取该族的默认值；提取器不记录来源应用族，这部分行是推断而非声明。
- **原生用量查询只覆盖被识别出的提供方** —— 只有提取出的检测表识别出该 provider 时 `usageQuery` 才作答，否则返回 `undefined`。
- **移除本插件会清空内置来源** —— provider 控制台退回到明确的适配器错误。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

来源 id 与适配器 id 都是 `cc-switch`，这些钩子正是 `@lucky/registry` 与 `@lucky/providers` 读取的契约；改名会静默弄坏路由。提取按可执行文件的 mtime 作键并缓存在操作系统临时目录，因此绕过该键去读可执行文件的改动会让每次调用都重新提取。所有注册都留在 `ctx.effect` 内，好让 HMR 在重新注册前释放来源与适配器。

</details>
