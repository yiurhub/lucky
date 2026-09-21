---
description: "permissions 领域映射：审批规则引擎，以及裁决一次工具调用所用的 bash 安全检查。"
kind: "package-group"
---

# permissions/ —— 审批家族

[English](README.md) | 中文

## 概述

permissions 家族决定一次工具调用能否不经人工确认就执行。`permissions/` 保存用户的分层 allow/deny 规则，把调用与规则匹配，并返回 `allow` / `deny` / `prompt` 裁决；同一个包携带该裁决所依赖的 bash 分析——只读分类器、注入与 zsh 黑名单，以及安全包装器剥离。把引擎置于 dsh 原生审批瀑布之前的插件位于 `plugins/`，自身不持有任何规则；而真正约束一个回合的模式是 dsh 的预设，不属于本领域。一处 store、一个决策函数，且没有授予权：这里的规则只可能收紧。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`permissions/`](permissions/README.zh.md) | `~/.lucky/permissions.json` 中的五层 allow/deny 规则、工具审批裁决，以及自动放行快速路径背后的 bash 过滤器集合 | 注册于 `approval/request`（经由 `@lucky/dsh-permissions`） |

-----

<a id="related-documentation"></a>
## 相关文档

- [根 README](../../README.md)——`~/.lucky/` 布局中的 `permissions.json`。
- [settings 领域](../settings/README.zh.md)——本领域获取主目录路径所用的配置契约。
- [util 领域](../util/README.zh.md)——本领域上报日志所用的共享辅助函数。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

bash 部分是来自 Claude Code 的逐字移植，且刻意保持如此——当 CC 的行为就是参照时，应当移植并注明来源行号，而不是重新推导一套 lucky 特有的规则。引擎的不对称性正是设计本身：它可以拒绝、可以把问题交出去，而 allow 规则只以「人类已经给过的那次授权」的身份作答——让未经授权的调用运行的那个预设，仍然属于 dsh。

</details>
