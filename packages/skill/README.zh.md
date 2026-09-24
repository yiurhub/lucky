---
description: "技能家族地图：~/.lucky/skills 仓库、它的枢纽安装器，以及把同一目录注册到 ctx.skills 上的 dsh 插件，面向浏览该分组的用户与维护者。"
kind: "package-group"
---

# skill/ —— 技能仓库家族

[English](README.md) | 中文

## Summary

技能家族让可复用的任务指令可被发现、并按需加载。`skill/` 拥有仓库（`~/.lucky/skills/<name>/SKILL.md`）、从七个注册表适配器抓取包、隔离恶意包，并为注入预备技能正文；dsh 插件把 lucky 的技能根注册到 `ctx.skills` 上，于是 dsh 循环自己的目录与 lucky 面板是同一套，并把 lucky 自身代码树携带的技能（`.agents/skills`）挂为同一个 provider 的第二个根。模型能调用的一切最终都经由 dsh 的技能注册表 —— lucky 提供的是仓库与管理面，不是第二套目录。

## Table of Contents

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者注记](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`skill/`](skill/README.zh.md) | `~/.lucky/skills` 仓库：扫描与解析、经七个适配器的枢纽搜索/下载、安装隔离审查、完整性检查、正文加载与预处理 | ——（纯模块） |
| [`@lucky/dsh-skill`](../../plugins/lucky-skill/src/index.ts) | dsh 插件：把 dsh 自己的文件系统技能 provider 挂到 lucky 的技能根上，发现、frontmatter 解析、调用策略与目录监听全归 dsh | 仅提供该行 |

本家族只放一个包。lucky 自身代码树携带的技能位于 `.agents/skills/`（`lucky-character`、`lucky-knowledge`、`lucky-providers`、`lucky-tts`、`lucky-gateway`），由同一个插件挂为第二个根；其中 knowledge 的提示词上下文是 `plugins/lucky-knowledge`。

仓库还有两个非 dsh 消费者：[`@lucky/api-server`](../api/server/src/routes/capability/skills.ts) 经 `/api/v1/skills` 承担全部管理操作，[`@lucky/bootstrap`](../boot/bootstrap/src/setup.ts) 把 `initDefaultSkills()` 作为 `skills` 启动阶段调用。

-----

<a id="related-documentation"></a>
## 相关文档

- [`skill/` README](skill/README.zh.md) —— 仓库、适配器、隔离审查与提示词路径。
- [`@lucky/registry`](../registry/registry/src/index.ts) —— 来源解析与跨源搜索，与 MCP 家族共用。
- [根 README](../../README.md) —— 单仓布局与后端/桌面/dsh 的分工。
- [CLAUDE.md](../../CLAUDE.md) —— 本家族所遵循的架构约定，含 dsh-first 原则与陈旧构建产物警告。

-----

<a id="dev-note"></a>
## 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

无。

</details>
