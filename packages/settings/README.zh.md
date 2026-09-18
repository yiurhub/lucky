---
description: "settings 领域映射：所有 lucky 表层用于校验的配置契约，以及拥有 ~/.lucky/config.json 的 store。"
kind: "package-group"
---

# settings/ —— 配置家族

[English](README.md) | 中文

## 概述

settings 家族拥有 lucky 记住的用户选择：存在哪些 provider 与模型、某个会话使用哪一个、对话从哪里开始、上下文如何压缩，以及会话绑定到哪个 persona。`settings/` 既是契约也是 store——Zod schema、默认文档、`~/.lucky` 路径，以及负责监听、迁移、缓存并自愈 `config.json` 的加载器。读取或写入它的表层（config、provider、model、persona 与 usage 路由，桌面设置窗口，注入 persona 与 memory 的插件行）留在各自领域中并按名字 import 本包。配置只有一处 store、一份 schema；出现第二份正是这个领域存在的意义所在。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`settings/`](settings/README.zh.md) | 配置契约——Zod schema、默认文档，以及热重载的 `~/.lucky/config.json` store | —（库；由后端、桌面端与插件行 import） |

-----

<a id="related-documentation"></a>
## 相关文档

- [根 README](../../README.md)——`~/.lucky/` 布局与 `config.json` 承载的内容。
- [permissions 领域](../permissions/README.zh.md)——审批规则，刻意保存在它们自己的文件中。
- [registry 领域](../registry/README.zh.md)——设置窗口所搜索的安装源。
- [util 领域](../util/README.zh.md)——本领域所依据的主目录路径，以及它上报日志所用的日志器。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

这个领域只有一个包，落地页却依然存在：`packages/<domain>/<name>` 的形状让每个能力都有目录，因此当第二个属于 settings 的包出现时（只含 schema 的拆分、设置同步辅助函数），它的链接与表格行已经就位。若某个包开始拥有并非配置的用户可见状态——缓存、队列、会话级存储——那是一个新领域，而不是这里的新一行。

</details>
