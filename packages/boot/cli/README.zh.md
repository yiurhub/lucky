---
description: "`lucky` 启动器：lucky 自己的启动参数（服务 token、权限 flag）以及把 dsh CLI 语法交给所配置 agent 运行时适配器的命令头。"
kind: "package-reference"
---

# @lucky/boot-cli

[English](README.md) | 中文

## 概要

用本包解析一次 `lucky` 调用并分发它的 dsh 侧。`parseLaunchArgs(argv)` 只拥有属于 lucky 自己的部分：`serve` / `web` 服务 token，以及映射到 dsh `DSH_PERMISSION_MODE` 开关的 Claude Code 风格权限 flag。`runHead(argv)` 把其余调用交给所配置的 agent 运行时适配器；dsh 适配器调用 dsh 自己的 CLI 启动器（`runCli`，即 `dsh` bin 背后的模块），并通过 dsh 的 `runProfile` 选项传入 lucky 以应用自有包为安装锚点解析出的 profile，因此启动器语法、校验与 profile 启动都归 dsh。命令头路径不启动任何 lucky 服务——组合出的 profile 树拥有整个进程。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

进程入口（`apps/cli/src/bin.ts`）先处理 `desktop` 开发 token，再调用 `parseLaunchArgs(process.argv.slice(2))`：打印警告、把映射后的权限预设写入 `DSH_PERMISSION_MODE`，再由解析出的界面决定走 lucky 的 `serve()` 还是 `runHead(launch.argv)`。

### 何时选择

需要 lucky 自己的启动判定而不启动任何东西时用 `parseLaunchArgs`。调用属于 dsh 启动器范畴——`plugin`、`--profile`、`<profile>`、`--patch`、`--dump-config`、`--dump-config-schema`、`--from-default-profile`——或脚本需要同一套语法时用 `runHead`。不要在 serve 路径上使用它：profile 启动与 lucky 服务启动是两个不同的进程，本包中的任何东西都不会初始化配置或启动 host。

### boot-cli 提供什么

- **`parseLaunchArgs(argv)`**——返回 `LaunchArgs`：`surface`（`'serve' | 'web' | 'head'`）、`noOpen`、`argv`（已剥掉权限 flag 对）、`permissionMode`（`null` 或 dsh 预设名）以及可选的 `warning`。
- **权限 flag**——`--dangerously-skip-permissions`（优先于另一个 flag）与 `--permission-mode <value>` 映射到 dsh 预设：`default` → `workspace-write`，`bypassPermissions` / `bypass-permissions` → `danger-full-access`，`acceptEdits` / `plan` → `workspace-write` 并给出警告（dsh 没有对应预设），其它值 → 不设模式并警告。
- **服务 token**——无参数或 `serve` 选 provider server；`web` 选 web 头（`--no-open` 生效）；其余任何首 token 选命令头。
- **`runHead(argv)`**——解析所配置的 agent 运行时适配器（`@lucky/agent-runtime` 的 `runAgentCliHead`），把剩余参数原样交给它。
- **dsh 启动器语法**（归 dsh 自己的 CLI 所有）：
  - `lucky --profile <name> [--patch <path>…] [args…]`——启动 profile，并在 profile 自身层之后依次应用每个 `--patch` 覆盖层；裸首 token（`lucky headless "run the tests"`）是 dsh 对 `--profile <name>` 的简写。
  - `lucky --from-default-profile <template>`——启动前用内置模板重置该 profile（dsh 的 `initializeProfileFromDefault`）。
  - `lucky --dump-config` / `--dump-default-config` / `--dump-config-schema`——打印组合后的树（是否包含用户层与 `--patch` 覆盖层两种）或声明的 schema，不启动即退出。
  - `lucky plugin --profile <name> <pnpm args…>`——dsh 的插件管理器在 profile 目录内转发给 pnpm。
  - `lucky -V` / `--version` 打印 lucky 自己的包版本；`lucky -h` / `--help` 是 dsh 的启动器帮助，而 `lucky --profile web -h` 会到达被启动 web app 的帮助，因为启动器 flag 之后的一切都归 app。

启动器 flag 位于最前，并在 dsh 解析器遇到的第一个未知 token 处结束，因此 `lucky --profile web --resume abc` 会带着 `--resume abc` 启动 `web` profile。`--patch` 可重复，且刻意不做 variadic——variadic 会把内层参数一并吞掉。

### 可观察的成功与失败

profile 启动以 lucky 自己的包作为安装锚点，因此 `@lucky/dsh-bundle` 插入的行能从 lucky 的闭包解析；只要挂载的树持有句柄，进程就会保持存活。一次性命令（`plugin`、转储、帮助、解析错误）带着 dsh 的退出码返回，并得到有界的排空窗口，使滞留的日志句柄不能把 CLI 挂住。dsh 归类为 `StartupError` 的启动失败由 dsh 自己的启动诊断上报并以 1 退出；其它失败传播到入口，记录 `[lucky] head failed: …` 并以 1 退出。

## 理解实现

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计理念

三层薄封装，各管一条接缝。`args.ts` 只决定 lucky 自己的启动 flag 与服务 token。`head.ts` 解析所配置的引擎适配器（`@lucky/agent-runtime` 里引擎无关的 CLI head 契约）。dsh 适配器（`@lucky/dsh-core/cli-head.js`）调用 dsh 导出的 `runCli`（`@deepseek-ai/dsh/lib/bin.js`）；调用前它只扫描启动器 flag 区域以取得 profile 名与 `--from-default-profile` 模板，并通过 `runCli` 的选项传入一个惰性 `resolvedProfile`，dsh 会把它转发给 `runProfile`。该惰性 getter 只在真正执行 profile 启动时调用 `loadProfile('lucky', name, appPackageJson())`，因此一次性命令从不碰 profile 存储。

### 源码地图

| 文件 | 角色 |
|---|---|
| [`src/args.ts`](src/args.ts) | lucky 的启动参数：权限 flag 映射、服务 token 选择、命令头参数剥离 |
| [`src/head.ts`](src/head.ts) | 解析所配置 agent 运行时的 CLI head 并转发参数 |
| [`tests/args.spec.ts`](tests/args.spec.ts) | 启动参数语法的 vitest 自检 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [boot/ 领域 README](../README.md)——这个家族，以及这条路径与 lucky 自身服务启动的区别。
- [@lucky/bootstrap](../bootstrap/README.md)——这条路径刻意跳过的 serve 初始化。
- [@lucky/dsh-core](../../dsh/core/README.md)——dsh 适配器：`runCli` 调用与应用自有 profile 解析。
- [lucky-bundle 补丁清单](../../../plugins/lucky-bundle/cordis.patch.yml)——lucky 作为 dsh bundle 贡献的组合行。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词面。被启动 profile 自己的 app 插件拥有模型看到的一切。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **profile 锚点扫描**——`@lucky/dsh-core` 的 `launcherProfile` 只模拟启动器 flag 边界来定位 profile 名与重置模板；dsh 的 `runCli` 仍校验并解析每个 flag，偏差只会影响 profile 从哪个锚点加载。
- **resolvedProfile 透传**——lucky 锚点经由 `runCli` 的选项展开（dsh 转发除 `manageDesktopProfile` 外的一切）抵达 `runProfile`；未来 dsh 若停止转发额外选项，就会用 dsh 自己的锚点启动。
- **dsh 拥有命令头**——帮助文本与解析诊断都是 dsh 的；`lucky --profile desktop` 按 dsh 自己的 CLI 规则被拒绝，因为 desktop profile 由 Electron 应用管理。
- **没有 `--port`**——profile 自己的默认端口生效；需要特定端口的调用方把它作为内层参数交给 app 插件解析。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

`runCli` 从 `@deepseek-ai/dsh/lib/bin.js` 导入（dsh 的 exports 映射暴露 `./lib/*`）；其类型来自 `cli-head.ts` 旁的 ambient `dsh-bin.d.mts`，由宿主 tsconfig 显式包含。dsh 哪天发布带类型的启动器子路径时，切过去并删掉该声明。dsh 升级时的有效检查项是：`runCli` 仍把额外选项键展开进 `runProfile`，以及启动器 flag 边界仍与 `launcherProfile` 一致。

</details>
