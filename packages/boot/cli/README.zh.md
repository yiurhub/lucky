---
description: "`lucky` 命令头：把 dsh bin 的启动器语法（profile 启动、插件管理、配置转储）挂到 lucky 名下，供替换或脚本化 `dsh` 二进制者阅读。"
kind: "package-reference"
---

# @lucky/boot-cli

[English](README.md) | 中文

## 概要

当 `lucky` 需要替代 `dsh` 二进制时使用本包：启动 web profile、管理某个 profile 的插件，或打印组合后的 profile 树。`runHead(argv)` 先解析启动器自己的 flag，再把其后的全部内容原样交给被启动的树，由该 profile 的 app 插件解析各自的 flag 家族并打印各自的帮助。本包不启动任何 lucky 服务——没有配置、没有 HTTP API、没有 agent——因为在这条路径上，profile 组合出的树拥有整个进程。启动器模块本身不可导入（dsh 的 bin 把它们打进了哈希命名的 lib chunk），因此本包用同样的方式 glob 出这些 chunk，在一个入口之后载入所需名字所在的那一个。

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

`runHead(argv)` 就是全部接口。`apps/server/src/index.ts` 的进程分发器剥掉权限 flag 对之后，若剩余内容既非空也不是它自己的服务 token（`serve`、`web`），就交给这里。

### 何时选择

当调用属于 dsh 启动器范畴——`web`、`plugin`、`--profile`、`--patch`、`--dump-config`——或某个脚本需要同一套语法时使用。不要在 serve 路径上使用它：profile 启动与 lucky 服务启动是两个不同的进程，本包中的任何东西都不会初始化配置或启动 host。

### boot-cli 提供什么

- **`runHead(argv)`**——解析出一次调用并分发。帮助、版本与解析错误在解析器内部退出；profile 启动则接管进程生命周期。
- **`parseLuckyArgs(argv)`**——单独暴露的语法解析，返回 `LuckyInvocation`（`{ mode: 'profile' | 'plugin' | 'dump-config', … }`），供只想查看而不执行的调用方使用。
- **启动器语法**，与 dsh bin 的定义一致：
  - `lucky --profile <name> [--patch <path>…] [args…]`——启动一个 profile，并依次应用每个 `--patch` 覆盖层（在 profile 自身层之后）。
  - `lucky web […]`——`--profile web` 的硬编码别名，自带一对 `--patch` / `--dump-config`。进程入口会遮蔽这个 token（在那里它指 lucky 自己的 web 头），因此该别名只能经 `parseLuckyArgs` 抵达。
  - `lucky --dump-config` / `--dump-default-config`——打印组合后的树（是否包含用户层与 `--patch` 覆盖层两种），不启动即退出。两者互斥，且都不接受 app 参数。
  - `lucky plugin --profile <name> <pnpm args…>`——在 profile 目录内转发给 pnpm。

启动器 flag 位于最前，并在解析器遇到的第一个未知 token 处结束，因此 `lucky --profile tui --resume abc` 会带着 `--resume abc` 启动 `tui` profile，而 `lucky --profile web -h` 打印 web app 的帮助。`--patch` 可重复，且刻意不做 variadic——variadic 会把内层参数一并吞掉。

### 可观察的成功与失败

profile 启动在 `runProfile` 返回时完成，此前已把 lucky 自身的包闭包 heal 进共享的 profile fallback，使解析 `@lucky/*` 的覆盖层行能够找到它们。缺少启动器 chunk 会抛 `dsh <exportName> module not found in @deepseek-ai/dsh/lib`，而不是静默地什么都不启动。两个转储不接受 app 参数，并会指名拒绝；`--dump-default-config` 搭配 `--patch` 被拒绝；`--profile` 缺名是错误；而光秃秃的 `lucky -h` 打印启动器自己的帮助，因为在其余场合 `-h` 归被启动的 app 所有。

## 理解实现

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计理念

两个模块，切分沿着接缝：`args.ts` 拥有启动器决定的事，`head.ts` 拥有它如何执行。解析器是 dsh 启动器解析器的源码级移植而非导入，因为 dsh 把它打进了 bin chunk；保持 flag 语义完全一致正是重点——用户既有的 `dsh` 调用字符串换到 `lucky` 下应当一模一样。

chunk 加载器是同一问题的另一半。dsh 把 `runProfile`、`runPlugin`、`runDumpConfig` 放在哈希命名的 lib 文件里，既无 exports-map 子路径也无稳定名称，因此加载器列出 `@deepseek-ai/dsh/lib`，按文件名模式过滤，然后逐个读取候选文件，直到找到正文里含有它所需导出名的那个。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/args.ts`](src/args.ts) | commander 语法：profile 启动、`web` 别名、两种配置转储、`plugin`，以及内层参数边界 |
| [`src/head.ts`](src/head.ts) | 分发：chunk 发现（`loadChunk`）、闭包 heal，以及三次启动器调用 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [boot/ 域 README](../README.md)——该家族，以及本路径与 lucky 自身服务启动的区别。
- [@lucky/bootstrap](../bootstrap/README.md)——本路径刻意跳过的 serve 侧初始化。
- [@lucky/dsh-core](../../dsh/core/README.md)——嵌入式 host，它为自己启动的 profile 加载同一个 `runProfile` chunk。
- [lucky-bundle 补丁清单](../../../plugins/lucky-bundle/cordis.patch.yml)——lucky 以 `--patch` 覆盖层形式贡献的组合行。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词接口。模型看到什么，由被启动 profile 的 app 插件自己负责。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **语法是一份拷贝**——dsh 的启动器解析器没有可导入模块，因此这是移植代码，上游语法变化时必须重读；契约是 flag 语义，而非这段代码。
- **chunk 发现靠文本匹配**——`loadChunk` 通过读取 `@deepseek-ai/dsh/lib` 中文件里的 `export { name }` 行并匹配文件名模式来定位启动器模块；dsh 若改了 chunk 命名或导出写法，启动即失败并报 `… module not found`。
- **只有三个启动器动词**——`runProfile`、`runPlugin`、`runDumpConfig`。dsh bin 做的其他事情在这里都没有对应实现。
- **没有 `--port`**——由 profile 自身的默认值决定；需要指定端口的调用方把它作为内层参数传给 app 插件解析。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

“拷贝而非导入”是 dsh 升级时最值得重新审视的决定：如果上游哪天发布启动器解析器，用它替掉 `args.ts` 就能一并消除漂移风险。在那之前，出问题时的有效检查是把这里的 flag 列表与已安装的 dsh bin chunk 对一遍。

</details>
