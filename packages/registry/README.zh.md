---
description: "registry 领域映射：设置窗口用来搜索技能、MCP server 与 provider 预设的可插拔安装源。"
kind: "package-group"
---

# registry/ —— 安装源家族

[English](README.md) | 中文

## 概述

当用户想要点新东西时，registry 家族就是 lucky 的查找处：一个技能、一个 MCP server、一个 provider 预设。`registry/` 保存内置来源清单、`~/.lucky/registries.json` 中的用户覆盖项、设置窗口渲染适配器选择器所用的目录，以及把一次查询扇出到所有启用来源、按信任度去重并返回命中的统一搜索。适配器本体随它们服务的能力而居——技能适配器在 `skill/`，MCP 与 provider 适配器在这里——而下载随被安装的对象而居：本领域解析某个东西*来自哪里*，从不负责*如何*写入。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`registry/`](registry/README.zh.md) | 同一搜索契约背后的内置与用户安装源，含每来源适配器、按信任度去重，以及 MCP 详情/安装辅助函数 | —（库；registry、skill、MCP 与 provider 路由调用它） |

-----

<a id="related-documentation"></a>
## 相关文档

- [根 README](../../README.md)——本领域覆盖项文件所属的 `~/.lucky/` 布局。
- [settings 领域](../settings/README.zh.md)——主目录路径，以及一次 MCP 安装所写入的 `mcpServers` 映射。
- [util 领域](../util/README.zh.md)——来源失败所经由上报的日志器。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

这个领域只有一个包，原因与其他单包领域相同：`packages/<domain>/<name>` 的形状让该能力在还需要第二个模块之前就有了归属。值得保留的性质是 `ADAPTER_CATALOG` 始终是"来源能是什么"的唯一公告处——设置窗口渲染它而不是自留一份清单，因为两者已经漂移过一次。

</details>
