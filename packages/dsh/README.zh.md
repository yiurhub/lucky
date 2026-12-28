---
description: "dsh 家族地图：lucky 所启动、监督并驱动的嵌入式 deepseek-harness 运行时。"
kind: "package-group"
---

# dsh/ —— 嵌入式 dsh 运行时家族

[English](README.md) | 中文

## 概要

dsh 家族是 lucky 的 agent 运行时所在之处，而它是 dsh 的运行时，不是 lucky 的：本包通过官方启动器在进程内启动用户自己的 dsh web profile，维持这棵树存活，并在该树的原生 agent 层上驱动回合。这条边界上的一切都归 `core/`——启动与监督、回合驱动、会话日志读取，以及文件系统与凭据接缝。lucky 自身的追加以组合行的形式挂在被启动的树上，而不是住在这里，因此插件属于 `plugins/`，不属于本家族。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`core/`](core/README.md) | 启动并监督进程内的 dsh web host，在其 agent 层上驱动回合，把它的会话日志折成 lucky 的读模型，并作为 lucky 的 `ctx.fs` / 凭据接缝 | 在被启动的树上 provide `dshSupervisor`；`agentBridge` 由 `@lucky/dsh-gateway` provide |

-----

<a id="related-documentation"></a>
## 相关文档

- [@lucky/dsh-core](core/README.md)——本包本身：host 生命周期、回合、读取、接缝。
- [lucky-bundle 补丁清单](../../plugins/lucky-bundle/cordis.patch.yml)——lucky 贡献给被启动树的组合行，因此也是 lucky 的 dsh 表面地图。
- [@lucky/bootstrap](../boot/bootstrap/README.md)——启动 host 并注册其启动钩子的 `dsh` 阶段。
- [@lucky/api-server](../api/server/README.md)——消费该 host 的 provider 服务。
- dsh 源码（`~\WebstormProjects\deepseek-harness`）——本家族所消费的每条接缝的实现标准。

-----

<a id="dev-note"></a>
## 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

本家族刻意只有一个包：其中一切都共享同样两个事实（启动出的 context 与 supervisor 计数器，都在 `Symbol.for` 全局上），拆开就意味着要么把这些全局暴露得更广，要么各自重新推导它们。将来若要在此新增叶子，它必须是完全不触碰活树的东西。

</details>
