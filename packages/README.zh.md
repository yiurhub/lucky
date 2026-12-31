---
description: "Lucky 包工作区地图：packages/ 下的 npm 包如何按能力族分组，以及约束它们的布局规则。"
kind: "package-group"
---

# 包

[English](README.md) | 中文

## 概述

Lucky 的后端、其 dsh 插件与桌面客户端由 `packages/` 下的 npm 包组装而成，按能力族分组。每个包都使用 `@lucky/*` 作用域，并作为 `packages/<domain>/<dir>/` 恰好属于一个领域目录；不存在扁平包。本页是顶层地图：先找到所属领域，再打开该领域的 README 查看包列表。源码旁的 `README.md` 与 `README.zh.md` 是该包的权威说明；dsh 树（`deepseek-harness`）是这里包与模块形态的实现标准。

## 目录

- [包分组](#package-groups)
- [布局规则](#layout-rules)
- [包 README 契约](#package-readme-contracts)
- [开发备注](#dev-note)

-----

<a id="package-groups"></a>
## 包分组

每个包恰好属于一个分组；新包加入现有分组，新分组需要更新自己的 README 与本表。

| 分组 | 职责 |
|---|---|
| [`agent/`](agent/README.zh.md) | 引擎中立的 agent 契约与运行时适配器选择 |
| [`api/`](api/README.zh.md) | provider 层方法 RPC 服务器与共享用量线格式 |
| [`boot/`](boot/README.zh.md) | 启动阶段、核心初始化与 CLI 启动面 |
| [`client/`](client/README.zh.md) | 浏览器共享契约、运行时、UI 套件与窗口/页面 client 插件 |
| [`core/`](core/README.zh.md) | 面向 agent 的表面与共享工具契约 |
| [`dsh/`](dsh/README.zh.md) | 内嵌 deepseek-harness 运行时：宿主启动、回合、会话读取与 dsh 接缝 |
| [`gateway/`](gateway/README.zh.md) | 引擎中立的消息网关：平台适配器、分发、投递与停泊机制 |
| [`live2d/`](live2d/README.zh.md) | Live2D 工具契约、角色模型匹配与磁盘模型解析 |
| [`mcp/`](mcp/README.zh.md) | agent 的 MCP 接缝在控制台的一侧 |
| [`memory/`](memory/README.zh.md) | 知识库、记忆笔记与模型可调用的 memory 工具 |
| [`permissions/`](permissions/README.zh.md) | 权限规则、分层策略与审批集成 |
| [`persona/`](persona/README.zh.md) | 人设卡与由其组装的提示词节段 |
| [`plugin/`](plugin/README.zh.md) | lucky-agent 插件契约、管理器、宿主与内置插件包 |
| [`providers/`](providers/README.zh.md) | provider 存储、预置、目录、探测与用量层 |
| [`registry/`](registry/README.zh.md) | provider 数据的 registry 来源/适配器接缝 |
| [`session/`](session/README.zh.md) | 引擎中立的会话形状、token 计数与活动会话辅助 |
| [`settings/`](settings/README.zh.md) | 配置 schema、默认值、热重载与持久化 |
| [`skill/`](skill/README.zh.md) | 技能库/存储、frontmatter 规则与默认种子 |
| [`stt/`](stt/README.zh.md) | `stt` Cordis 服务与默认 sherpa-onnx 提供插件 |
| [`tts/`](tts/README.zh.md) | `tts` Cordis 服务与默认 Edge/HTTP 提供插件 |
| [`usage/`](usage/README.zh.md) | 共享用量数据库之上的用量账本与存储 |
| [`util/`](util/README.zh.md) | 共享原语、事件总线、主目录路径与应用图标资源包 |

-----

<a id="layout-rules"></a>
## 布局规则

- 每个包都在 `packages/<domain>/<dir>/` 下；工作区 glob 是 `packages/*/*`，与 dsh 的包分层一致。
- 包名为 `@lucky/<name>`：可以是目录自己的名字（`packages/tts/tts` → `@lucky/tts`），也可以在叶子名单独不足以区分时带领域前缀（`packages/agent/contract` → `@lucky/agent-contract`、`packages/api/server` → `@lucky/api-server`）。单一接缝的能力按 dsh 的方式重复领域词（`tts/tts`、`stt/stt`、`session/session`）。
- 接缝与其实现同属一个领域：`tts/tts` 放服务、`tts/tts-default` 放内置提供插件；`stt/stt` 与 `stt/stt-default` 同理。
- lucky 贡献给 dsh 树的行位于 `plugins/lucky-*`（`@lucky/dsh-*`）；面向浏览器/agent 的插件运行时位于 `packages/plugin/`。
- 包之间不通过相对路径互相引用：导入走包的 `exports` 映射（`@lucky/<name>` 与子路径），共享契约放在包里，而不是通过别名指向另一棵树的源码。

-----

<a id="package-readme-contracts"></a>
## 包 README 契约

每个包在源码旁携带 `README.md` + `README.zh.md`，带 frontmatter 的 `description` 与 `kind`（包为 `package-reference`，领域地图为 `package-group`），内容包括概述、用法/实现细节，以及适用时的限制说明。它们的 `README.i18n.yaml` 记录经确认的双语 blob 对；修改时两侧一起更新并同步记录。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

新增能力时给它一个领域（或加入现有领域）并在该领域下建包目录；更新领域 README 与本表。保持服务接缝不含具体提供实现：提供插件作为同领域的兄弟包存在，并在 `ctx.effect` 中向 Cordis 服务注册。构建工具通过清单自动发现每个 `packages/*/*` 目录——`scripts/build-plugins.mjs` 与发布工具中不存在手工维护的包列表。

</details>
