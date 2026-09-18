---
description: "core 域地图：其他每棵 lucky 树都按包名引入的面向 agent 表面与共用工具契约，供浏览本域的使用者与维护者参考。"
kind: "package-group"
---

# core/ —— agent 与工具契约家族

[English](README.md) | 中文

## 概要

core 域持有其余 lucky 代码按包名引入、而不到别的树里伸手去拿的两个模块：面向 agent 的表面（`@lucky/agent`）与工具契约（`@lucky/tools`）。两者都是库而非服务 —— 都不向宿主挂载任何东西，除进程状态外也都不拥有自己的存储、循环或注册表。当一个模块需要与 agent 打交道或声明工具时，就用 `core/`；这些模块所对话的服务是 dsh 自己的注册表（`ctx.tools`、`ctx.sessions`）以及投影到其上的 lucky 侧插件。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发者备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 职责 | ctx key |
|---|---|---|
| [`agent/`](agent/README.md) | 面向 agent 的表面：回合入口、在跑 agent 注册表、模式偏好、聊天 wire 帧与子 agent 派发原语 —— 全部围绕拥有循环的 dsh 原生 agent 驱动 | — |
| [`tools/`](tools/README.md) | 工具契约：`defineTool`（基于 zod schema 的工具体加身份信息）与后端、桌面及 dsh 工具插件共用的 `ToolMeta` 渲染提示旁表 | — |

两个包都不注册服务。dsh 工具插件把 `LuckyTool` 投影成 `ToolDefinition` 并注册进 `ctx.tools`；agent 表面读写进程状态并调用驱动。

-----

<a id="related-documentation"></a>
## 相关文档

先读与任务相符的那个包，再看 monorepo 指南了解它如何被挂载。

- [agent 包](agent/README.md) —— 回合入口、注册表、模式与 wire 契约。
- [tools 包](tools/README.md) —— 三棵消费者树共用的声明。
- [session 家族](../session/README.md) —— 这两个包来回传递的对话数据。
- [Monorepo 指南](../../CLAUDE.md) —— 启动阶段、dsh 宿主，以及前后端关系。

-----

<a id="dev-note"></a>
## 开发者备注

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

域名描述的是归属，不是层次：两个包之所以存在，是因为两棵树共用的契约必须落在一个每个消费者都声明的包里，而绝不能落在一棵树伸手进另一棵树的地方。这里不应该长出 cordis 服务 —— 服务属于 `plugins/` 下的 dsh 插件，注册与投影都在那里。

</details>
