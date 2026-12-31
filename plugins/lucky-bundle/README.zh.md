---
description: "Lucky 的 dsh 组合 bundle —— 官方 --patch 覆盖层，挂载 lucky 的宿主服务、内置提供方插件、提示词段、各类接缝、工具、命令与会话桥，外加 ACP 子代理提供方。"
kind: "package-reference"
---

# @lucky/dsh-bundle

[English](README.md) | 中文

## 概述

`@lucky/dsh-bundle` 不含任何代码。它是持有 `cordis.patch.yml` 的那个包，那份文件装着 lucky 全部的 dsh 组合面：一行针对 web 运行时的替换行，以及一份 lucky 在 dsh 自有行之上追加的插入列表。挂上一行才让一个插件活起来 —— 循环、权限预设与会话/文件系统栈保持 dsh 原生、这里不碰，而 lucky 的每一行都是它们旁边的追加。读这份文件的有两处：dsh 自己的 bundle 发现 —— 当某个 profile 的 `dsh.profile.bundles` 列出本包、且清单里的 `dsh.bundle` 键指名这份补丁时；以及 lucky 的内嵌宿主 —— 它以官方 `--patch` 覆盖层的形式带着这份文件启动 `web` profile，因为 lucky 不在磁盘上贡献任何 profile 层。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

没有东西可 import，也没有东西可配置：本包的全部界面就是它清单指向的那份补丁文件。

```json
"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
```

### 何时选用

只要某个 profile 应该跑起 lucky 的 dsh 面 —— 后端路由与控制台期望找到的那些工具与提示词段 —— 就把本包加进那个 profile。不列出它的 profile 启动的是纯 dsh：没有 lucky 行、没有 lucky 提示词段、没有网关、没有桥。bundle 就是唯一的开关；没有按行的启用标志，lucky 挂载的一行总会挂上。

### 各行

| 行 id | 包 | 打开的面 |
|---|---|---|
| `lucky-host` | `@lucky/plugin-host` | 为 lucky-agent 插件行在 `ctx` 上直接提供 lucky 宿主服务（`ctx.tray`、`ctx.personas`、`ctx.adapters`、`ctx.luckyConfig`）与 lucky 总线事件桥，并转发 plugin-manager 事件 |
| `lucky-cc-switch` | `@lucky/cc-switch` | 内置提供方来源：来自本机 cc-switch 应用的预置、模型目录、图标与原生用量查询 |
| `lucky-tts` | `@lucky/tts` | `tts` Cordis 服务（`ctx.tts`） |
| `lucky-tts-default` | `@lucky/tts-default` | Edge 与通用 HTTP TTS 通道，以及内置 `edge` 音色表 |
| `lucky-stt` | `@lucky/stt` | `stt` Cordis 服务（`ctx.stt`） |
| `lucky-stt-default` | `@lucky/stt-default` | 离线 sherpa-onnx 识别器及其模型目录 |
| `lucky-tools` | `@lucky/dsh-tools` | lucky 的内置工具，注册进 `ctx.tools` |
| `lucky-permissions` | `@lucky/dsh-permissions` | dsh 审批 waterfall 上的权限规则闸门与 `ctx.permissions` 预设接缝 |
| `lucky-knowledge` | `@lucky/dsh-knowledge` | 知识库（事实与文档列表）作为一个系统提示词段 |
| `lucky-persona` | `@lucky/dsh-persona` | 会话的角色卡作为提示词段，每回合重新组装 |
| `lucky-mcp` | `@lucky/dsh-mcp` | 把 dsh 自己的 `mcp-manager` 机队发布为引擎中立的 `ctx.mcp` 接缝 |
| `lucky-sessions` | `@lucky/dsh-sessions` | 把 dsh 会话日志门面发布为 `ctx.sessionConsole` |
| `lucky-theme` | `@lucky/dsh-theme` | 把 dsh 的 `ui-theme` 设置发布为 `ctx.themeSync` |
| `lucky-locale` | `@lucky/dsh-locale` | 把 dsh 的 `locale` 设置发布为 `ctx.localeSync` |
| `lucky-remote-url` | `@lucky/dsh-remote-url` | 把 dsh 带 token 的入口 URL 与浏览器会话认证发布为 `ctx.remoteUrl` |
| `lucky-providers` | `@lucky/dsh-providers` | 把 dsh 的模型档案、凭据存储与 llm 路由发布为 `ctx.providers` |
| `lucky-memory` | `@lucky/dsh-memory` | 笔记层（`MEMORY.md` / `USER.md`）作为提示词段加 `memory` 工具 |
| `lucky-skill` | `@lucky/dsh-skill` | 技能目录，挂在 dsh 自己的文件系统技能提供方上，外加 `ctx.skillStore` |
| `lucky-gateway` | `@lucky/dsh-gateway` | 消息网关引擎、`gateway` ctx 服务与审批/提问停泊中继 |
| `lucky-commands` | `@lucky/dsh-commands` | dsh `ctx.commands` 注册表上的 lucky 斜杠命令（今天是 `/voice`） |
| `lucky-bridge` | `@lucky/dsh-bridge` | 通往 dsh Web 客户端的会话导航桥 |
| `subagent-claude` / `subagent-codex` | `@deepseek-ai/dsh-subagent-acp` | 外部 CLI agent 作为子代理后端（`claude --acp`、`codex acp`、`permission: allow`） |

### web-runtime 那一行

唯一不是插入的行，它寻址的是 dsh-web-app 已经声明过的一行：

```yaml
- id: web-runtime
  config:
    publicUrl: !!js ctx.webStartup.publicUrl
    openBrowser: false
    printUrl: true
    surfaceContext: true
```

按行寻址的补丁**替换整个 config 对象** —— 不做键合并 —— 因此 dsh-web-app 自己的 `web-runtime` 键在这里被逐字重述；漏掉一个键就是丢掉一个键。`publicUrl` 流过 dsh 自己那一行用的同一个 `!!js` 绑定，于是公共 URL 仍来自 `ctx.webStartup.publicUrl`。信任主机列表已不再是 `web-runtime` 的键 —— dsh 的 connection 行直接读 `ctx.webStartup` —— 因此这份补丁不再重述它。`openBrowser: false` 是嵌入方的立场：lucky 在进程内跑宿主，Electron 前端才是界面，因此不向默认浏览器交接。`printUrl: true` 保留 dsh 上游的 URL 行，好让浏览器会话仍能完成官方令牌交换 —— 浏览器鉴权没有可禁用的接缝，而令牌正是把回环地址与 DNS 重绑定页面隔开的东西。`surfaceContext` 保持上游取值。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释这份文件怎么抵达一次启动；各行本身已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **是 bundle，不是 profile 层。** lucky 经 dsh 官方的覆盖层机制挂载自己的行，而不是写进用户的 profile，因此用户自己的 `cordis.patch.yml` 层永不被 lucky 代码触碰，卸载就是从列表里去掉一个 bundle。
- **一份文件就是全部地图。** 因为各行都活在这一份清单里，lucky 给 dsh 加了什么可以在一处读完，而不必在启动时从代码路径里拼出来。
- **替换是危险源，重述是纪律。** 按行寻址的补丁会替换；这正是文件重述一行完整 config 的原因，也是它自己的文件头把这件事写在明面上的原因。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | 组合行：`web-runtime` 替换行，以及 lucky 各行加两个 ACP 提供方的 `insert:` 列表 |
| [`package.json`](package.json) | 清单：`dsh.bundle.patch` 指向该文件，`files` 发布它，且没有 `src/` 或 `exports` 入口，因此本包不构建任何东西 |

### 这份文件如何被找到

**由 dsh 的 bundle 发现。** `dsh.profile.bundles` 列出本 bundle 的 profile 会在自己的层栈里带上这份补丁：dsh 的 app-boot 从包清单读取 `dsh.bundle.patch` 并把它并入层。把本包安装进某个 profile 就是它进入那份列表的方式 —— 启动器的 plugin 命令会依据 profile 的依赖收敛该列表，而每个清单里声明了 `dsh.bundle` 的依赖都会加入层栈。被当作层指名、却没有该声明的包会大声失败。

**由内嵌宿主。** `packages/dsh/core/src/host.ts` 以 `patchFiles: [luckyBundlePatch()]` 启动 `web` profile，并从 app 包清单向上最多走四层目录去找 `plugins/lucky-bundle/cordis.patch.yml` —— 开发时是工作区根，打包后的后端里就是 app 自己的目录。lucky 只经调度器的代码被触达，因此无法把层写进磁盘上的 profile；覆盖层就是等价物。

**由打包构建。** 打包脚本把该文件复制到 `backend/plugins/lucky-bundle/cordis.patch.yml`，其校验会从覆盖层里读出每一个 `name:` 行，并在暂存后端解析不到那个包时让构建失败 —— 否则一行其插件被 deploy 丢掉的配置就是一次死掉的 dsh 启动。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

bundle 级契约不够用时，读这些：

- [`cordis.patch.yml`](cordis.patch.yml) —— 各行本身，每一行都带自己的注释。
- [`packages/dsh/core/src/host.ts`](../../packages/dsh/core/src/host.ts) —— 以这份文件为覆盖层启动 `web` profile 的内嵌宿主。
- [`packages/boot/cli/src/head.ts`](../../packages/boot/cli/src/head.ts) —— `lucky` 命令头：它把启动器收集到的 `--patch` 路径交给 `runProfile`。
- [`plugins/lucky-gateway`](../lucky-gateway/README.md) —— 一个代表性行的包。
- [`CLAUDE.md`](../../CLAUDE.md) —— 单仓地图，以及行列表所依据校验的打包流水线。

-----

<a id="model-experience"></a>
## 模型体验

本包不贡献任何东西 —— 一份补丁文件组合的是插件，它自己不产生提示词文本、不提供工具、也不消耗 token。挂载的某一行往提示词或 `ctx.tools` 里加了什么，属于那一行的插件，不属于这里。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制描述 bundle 今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **各行是全有或全无** —— 没有按行的开关，也没有条件行：挂载了本 bundle 的 profile 就得到每一行，而一个插件在没有配置时做什么是那个插件自己的事（网关没有配置文件就不连接任何东西，MCP 插件在服务器集合为空时不挂载任何东西）。
- **补丁在启动时生效，不热更新** —— 改过的行要在宿主下一次启动时才生效；宿主的重启入口才是重读它的东西。
- **没有任何东西静态检查这份文件** —— 本包没有代码也没有构建，因此写错的包名或 id 会在启动时（dsh 拒绝解析不了的层）或打包校验里暴露，而不是在 `typecheck` 或 `lint` 里。
- **`web-runtime` 的重述会过时** —— 若 dsh-web-app 自己的 `web-runtime` config 新增了键，这份文件必须一并更新，因为替换不带合并。
- **两个 ACP 行需要它们各自的 CLI 在 PATH 上** —— `subagent-claude` 与 `subagent-codex` 指名 `claude --acp` 与 `codex acp`；没有它们的机器上，这两个提供方行配置好却不可用。
- **bundle 无法移除 dsh 的一行** —— 它插入行并替换 web 运行时的 config；dsh 自己 bundle 挂载的东西仍然挂着。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是面向维护者的工作上下文，明确不具备权威性 —— 已发布的行为与限制以上文各节及代码为准。新增一行时，有三处必须一致：这里的包名、插件包自己导出的 `name`（dsh 按插件声明的名字加载它），以及 app 包的依赖列表 —— 后者才是把插件放进打包所校验的部署闭包的东西。行 id 同时是地址 —— 另一份覆盖层可以按 id 寻址一行，因此这里的 id 是与叠加在 lucky 之上的任何补丁之间的契约，而不是本地标签。文件头自身承载着 `web-runtime` 各取值的理由，dsh 那一行变化时必须连同它一起更新。

</details>
