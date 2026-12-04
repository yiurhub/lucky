---
description: "lucky 的通用主题镜像接缝的 dsh 适配器：把 dsh 的 ui-theme 偏好发布为 AgentThemeService（ctx.themeSync）。"
kind: "package-reference"
---

# @lucky/dsh-theme

[English](README.md) | 中文

## 摘要

`@lucky/dsh-theme` 是 `AgentThemeService` 的 dsh 实现。lucky 拥有持久主题偏好（`~/.lucky/theme.json`）、每个窗口的模式和 `theme:changed` 总线事件；dsh 的 agents 窗口有自己的 `ui-theme` 设置。本插件把该设置发布为 `ctx.themeSync`，控制台的主题路由因此只面对一个引擎无关的形状，其他 agent 适配器也能把同一偏好镜像进自己的主题设置。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [已知限制与延后工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

bundle patch 把它挂成 `lucky-theme` 行，无需其他配置。它等待 dsh 的 settings 服务（`inject: ['settings']`）并 provide `ctx.themeSync`。

| 方法 | dsh 操作 |
|---|---|
| `read()` | `ui-theme` 设置行的 `preference`，没有则 null |
| `write(mode)` | `ctx.settings.update('ui-theme', { preference })` |
| `watch(listener)` | 过滤 `ui-theme` 的 `settings/document-updated` 订阅；返回 disposer |

### 何时选择它

只要连接的 agent 是 dsh——默认情况——就用它。其他 agent 适配器实现同一接口，控制台的主题同步随之跟随。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

- **偏好归 lucky。** 持久文件与总线在 lucky 侧；本插件只把值镜像进 dsh 设置，并通过 `watch` 把 dsh 侧改动转回。
- **这里没有主题引擎。** dsh 的客户端主题运行时与 token 表仍归 dsh；插件只碰一行设置。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) —— 本插件实现的 `AgentThemeService` 契约。
- [`@lucky/settings`](../../packages/settings/settings/src/theme.ts) —— 持久偏好及其模式。

-----

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **dsh 设置行必须存在。** 没有 web profile 的 `ui-theme` 行时插件不加载（`inject` 等待），`ctx.themeSync` 缺席。
