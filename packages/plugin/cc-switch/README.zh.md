---
description: "lucky 内置的 cc-switch 插件 —— 把本机已安装 cc-switch 应用的预置、模型目录与图标注册到 lucky 的 provider 来源层。"
kind: "package-reference"
---

# @lucky/cc-switch

[English](README.md) | 中文

## Summary

`@lucky/cc-switch` 是 lucky 的内置插件（位于 `packages/plugin/cc-switch`），实现 cc-switch 这个 provider 来源。lucky 的 provider 层只提供接缝：`@lucky/registry` 存放插件注册的来源与适配器，`@lucky/providers` 在其上暴露路由。本插件在内存中逆向提取本机安装的 cc-switch 应用内嵌的预置、模型列表、图标目录与图标资源——仓库里不拷贝也不维护这些资源，本地应用更新后下一次读取即更新。它注册一个 provider 来源与适配器，提供 `search`、`presets`、`icon`、`icons`、`catalog`、`detail` 钩子。

去掉这个插件，provider 界面就没有 cc-switch 数据且不报错；核心不携带任何 cc-switch 代码或资源。

## 使用本包

由 `@lucky/plugin-host` 在 lucky 宿主上挂载这个内置插件；没有配置项。插件注册：

- 通过 `ctx.lucky.adapters.registerSource` 注册来源 `cc-switch`（`kind: provider`，adapter `cc-switch`）
- 通过 `ctx.lucky.adapters.register` 注册适配器 `cc-switch`：`search`（统一 provider 搜索）、`presets`（添加 provider 的快速填充列表）、`icon`（图标字节，经 `/api/v1/providers/presets/icon/cc-switch/:slug` 提供）、`icons`（本机应用的图标元数据目录，供 `/api/v1/providers/icons`）、`catalog`（`/api/v1/providers/catalog` 模型行）与 `detail`（`/api/v1/providers/catalog/detail`）

## 延伸阅读

- `cc-switch.ts` —— exe 定位、Brotli 资源解包、Acorn JS 解析、预置映射与图标元数据提取（自检在 `cc-switch.selfcheck.mts`）
- `@lucky/agent-sdk` —— lucky 主机插件契约（`ctx.lucky`）
- `@lucky/registry` —— provider 来源与适配器接缝
- `@lucky/providers` —— provider 路由
