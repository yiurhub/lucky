---
description: "lucky 在 dsh 上的精选笔记层 —— USER.md 与按会话的 MEMORY.md 作为运行时上下文注入，外加模型可调用的 memory 工具来编辑它们。"
kind: "package-reference"
---

# @lucky/dsh-memory

[English](README.md) | 中文

## Summary

`@lucky/dsh-memory` 是 lucky 精选笔记面向模型的那一半。它注册 `lucky:memory` 动态上下文，其文本是一个 `<notes>` 块，装着跨会话的用户画像与该会话自身的笔记 —— 每个都在标题里写明自己的字符预算 —— 并把 `memory` 工具注册到 `ctx.tools`，具备 add / replace / remove 语义以及一个原子批处理。文件**就是**存储：`~/.lucky/memory/USER.md` 存放共享画像，`~/.lucky/memory/<sid>/MEMORY.md` 存放一个会话的笔记，两者都属于 `@lucky/memory` 的笔记存储、都可手改，也正是控制台记忆面板所读的同一批文件 —— 没有任何东西被镜像到第二处而可能漂移。会话身份来自 dsh 自身的接缝：上下文取装配的 agent，工具取发起调用的 agent。

## Table of Contents

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者注记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

它自身不注册任何东西 —— 它作为 dsh 宿主上的一行组合行挂载，由 bundle patch 声明：

```yaml
- id: lucky-memory
  name: '@lucky/dsh-memory'
```

插件声明 `inject: ['systemPrompt', 'tools', 'toolCatalog']`，且不接受任何选项（`Config` 是空对象）：布局、解析器与预算都在 lucky 的笔记存储里，因此插件与后端 API 以同样的方式读写同一批文件。当一个 agent 需要跨回合、跨会话记住事情时用它 —— 笔记会在其作用域的每个回合被重新注入，而由模型决定什么值得留下。它是精选层，不是知识库：共享画像是整个部署共用的一份文件，而按会话的笔记只属于它们各自的会话。

插件还会把它的两行工具注册到 tools 插件的 `toolCatalog` 服务，不可开关：控制台会列出 `memory` 与 `memory_search`，但 lucky 的工具存储在这里门控不了任何东西 —— 这两个工具在每次宿主启动时都无条件注册。

| `memory` 工具参数 | 含义 |
|---|---|
| `target` | `memory`（本对话自己的笔记，2200 个内容字符）或 `user`（每个会话共享的画像，1375）；默认 `memory` |
| `action` | 单次操作：`add` / `replace` / `remove` |
| `content` | 条目内容，`add` / `replace` 必需 |
| `old_text` | 一段短的唯一子串，用于标识 `replace` / `remove` 所指向的整条目 |
| `operations` | 一批 `{action, content?, old_text?}`，在一次调用里原子地应用；字符上限只在最终结果上检查，因此一次调用既能腾空间也能新增 |

工具以 JSON 作答：`ok`、`target`、`charCount`、`charLimit`、`entryCount`、被拒时的 `currentEntries`，以及一条 `note`。`reason` 是 `empty`、`not_found`、`ambiguous`、`limit`、`blocked` 或 `no-session` 之一 —— 会越过预算的 `add` 被拒并附上条目现状，好让模型把改动改写成一批重发。

### 可观测的成功与失败

一次写入先落盘、再进提示词镜像，因此进程写不动的文件会抛出异常，工具如实报告失败，而不是假装笔记已保存。触发注入模式扫描的内容在写入时被拒；万一某个条目仍进入了文件，它在提示词里也会以 `[BLOCKED: …]` 呈现，而不是原文。没有发起会话的调用不写入任何东西并回答 `no-session`，因为按会话的笔记没有可落的作用域。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释笔记如何抵达同步的提示词提供者；可观测行为已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **文件即存储。** 没有任何缓存被当作事实来源：存储拥有布局（`USER.md`、`<sid>/MEMORY.md`）、解析器（一行一条，标题与重复项会坍缩掉）与预算，而插件永远只经由它。
- **同步提供者架在异步存储之上。** dsh 同步求值上下文的文本提供者，因此提示词由这些文件的内存镜像渲染 —— apply 时播种、笔记树变化时刷新（在 `~/.lucky/memory` 上递归 `fs.watch` 并防抖，这正是手改能抵达下一个回合的原因）、每次工具写入时重写。
- **会话身份来自 dsh，而非插件自己的记账。** 上下文读装配的 agent；工具读发起调用的 agent，dsh 的循环在每次调用上属主该信息，因此一个全局注册的工具仍然知道它为哪个会话写入。
- **单写者假设。** 工具是插件所拥有的唯一写者，因此两次同步之间镜像是权威的；笔记监视器是外部写入变成提示词文本的唯一通路。
- **失败保持柔软。** 抛异常的笔记读取只记一条 warn 并让镜像保持原样 —— 提示词失去的是新鲜度，绝不是正确性。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 整个插件：提示词块、镜像及其笔记监视、三个单项操作、批处理应用器、`memory` 工具定义，以及它发布的 catalog 行 |

### 各个操作

每个操作渲染同一种形状：裁剪输入、拒绝空内容、扫描新内容里的注入模式、用 `old_text` 匹配条目。命中一个以上**互不相同**条目的匹配会得到 `ambiguous` 而不是猜测，没有命中则是 `not_found` —— 两者都连同当前条目作答，好让模型自行纠正。`add` 把已存在的条目当作成功并附 `duplicate — no change`；批处理则静默跳过这类新增，因为批处理通常是在做整合。

预算检查处处相同：先量一遍候选条目列表，通过就经存储重写整个作用域。越过预算时插件记一次失败，并从 90 秒窗口内的第四次起改答 `terminal`，附一条告诉模型本回合别再重试 memory、把该事实留到之后的回合再存的提示。这个窗口正是防止某个倔强的回合把调用全花在一个满了的存储上的东西。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`@lucky/memory`](../../packages/memory/memory/src/notes.ts) —— 这里每次读写背后的笔记存储：文件布局、解析器、预算，以及丢弃已删除会话自身笔记的清理。
- [`@lucky/util-core`](../../packages/util/core/src/scan.ts) —— `hasInjectionPattern`，写入据此被拒、读取出渲染占位符的那次扫描。
- [`plugins/lucky-knowledge`](../lucky-knowledge/src/index.ts) —— 姊妹上下文，从提示词的同一段位置注入。
- [记忆图谱 API](../../packages/api/server/src/rpc/org.ts) —— 控制台面板所渲染的 `memory.graph` RPC 方法，同样基于这批文件。
- [Monorepo 指南](../../CLAUDE.md) —— `~/.lucky/` 的布局，以及哪些存储属于 dsh。

-----

<a id="model-experience"></a>
## 模型体验

### 笔记块

#### 模型看到什么

一个名为 `lucky:memory`、order 为 119 的动态上下文，渲染 `<notes>` 块：先是 `# MEMORY (your personal notes)` 与本次会话的条目，再是 `# USER (user profile)` 与共享条目，每个标题都带上其用量占预算的百分比与原始字符数。两者皆空时不贡献任何东西；没有会话的装配只渲染画像。

#### Token 影响

两个作用域的全部条目，在其作用域的每个回合都如此，外加两个标题 —— 预算以字符而非 token 计，而它就是该块的全部成本。dsh 把上下文承载为运行时上下文快照而非 system-prompt 段落，因此一次笔记写入移动的是那份快照的文本，system prompt 前缀不受影响。

### memory 工具

#### 模型看到什么

一个工具 `memory`，参数形状如上，描述里写明两个目标、批处理优先的指引、`old_text` 的匹配规则，以及存储满了时该怎么办。

#### Token 影响

注册期间每次请求都带一份工具定义，外加每次调用的 JSON 结果。只追加：定义在注册存续期内固定不变，结果作为普通工具输出加入对话。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定笔记何时需要特别留意。它们是当前包约束，不是任务清单。

- **硬性字符上限** —— 会话自身笔记 2200、共享画像 1375，按内容字符计；越过上限的新增被拒并附上条目现状，而批处理是出路，因为它只在最终结果上检查。
- **失败计数是按进程的，不是按会话的** —— 90 秒内（来自任何会话的）四次超预算结果会让下一次变成 `terminal`，告诉模型本回合别再重试 memory。
- **手改在笔记监视器触发后进入提示词** —— 上下文由镜像渲染，由 `~/.lucky/memory` 上防抖的 `fs.watch` 刷新；工具是唯一能立即更新它的写者。不投递监视事件的文件系统只在下次启动或工具写入时刷新镜像。
- **内容是扫描，不是净化** —— 触发注入模式扫描的写入直接被拒；已在磁盘上的被拦条目以 `[BLOCKED: …]` 占位符呈现，并告知模型移除它而不是照着做。
- **`memory` 从构造上就是按会话的** —— 没有发起会话的调用会被拒（`no-session`）而不是回退到某个共享作用域，而丢弃已删除会话笔记的那次清理刻意不碰共享画像。
- **注册是无条件的** —— 每次宿主启动都会注册该工具，而 dsh 拒绝同一层内的重名，因此在同一层里再定义一次 `memory` 会让本插件的 apply 失败，而不是把它遮蔽。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

要当心那两个看起来像一个的数字。模型读到的标题由渲染后的条目文本长度算出，而工具执行的预算按内容字符度量，因此一个将满的块可能显示出略高于工具所报上限的计数 —— 它们是同一份列表的两种度量，谁都没错。第二件要守住的是单写者假设：镜像只与上一次同步一样新，而任何不经持久化路径写入笔记的新代码路径都会静默地让提示词失同步，直到监视器追上。失败计数刻意做成全局而非按会话 —— 它是"这个回合在烧调用"的守卫，不是对某个会话存储的记账。

</details>
