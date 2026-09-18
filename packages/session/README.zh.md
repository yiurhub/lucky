---
description: "session 域地图：会话日志门面与后端、桌面共用的对话数据契约，供浏览本域的使用者与维护者参考。"
kind: "package-group"
---

# session/ —— 对话数据家族

[English](README.md) | 中文

## 概要

session 域拥有对话数据表面：基于 dsh 会话日志的门面（生命周期、会话记录、统计），以及 API 路由与桌面都引入的形状、zod schema 与 token 计数。当一个模块要读取或改动一段对话，或需要其中某个形状时，就用 `session/`。日志本身是 dsh 的、位于 dsh home 之下；日志承载不了的字段搭在 `~/.lucky/config.json` 的映射里，因此本家族里没有任何东西是自己的存储。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`session/`](session/README.md) | 基于 dsh 会话日志的生命周期、路由所服务的会话记录读取、聚合统计，以及 `SessionConfig` / `SessionMessage` / `SessionStats` 契约与 BPE token 计数器 | — |

本包不注册服务：它驱动 dsh 的会话持久化、会话存储与模型选择 API，并在宿主下线时回答 `null` / `[]` / `false`。

-----

<a id="related-documentation"></a>
## 相关文档

先读包的 README，再看 monorepo 指南了解哪些存储位于何处。

- [session 包](session/README.md) —— 生命周期、会话记录与统计表面，以及存储归属划分。
- [core 家族](../core/README.md) —— 写下一个转录被读回的那些回合的 agent 表面。
- [Monorepo 指南](../../CLAUDE.md) —— 磁盘布局，包括哪些在 `~/.lucky/` 下、哪些在 dsh home 下。

-----

<a id="dev-note"></a>
## 开发者备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

本家族只有一个包，因为能力拥有自己的契约：路由所服务、桌面所渲染的形状不能被声明两次。从构造上看它正处在迁移中途 —— 读取器与配置折叠已是 dsh 原生，而逐条消息的三个变更函数与压缩后追踪器的一部分，是已移除的 checkpoint 存储的遗留物，留着只是为了让它们的调用方还能编译。这些是否要变成一条经 dsh 压缩事务的真正表面替换通路，是待解的问题。

</details>
