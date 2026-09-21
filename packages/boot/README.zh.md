---
description: "boot 家族地图：lucky 进程启动的两种方式——它自己的服务启动，以及它所替代的 dsh profile 启动器。"
kind: "package-group"
---

# boot/ —— 进程启动家族

[English](README.md) | 中文

## 概要

boot 家族决定进程变成什么。lucky 自身服务用 `bootstrap/`：唯一的初始化入口、热加载阶段，以及其他所有后端包都读取的进程级启动状态、读取缓存与持久化 agent 定义表。另一条路径用 `cli/`——`lucky` 命令头，它替代 `dsh` 二进制启动一个 dsh profile，完全不运行 lucky 服务。两者从不同时运行：入口点按其参数分发，被选中的那条路径接管整个进程。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`bootstrap/`](bootstrap/README.md) | 服务启动：`initCoreServices()`、分阶段热加载驱动、mtime 读取缓存与持久化 agent 定义表 | —（进程级状态） |
| [`cli/`](cli/README.md) | `lucky` 启动器：profile 启动、插件管理与配置转储，镜像 dsh bin 的语法 | —（被启动的 profile 接管进程） |

-----

<a id="related-documentation"></a>
## 相关文档

先读入口点分发到的那个包，再读它所驱动的家族。

- [@lucky/bootstrap](bootstrap/README.md)——serve 路径及它发布的状态。
- [@lucky/boot-cli](cli/README.md)——启动器路径。
- [@lucky/dsh-core](../dsh/core/README.md)——`dsh` 阶段所启动的 host。
- [@lucky/api-server](../api/server/README.md)——serve 路径最终抵达的监听器。

-----

<a id="dev-note"></a>
## 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

两条路径之间的分发住在 app 入口点而非这里：它剥掉权限 flag 对，把剩余内容视作服务 token（`serve` 或 `web`）或一次启动器调用。若再出现一种启动模式，它应加进那个分发器，并在此家族中获得自己的叶子包。

</details>
