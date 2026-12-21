---
description: "lucky 的通用主题镜像接缝的 dsh 适配器：把 dsh 的 ui-theme 偏好发布为 AgentThemeService（ctx.themeSync）。"
kind: "package-reference"
---

# @lucky/dsh-theme

[English](README.md) | 中文

## 摘要

`@lucky/dsh-theme` 是 `AgentThemeService` 的 dsh 实现。dsh 的 `ui-theme` 设置就是持久主题偏好；本插件把它发布为 `ctx.themeSync`，并把变化转接到 lucky 的 `theme:changed` 总线事件。控制台的主题路由只面对这个缝，其他 agent 适配器也能把同一偏好映射进自己的主题设置。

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
- **这里没有主题引擎。** dsh 的客户端主题运行时与 token 表仍归 dsh；插件只碰一行设置。写入在短定时器后合并并立即返回，慢速设置 reconcile 放到后台而不是卡在点击上；行值惰性读取并缓存，watch 读取推迟到触发事件的 describe 过程之外。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) —— 本插件实现的 `AgentThemeService` 契约。
- [`@lucky/events`](../../packages/util/events/src/index.ts) —— 主题变化转接到窗口总线。

-----

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **dsh 设置行必须存在。** 没有 web profile 的 `ui-theme` 行时插件不加载（`inject` 等待），`ctx.themeSync` 缺席。
