---
description: "人格家族地图：角色存储与绑定映射，外加渲染角色卡与注册编辑工具的 dsh 插件，面向浏览该分组的用户与维护者。"
kind: "package-group"
---

# persona/ —— 角色家族

[English](README.md) | 中文

## Summary

人格家族定义 agent 正在扮演谁。`persona/` 拥有 `~/.lucky/characters/` 下的角色文件与 `config.json` 中的会话→人格绑定；dsh 插件拥有提示词面 —— 角色卡、用户自己的人格提示词，以及该提示词可插值的变量 —— 还有 `edit_persona` 工具。一个门面、两个消费者、一个绑定存储：某个会话渲染的人格，就是它该回合组装时所请求的那个，每一步都如此，而不是会话创建时缓存下来的值。

## Table of Contents

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者注记](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`persona/`](persona/README.zh.md) | 角色文件、惰性的默认播种、按 mtime 的列表缓存、会话绑定映射，以及 `edit_persona` 实现 | ——（纯模块） |
| [`@lucky/dsh-persona`](../../plugins/lucky-persona/src/index.ts) | dsh 插件：`lucky:persona` 角色卡段落、来自其自身设置命名空间的 `lucky:persona-prompt` 用户提示词、人格变量，以及保持缓存最新的监听器 | 注册到 `ctx.systemPrompt` |
| [`@lucky/dsh-tools`](../../plugins/lucky-tools/src/persona.ts) | dsh 插件：注册 `edit_persona`（已被 dsh 自带定义占用的槽位保持不动），且它的待处理调用卡取自 `@lucky/tools` 里的 lucky 渲染提示 | 注册到 `ctx.tools` |

-----

<a id="related-documentation"></a>
## 相关文档

- [`persona/` README](persona/README.zh.md) —— 存储、绑定解析顺序与工具契约。
- [`@lucky/api-server`](../api/server/src/rpc/org.ts) —— `personas.*` RPC 方法（列举、新建、更新、setAvatar、删除），头像字节由 `routes/org/persona.ts` 提供。
- [`@lucky/settings`](../settings/settings/src/schemas.ts) —— `Persona` 及其 `Live2DConfig`，存储与渲染器共读的形状。
- [根 README](../../README.md) —— 单仓布局与 `~/.lucky/` 磁盘目录树。
- [CLAUDE.md](../../CLAUDE.md) —— 本家族所遵循的架构约定，含"单一绑定存储"这一条。

-----

<a id="dev-note"></a>
## 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

无。

</details>
