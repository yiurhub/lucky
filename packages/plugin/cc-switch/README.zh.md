---
description: "lucky 内置的 provider 来源插件 —— 在 lucky 的 provider 来源层注册预置、模型目录与图标来源。"
kind: "package-reference"
---

# @lucky/cc-switch

[English](README.md) | 中文

## 摘要

本包是 lucky 的内置插件（位于 `packages/plugin/cc-switch`），实现内置 provider 来源。lucky 的 provider 层只提供接缝：`@lucky/registry` 存放插件注册的来源与适配器，`@lucky/providers` 在其上暴露路由。本插件在内存中读取本机已安装数据源的预置、模型列表、图标目录、图标资源与用量查询表——仓库里不拷贝也不维护这些资源。它注册一个 provider 来源与适配器，提供 `search`、`presets`、`icon`、`icons`、`catalog`、`detail`、`usageQuery`、`usageScriptDefaults` 与 `usageConfig` 钩子，在插件行挂载时于后台预热提取，使首次 provider/用量调用直接读取内存，并基于提取出的检测表实现原生 coding-plan / 余额查询。

去掉这个插件，provider 界面就没有该内置来源数据与原生用量查询，并以明确的适配器错误失败；核心不携带任何来源代码、资源或 provider 用量表。

## 使用本包

`@lucky/plugin-host` 在 lucky host 上挂载这个内置插件，无需配置。插件注册：

- 通过 `ctx.lucky.adapters.registerSource` 注册 provider 来源（`kind: provider`）
- 通过 `ctx.lucky.adapters.register` 注册适配器：`search`（统一 provider 搜索）、`presets`（添加 provider 的快速填充列表）、`icon`（图标字节，经 `/media/providers/:source/:slug` 提供）、`icons`（图标元数据目录，供 `providers.providerIcons` RPC）、`catalog`（`providers.providerCatalog` 模型行）、`detail`（`providers.catalogDetail`）、`usageQuery`（原生 `token_plan` / `balance` 查询）、`usageScriptDefaults`（新添加 provider 时播种的配置）与 `usageConfig`（模板、检测表、默认值与展示文案，供 `providers.providerUsageConfig`）

## 延伸阅读

- `cc-switch.ts` —— 来源定位、资源提取、预置映射、图标元数据与用量配置提取（测试在 `tests/cc-switch.spec.ts`）
- `coding-plan.ts` —— 基于提取检测表的 coding-plan 识别、按厂商查询/解析与 Volcengine SigV4 签名（测试在 `tests/coding-plan.spec.ts`）
- `balance.ts` —— 基于提取检测表的余额识别与按厂商响应解析（测试在 `tests/balance.spec.ts`）
- `usage-query.ts` —— 原生用量查询模板应答与用量脚本播种
- `@lucky/agent-sdk` —— lucky host 插件契约（`ctx.lucky`）
- `@lucky/registry` —— provider 来源与适配器接缝
- `@lucky/providers` —— provider 路由
