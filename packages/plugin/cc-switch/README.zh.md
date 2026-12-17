---
description: "lucky 内置的 provider 来源插件 —— 在 lucky 的 provider 来源层注册预置、模型目录与图标来源。"
kind: "package-reference"
---

# @lucky/cc-switch

[English](README.md) | 中文

## 摘要

本包是 lucky 的内置插件（位于 `packages/plugin/cc-switch`），实现内置 provider 来源。lucky 的 provider 层只提供接缝：`@lucky/registry` 存放插件注册的来源与适配器，`@lucky/providers` 在其上暴露路由。本插件在内存中读取本机已安装数据源的预置、模型列表、图标目录与图标资源——仓库里不拷贝也不维护这些资源。它注册一个 provider 来源与适配器，提供 `search`、`presets`、`icon`、`icons`、`catalog`、`detail` 钩子。

去掉这个插件，provider 界面就没有该内置来源数据且不报错；核心不携带任何来源代码或资源。

## 使用本包

`@lucky/plugin-host` 在 lucky host 上挂载这个内置插件，无需配置。插件注册：

- 通过 `ctx.lucky.adapters.registerSource` 注册 provider 来源（`kind: provider`）
- 通过 `ctx.lucky.adapters.register` 注册适配器：`search`（统一 provider 搜索）、`presets`（添加 provider 的快速填充列表）、`icon`（图标字节，经 `/api/v1/providers/presets/icon/:source/:slug` 提供）、`icons`（图标元数据目录，供 `/api/v1/providers/icons`）、`catalog`（`/api/v1/providers/catalog` 模型行）与 `detail`（`/api/v1/providers/catalog/detail`）

## 延伸阅读

- `cc-switch.ts` —— 来源定位、资源提取、预置映射与图标元数据提取（自检在 `cc-switch.selfcheck.mts`）
- `@lucky/agent-sdk` —— lucky host 插件契约（`ctx.lucky`）
- `@lucky/registry` —— provider 来源与适配器接缝
- `@lucky/providers` —— provider 路由
