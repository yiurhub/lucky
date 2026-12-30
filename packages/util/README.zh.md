---
description: "util 领域映射：lucky 后端、其 dsh 插件与桌面客户端都按名字 import 的共享库——事件总线、主目录根路径，以及一个跨领域辅助函数打包体。"
kind: "package-group"
---

# util/ —— 共享工具

[English](README.md) | 中文

## 概述

`util/` 组为 lucky 的其余部分提供共享的机制原语，而不是重复实现。它涵盖进程级事件总线、`~/.lucky` 根目录的唯一派生、应用图标资源包，以及一个刻意不拆分的跨领域辅助函数打包体——日志器、提示词注入扫描、缓冲解码、中止截止时间、应用包定位器与 token 比较。这里的每个条目都是库：不注册 ctx 服务、不提供组合行、除被要求写入的文件外不拥有用户可见状态，领域语义留在 import 它们的那个包中。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

每个包提供的是原语而不是能力；打开对应包页面了解如何使用。四个包都不注册自己的 ctx key 或事件。

| 包 | 职责 | ctx key |
|---|---|---|
| [`core/`](core/README.zh.md) | 日志器、注入扫描、缓冲解码、中止截止时间与三个小型原语，共用一个 import 面 | — |
| [`events/`](events/README.zh.md) | 进程级事件总线，在 lucky 的多份构建产物间共享 | — |
| [`home-paths/`](home-paths/README.zh.md) | `~/.lucky` 用户数据根目录的唯一派生 | — |
| [`assets/`](assets/README.zh.md) | 后端、web 应用、桌面外壳与打包器共用的 favicon/icon 文件及其解析路径 | — |

-----

<a id="related-documentation"></a>
## 相关文档

- [根 README](../../README.md)——`util/` 在所有包中的位置，以及 `~/.lucky/` 下有什么。
- [settings 领域](../settings/README.zh.md)——配置契约，也是主目录路径的主要消费者。
- [permissions 领域](../permissions/README.zh.md)——经由 util 日志器上报故障的领域。
- [registry 领域](../registry/README.zh.md)——同样如此。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

能落到这里的门槛是"不止一棵树需要它，且没有领域拥有它"。这正是 `core/` 是一个含许多不相关模块的包、而不是五个单文件包的原因——拆分它们会多出五个包清单和五条版本线，却什么也换不来，因为没有消费者需要子路径 import 拿不到的子集。反向的规则同样重要：知道技能、persona 或会话的辅助函数属于那个领域，哪怕有两个领域都会 import 它。

</details>
