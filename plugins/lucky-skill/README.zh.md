---
description: "把 dsh 自己的文件系统 skill provider 挂到 lucky 的两个 skill 根上 —— ~/.lucky/skills 与本树携带的 .agents/skills —— provider 名为 lucky，面向排查发现或刷新问题的维护者。"
kind: "package-reference"
---

# @lucky/dsh-skill

[English](README.md) | 中文

## Summary

`@lucky/dsh-skill` 贡献的是根，不是技能：它把 dsh 自己的 `@deepseek-ai/dsh-skill-filesystem` provider 挂到 lucky 拥有的两个目录上 —— `~/.lucky/skills`（hub 安装落地处）与本树携带的 `.agents/skills` 根 —— 并以 provider 名 `lucky` 注册到 `ctx.skills`。发现、`SKILL.md` frontmatter 解析、调用策略与目录监听全都是 dsh 的，这正是重点：dsh 发现出的目录就是 lucky 的 hub 安装进去的那个，没有第二套扫描器需要保持同步。它还发布 lucky 控制台读写所用的引擎中立技能仓库（`ctx.skillStore`）：lucky 文件系统行与注册表引擎原生行合并成一份目录，且只有 lucky 的行可写。它不携带任何技能内容、没有工具、没有路由，`Config` 为空 —— 根是在代码里解析的。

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

bundle patch 以指向 `@lucky/dsh-skill` 的 `lucky-skill` 行挂载它，该行不接受任何选项。`inject: ['skills']` 就是全部依赖：dsh 会在 `apply` 运行之前解析好 skill 注册表，provider 就挂到那张注册表上。

### 它挂载的 provider

`apply` 解析出 provider 模块，并交给它一份完全显式的配置 —— 直接 `ctx.plugin` 会绕过配置加载器本会施加的 Schemastery 默认值，因此这里每个字段都被填满：

| 字段 | 取值 | 作用 |
|---|---|---|
| `providerName` | `lucky` | provider 在 `ctx.skills` 上注册所用的名字，也是目录条目表明来源的依据 |
| `includeDefaultRoots` | `false` | 不要项目根与用户根：预设自己的 filesystem 行已经覆盖了它们 |
| `customSkillDirs` | lucky 的根 | 下面那两个目录，按 custom 档扫描 |
| `watch` | `true` | 新增、改名、删除与 frontmatter 编辑无需重启即可抵达下一份目录 |
| `watchUsePolling` | `false` | 原生文件系统事件，没有轮询兜底 |
| `watchStabilityThresholdMs` / `watchPollIntervalMs` | `200` / `100` | 写入稳定窗口与轮询间隔 |
| `watchMaxProjects` | `128` | 监听扇出上限 |
| `watchFollowSymlinks` | `true` | 符号链接的 skill 根会被跟随 |

### 它发布的技能仓库

`apply` 还注册一个名为 `skillStore` 的 cordis 服务，实现 `AgentSkillStoreService`，于是技能路由与其他任何消费方对着一种形状说话，而不是 dsh 内部：

| 方法 | 行为 |
|---|---|
| `list(options?)` | 直接来自 dsh 注册表（默认预设常驻作用域下的 `ctx.skills`）的行。目录位于 `~/.lucky/skills` 之下的行是 `managed: true`（source/installedAt 以及 `.skill-source.json` sidecar 记录的上游 id/registry 合成的 `upstream`，旧 sidecar 只记录 `owner/repo` source 时经 `deriveSkillOrigin` 与技能名推导）；其余行是 `managed: false`。引擎的 invocation 策略就是启用标志。 |
| `get(name, options?)` | 一行加 `content` —— dsh 加载出的技能正文。占位符展开属于模型加载路径，不属于这次读取。 |
| `install(name, files, source?, origin?)` | 写入已隔离的包 —— `@lucky/skill` 的 `fetchSkillBundle` 在任何适配器的 `install` 被调用之前就跑完权威的路径穿越/提示词注入检查。写入会防御性地复核路径包含关系并写 `.skill-source.json` sidecar（带 origin 时连同上游 id/registry 一起记录）。 |
| `update(name, files, source?, origin?)` | 用已隔离的包替换已安装技能：先暂存文件、再交换目录、保留记录的安装时间、来源与启停状态，最后触发目录刷新。 |
| `remove(name)` | 删除技能目录。 |
| `setEnabled(name, enabled)` | 重写技能自身的 `disable-model-invocation` frontmatter，保留其余所有键。 |
| `watch(listener)` | 订阅注册表的 `skills/change` 并返回 disposer。 |

原生那一半每次列表都直接从注册表读取；路由自身的 mtime 缓存覆盖面板读取，不再保留磁盘快照。

### 两个根

| 根 | 来源 | 含义 |
|---|---|---|
| `~/.lucky/skills` | `USER_SKILLS_DIR` | 规范的用户根 —— lucky 的 hub 安装/卸载路径唯一触碰的目录 |
| 本树的 `.agents/skills` | `PROJECT_SKILLS_DIR` | lucky 自身部署携带的技能，位于 app 包之上的 dsh project-agents 位置 |

一个 skill 是目录包 `<name>/SKILL.md`，或根顶层的扁平文件 `<name>.md`；嵌套的 `SKILL.md` 不会被发现。frontmatter 规则是 dsh 的：必填 `name` 与 `description`，可选 `whenToUse`、`metadata`、`disable-model-invocation` 与 `user-invocable`。

### 可观测的成功与失败

两个根下的任一 skill 都会出现在 `ctx.skills` 合并出的目录里，带 `lucky` provider 标记，并可按名加载。编辑技能正文无需失效 —— 每次加载都重读文件 —— 而新增、改名或删除 skill、以及编辑其 frontmatter，会为下一回合触发刷新。frontmatter 非法的文件由 dsh 记警告后跳过，因此模型目录里没有任何逐 skill 的诊断。经由 `ctx.skillStore` 的程序化写入改的是磁盘上的文件；安装、更新与删除还会发出 provider 的 `fs/observed` 信号，使 RPC 在目录失效之后才返回，调用方下一次列表立即看到变更，无需等待文件系统监听器。本包不写任何引擎原生技能，对它的删除、启停或更新会被路由以只读提示拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释根为何在现在这个位置解析；可观测行为已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **给根，不给注册表。** 模型读到的关于一个 skill 的一切 —— frontmatter、调用策略、何时失效 —— 都属于 dsh 的 provider。在这里复制其中任何一件，都会让 lucky 多出一份需要与模型实际读的那份保持同步的目录。仓库服务只是把那份目录投影出来，自己不做扫描。
- **只有一侧可写。** `install`、`update`、`remove` 与 `setEnabled` 直接写 `~/.lucky/skills`（包写入器是本包的 `writeSkillBundle`），因此每次写入都靠 provider 的监听器抵达模型。引擎原生行只读 —— 服务永不写其他 provider 的技能。
- **两个根，一个 provider。** 两个目录挂在同一个 provider 实例上，因此共享它的监听与身份；需要区分二者的消费方区分不了。
- **在 TypeScript 里解析，而不是在 patch 里。** 组合 patch 中的 `!!js` 表达式看到的是加载器上下文与 Node 全局，而不是 lucky 自己的家目录辅助函数 —— 在 YAML 里把 `~/.lucky` 再推导一遍，正是本插件要避免的重复。
- **对全局层做加法。** 该行位于全局层，注册表在这里把它合并到预设自己的 provider 之下；`includeDefaultRoots: false` 让它不去重复注册预设已覆盖的那些根。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件行：带根配置的 provider 挂载、`ctx.skillStore` 服务，以及原生行缓存 |

### 为什么本树自己的技能需要这一行

dsh 把它的 project-agents 根解析到会话的工作区上 —— 而对 lucky 自己的树来说，会话的项目从来不是 lucky 的树。于是部署携带的技能只有在某个会话恰好在其中运行时才会被发现，而这永远不会发生。把这个目录变成 lucky 自己的一个根，才能让那些技能对任何工作区里的每个会话可见；该根由 app 包向上查找解析，因此不是部署的运行（脚本或测试）根本没有这个根，该目录会直接从配置里被丢掉。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

该行的契约不够用时，读这些。

- [`@lucky/skill`](../../packages/skill/skill/README.md) —— 用户根背后的枢纽：hub 搜索与下载与带隔离审查的抓取；仓库写入在本插件里。
- [bundle patch](../lucky-bundle/cordis.patch.yml) —— 挂载本插件的行，以及 lucky 的其余 dsh 面。
- [Monorepo 指南](../../CLAUDE.md) —— skills 根在磁盘上的位置与 skill 域的布局。

-----

<a id="model-experience"></a>
## 模型体验

### 技能目录

#### 模型看到什么

间接地：本插件不添加任何提示词文本。其根下的技能加入 dsh 面向模型的消费方所渲染的目录 —— 技能的名字与描述，描述长度由那个消费方设上限 —— 而完整指令只在模型按名加载时才到达。带 `disable-model-invocation: true` 的技能完全不会进入面向模型的目录。

#### Token 影响

每个技能一条目录条目，加载某技能时再加其正文。目录是持久投递的，替换是整份追加的，因此只要根没有真正变化，定义就保持稳定；空的根不产生任何开销。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>


这些限制描述这一行今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **provider 名是一份契约** —— 消费方靠 `lucky` 这个名字把 lucky 拥有的技能与其他 provider 的区分开，改名会悄悄把它服务的每个技能重新归类。
- **从 patch 改不了任何东西** —— 根与监听设置都是代码，该行的 `Config` 为空；换一个根意味着改这个插件。
- **两个根在下游不可区分** —— 它们是同一个 provider 的两个 custom 根，因此目录条目不会说明自己来自哪一个。
- **只有用户根可写** —— `install`、`update`、`remove` 与 `setEnabled` 只触及 `~/.lucky/skills`；本树携带的技能归部署管理，不归面板。
- **原生快照可能滞后于注册表变更** —— `skills/change` 事件会丢弃它，但没有控制台打开时没人订阅该事件，因此一份行集可能等满五分钟 TTL 才在下次读取时重建。
- **第二个根只属于部署** —— 它由 app 包向上查找得到，因此不是部署的脚本或测试根本没有树根。
- **监听只靠原生事件** —— 轮询是关的，因此不投递变更事件的文件系统会让目录陈旧到下次重启。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是工作上下文，明确不具备权威性 —— 已发布的行为以上文各节及代码为准。`includeDefaultRoots: false` 是防止这一行重复注册预设那些根的东西，因此对预设自身 filesystem 行的改动（或这一行所在层的改动）可能悄悄丢掉一个根，而不是报错。provider 配置与 dsh 字段名一一对镜；上游改名往好里说是编译期漏掉，往坏里说是一个被静默默认的监听 —— 这正是每个字段都显式填写、而不是从一个 partial 展开的原因。

</details>
