---
description: "记忆家族地图：精选笔记存储与扁平文件知识库，外加把它们注入为提示词段落的 dsh 插件，面向浏览该分组的用户与维护者。"
kind: "package-group"
---

# memory/ —— 记忆与知识家族

[English](README.md) | 中文

## Summary

记忆家族承载 agent 无需被反复告知就该带进回合的东西：跨会话用户画像、某个会话自己的工作笔记，以及角色的知识库。`memory/` 以 `~/.lucky/` 下的纯文件形式拥有这两个存储，并拥有所有读取方对它们的视图；dsh 插件拥有提示词段落与面向模型的工具。因为解析器只有一个、预算表只有一张、路径只有一套，手改与工具写入会以完全相同的方式抵达模型。

## Table of Contents

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者注记](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`memory/`](memory/README.zh.md) | 两个存储：笔记文件及其条目 API、知识目录与事实渲染器、播种默认值 | ——（纯模块） |
| [`@lucky/dsh-memory`](../../plugins/lucky-memory/src/index.ts) | dsh 插件：`<notes>` 提示词上下文，外加带 add/replace/remove/批量语义与注入隔离审查的 `memory` 工具 | 注册到 `ctx.tools` |
| [`@lucky/dsh-knowledge`](../../plugins/lucky-knowledge/src/index.ts) | dsh 插件：`<knowledge>` 提示词上下文，按定时器刷新 | 注册到 `ctx.systemPrompt` |

-----

<a id="related-documentation"></a>
## 相关文档

- [`memory/` README](memory/README.zh.md) —— 磁盘形态、预算、播种规则与导出面。
- [`@lucky/api-server`](../api/server/src/routes/org/memory.ts) —— `GET /api/v1/memory/graph`，为控制台面板把笔记、知识与角色卡拼在一起。
- [根 README](../../README.md) —— 单仓布局，以及本家族占据大头的 `~/.lucky/` 目录树。
- [CLAUDE.md](../../CLAUDE.md) —— 本家族所遵循的架构约定，含"提示词持有的状态不设镜像"这一条。

-----

<a id="dev-note"></a>
## 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

无。

</details>
