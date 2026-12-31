---
description: "lucky 的通用语言镜像接缝的 dsh 适配器：把 dsh 的 locale 偏好发布为 AgentLocaleService（ctx.localeSync）。"
kind: "package-reference"
---

# @lucky/dsh-locale

[English](README.md) | 中文

## 摘要

`@lucky/dsh-locale` 是 `AgentLocaleService` 的 dsh 实现。dsh 的 `locale` 设置就是持久语言偏好；本插件把它发布为 `ctx.localeSync`，并把变化转接到 lucky 的 `locale:changed` 总线事件。控制台的语言路由只面对这个缝，其他 agent 适配器也能把同一偏好映射进自己的语言设置。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [已知限制与延后工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

bundle patch 把它挂成 `lucky-locale` 行，无需其他配置。它等待 dsh 的 settings 服务（`inject: ['settings']`）并 provide `ctx.localeSync`。

| 方法 | dsh 操作 |
|---|---|
| `read()` | `locale` 设置行的 `preference`，没有则 null |
| `write(locale)` | `ctx.settings.update('locale', { preference })` |
| `watch(listener)` | 过滤 `locale` 的 `settings/document-updated` 订阅；返回 disposer |

### 何时选择它

只要连接的 agent 是 dsh——默认情况——就用它。其他 agent 适配器实现同一接口，控制台的语言同步随之跟随。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

- **偏好归 dsh。** dsh 的 `locale` 设置是唯一的存储；本插件读写它，并通过 `watch` 把 dsh 侧改动转回 lucky 的总线。最后已知的语言缓存在内存里，读取不必重建完整的设置投影。
- **这里没有语言引擎。** dsh 的客户端语言运行时与词典仍归 dsh；插件只碰一行设置。写入在短定时器后合并并立即返回，慢速设置 reconcile 放到后台而不是卡在点击上；行值惰性读取并缓存，watch 读取推迟到触发事件的 describe 过程之外。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`@lucky/agent-contract`](../../packages/agent/contract/src/index.ts) —— 本插件实现的 `AgentLocaleService` 契约。
- [`@lucky/events`](../../packages/util/events/src/index.ts) —— 转接语言变化事件的窗口总线。

-----

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **dsh 设置行必须存在。** 没有 web profile 的 `locale` 行时插件不加载（`inject` 等待），`ctx.localeSync` 缺席。
