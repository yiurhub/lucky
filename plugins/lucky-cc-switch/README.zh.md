---
description: "lucky 内置的 cc-switch 插件 —— 把本机已安装 cc-switch 应用的预置、模型目录与图标注册到 lucky 的 provider 来源层。"
kind: "package-reference"
---

# @lucky/cc-switch

[English](README.md) | 中文

## Summary

`@lucky/cc-switch` 是 lucky 的内置插件，实现 cc-switch 这个 provider 来源。lucky 的 provider 层只提供接缝：`@lucky/registry` 存放插件注册的来源与适配器，`@lucky/providers` 在其上暴露路由。实现全部在本插件里，通过 `ctx.lucky.adapters` 注册 —— 它读取本机安装的 cc-switch 应用（内存中 Brotli 解压其内嵌的预置数组、模型列表与图标资源），注册一个 provider 来源与适配器，提供 `search`、`presets`、`icon`、`catalog`、`detail` 钩子。

去掉这个插件，provider 界面就没有 cc-switch 数据且不报错；核心不携带任何 cc-switch 代码或资源。

## 使用本包

bundle patch 只声明一行：`lucky-cc-switch` → `@lucky/cc-switch`。没有配置项。插件注册：

- 通过 `ctx.lucky.adapters.registerSource` 注册来源 `cc-switch`（`kind: provider`，adapter `cc-switch`）
- 通过 `ctx.lucky.adapters.register` 注册适配器 `cc-switch`：`search`（统一 provider 搜索）、`presets`（添加 provider 的快速填充列表）、`icon`（预置图标字节，经 `/api/v1/providers/presets/icon/cc-switch/:slug` 提供）、`catalog`（`/api/v1/providers/catalog` 模型行）与 `detail`（`/api/v1/providers/catalog/detail`）

## 延伸阅读

- `cc-switch.ts` —— exe 定位、Brotli 资源解包、安全 JS 字面量解析与预置映射（自检在 `cc-switch.selfcheck.mts`）
- `@lucky/agent-sdk` —— lucky 主机插件契约（`ctx.lucky`）
- `@lucky/registry` —— provider 来源与适配器接缝
- `@lucky/providers` —— provider 路由
