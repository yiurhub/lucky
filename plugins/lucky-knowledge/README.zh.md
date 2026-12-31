---
description: "把某个角色的知识库注入 dsh 提示词 —— facts 文档加上目录里的文档名清单，按会话、由其人格绑定解析。"
kind: "package-reference"
---

# @lucky/dsh-knowledge

[English](README.md) | 中文

## Summary

`@lucky/dsh-knowledge` 注入一个会话所扮演角色的知识库。它注册 `lucky:knowledge` 动态上下文，其文本是 lucky 自己的知识渲染器为该角色产出的 `<knowledge>` 块：facts 文档的内容，外加一行提示，列出目录里其余每个文档的名字与该模型读取它所用的路径。`<charId>` 就是该会话的人格绑定，解析方式与角色卡相同，因此扮演另一个角色的会话渲染那个角色的库。库本身是 `~/.lucky/knowledge/<charId>/` 下的 flat-file 存储，本插件不拥有其中任何东西 —— 它在知识树或 `~/.lucky/config.json` 发生变化时经由 lucky 的渲染器重读，因此磁盘上的一次编辑抵达下一个回合，而没有第二份副本需要保持同步。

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
- id: lucky-knowledge
  name: '@lucky/dsh-knowledge'
```

插件声明 `inject: ['systemPrompt']`，且不接受任何选项（`Config` 是空对象）：一个会话携带哪个角色的库不是插件设置，而是该会话的人格绑定。

### 何时选用

用它给一个会话一份持久、可手改的设定与事实上下文，而不必把它做成提示词负担不起的文档库：会话每个回合只为 facts 文档付费，其余文档只是它能按需用 read 工具读取的名字。角色没有 facts 文档的会话不贡献任何东西，而不是贡献一个空块。

### 块里有什么

| 部分 | 来源 |
|---|---|
| facts 文本 | 该角色被编目的 `facts.json`，整体注入 |
| 文档提示 | 其余每个被编目文档的名字，渲染为 `read` 路径 `~/.lucky/knowledge/<charId>/<name>` |

整体是一个 `<knowledge>…</knowledge>` 块，目录里没有别的东西时那行提示会被省略。两部分都来自 `loadKnowledgeContext(charId)`，因此控制台的记忆面板与本提示词渲染的是同一批文件里的同一个库。

### 可观测的成功与失败

角色没有 facts 内容时该上下文不贡献任何东西 —— 不是空块 —— 这同样是一次渲染失败后的状态：失败的读取保留装配已有的块，而不是把一个用户还可能正在编辑的库清空。人格门面始终解析不出来的启动会让默认角色的库留在原位并记一条 warn。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释一个角色的库如何抵达同步的提示词提供者；可观测行为已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **同步提供者架在异步存储之上。** dsh 同步求值上下文的文本提供者，因此块来自一份按会话的渲染文本镜像；镜像没见过的会话先渲染默认角色的库，并启动替换它的那次渲染。
- **预热，而非懒惰缓存。** 每个由配置绑定的会话都在 apply 时被急切渲染，默认角色的库也一样，因此重启后的宿主不会有一段时间显示错误的库。
- **角色身份就是人格绑定。** 插件经 lucky 的人格门面解析它，而不自己维护一张映射，因此一次人格切换同时移动角色卡与知识库。
- **经其拥有者读取存储。** 渲染走 lucky 的知识渲染器，这正是让面板、启动播种与本提示词共用同一种块定义的原因。
- **失败保留上一份好文本。** 门面不可达或库不可读只记一条 warn 且什么都不改，因此一次瞬时的读错误损失的是新鲜度，不是内容。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 整个插件：按会话的块镜像、刷新遍历、惰性模块解析，以及上下文注册 |

### 镜像与它的刷新

`refresh()` 遍历人格绑定映射里的每个会话、渲染各自的库，然后一步换掉镜像 —— 但仅在 effect 仍然存活时，因此一次读取途中发生的拆卸无法写入一棵已死的树。默认角色自己的库来自同一次遍历，经由一个永远不可能是真实会话的探针 id。当装配遇到镜像中没有的 id 时，`fill()` 按需渲染那一个会话。`fs.watch` 递归监视知识树，并监视 `~/.lucky` 下的 `config.json` 写入（放行原子写入的临时文件名），以短暂的防抖合并一阵事件；任一监视器都会重复整次遍历，这正是磁盘上的一次编辑 —— 或一次人格切换 —— 得以落地的原因。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

包级契约不够用时，读这些。

- [`@lucky/memory`](../../packages/memory/memory/src/knowledge.ts) —— 存储的知识侧：目录、`knowledgeGraph`、`<knowledge>` 渲染与文档提示，以及默认角色库的播种。
- [`@lucky/persona`](../../packages/persona/persona/src/index.ts) —— 本插件据以定位知识的会话→人格解析。
- [`plugins/lucky-persona`](../lucky-persona/src/index.ts) —— 渲染同一角色角色卡的姊妹段落。
- [记忆图谱 API](../../packages/api/server/src/rpc/org.ts) —— 控制台面板所渲染的 `memory.graph` RPC 方法，同样基于这批文件。
- [Bundle patch](../lucky-bundle/cordis.patch.yml) —— 组合行，包括本插件那一行。
- [Monorepo 指南](../../CLAUDE.md) —— `~/.lucky/` 的布局，以及哪些存储属于 dsh。

-----

<a id="model-experience"></a>
## 模型体验

### 知识块

#### 模型看到什么

一个名为 `lucky:knowledge`、order 为 118 的动态上下文，渲染 `<knowledge>` 与该角色的 facts 文本；当目录里除 facts 之外还有文档时，随后是 `Available knowledge docs (use read tool: ~/.lucky/knowledge/<charId>/<name>): …`。没有 facts 内容的角色完全没有这个块，而没有会话的部署级装配渲染默认角色的库。

#### Token 影响

facts 文档的完整文本，每个回合都如此，外加一行文档名。这里不施加任何上限，因此那份文档有多大，这个上下文就有多大。

#### KV Cache 影响

dsh 把上下文承载为运行时上下文快照而非 system-prompt 段落，因此库的一次编辑移动的是那份快照的文本，system prompt 前缀不受影响。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定知识库何时需要特别留意。它们是当前包约束，不是任务清单。

- **只注入 facts 文档** —— 其余每个被编目文档都只是提示里的一个名字，模型必须先经 read 工具读取才能用上。
- **无大小上限** —— facts 文档里有什么，就会在该会话的每个回合成为提示词文本。
- **镜像按文件监视器刷新并防抖** —— 磁盘上的一次编辑、或一次人格切换会在监视器事件之后很快触发重读，而不是在模型步骤中途；镜像没见过的会话在其自身渲染落地前渲染默认角色的库。不投递监视事件的文件系统下，镜像要到下次启动才会刷新。
- **一个会话一个库** —— 块以该会话的人格绑定为键，因此一个会话无法携带第二个角色的库。
- **失败的渲染是静默的** —— 人格门面不可达或库不可读只记一条 warn 并保留先前文本，这意味着持续失败看起来像一份陈旧的库，而不是一条错误。
- **库是被渲染的，不是被校验的** —— 这里没有任何东西检查 facts 内容，因此 JSON 里有什么，提示词里就收到什么。
- **默认角色由一个探针 id 解析** —— 未绑定的会话，以及每一次部署级装配，得到的是内置默认角色的库而不是空。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本插件刻意自行重新解析会话→人格绑定，而不是去问 persona 插件它渲染了哪张卡，因为两者各自跑自己的缓存，而 dsh 的上下文提供者是同步的，没有可跨读的接缝。这意味着在一次人格切换后，两个镜像可能在下一次监视器事件之前不一致，而这正是为不耦合两个插件所接受的代价。另有两件小事值得守住：`refresh()` 里的换入由存活检查守护，因此读取途中的宿主拆卸无法重新填满映射；而渲染器返回空字符串正是"没有 facts 文档"意味着"完全没有块"的原因 —— 若改成返回一个空外壳，就会开始为什么都没付 token。

</details>
