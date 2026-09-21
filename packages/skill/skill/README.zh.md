---
description: "Lucky 的技能仓库与枢纽安装器 —— ~/.lucky/skills 目录树、多源抓取、安装隔离审查与提示词加载 —— 面向接线、审计或扩展技能如何抵达模型的维护者。"
kind: "package-reference"
---

# @lucky/skill

[English](README.md) | 中文

## Summary

`@lucky/skill` 掌管 `~/.lucky/skills/` —— 每个技能一个目录，内含带 YAML frontmatter 与 markdown 正文的 `<name>/SKILL.md`。它列举并解析仓库、从七个注册表适配器中任意一个安装抓取到的包（默认 skills.sh）、把试图逃出安装目录或往 SKILL.md 里夹带提示词注入的包隔离在写入之前，并以技能基目录前缀加技能作用域占位符的形式把技能正文渲染进提示词。当内嵌 dsh 宿主在线时，读取改走共享的 `ctx.skills` 注册表，于是 dsh 循环自己的目录与 lucky 面板看到的是同一套。它不含任何自带技能内容，也不做这些根之外的发现。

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

仓库通过 HTTP 层（`/api/v1/skills`）与设置面板管理：列举、本地与枢纽搜索、预览、安装、更新、卸载、启停。后端则直接 import 它 —— `bootstrap/setup.ts` 把 `initDefaultSkills()` 作为 `skills` 阶段调用，技能路由承担全部管理操作，而 `@lucky/dsh-skill` 读取同一目录把每个技能注册到 `ctx.skills` 上。

### 何时选用

当技能经由枢纽安装、并存放在 lucky 自己的目录中时使用。若技能应来自项目目录或 dsh 原生来源，那是 dsh 自己的发现机制（`skill-filesystem` 行）—— 本包把它的结果折叠进自己的读取，但不拥有它。不要在这里追加第二个技能根：仓库只有一个（`USER_SKILLS_DIR`），其余一切归 dsh 注册表。

### 挂载与配置

dsh 插件行来自 bundle patch：

```yaml
- id: lucky-skill
  name: '@lucky/dsh-skill'
```

枢纽主机不在这里配置：技能源是 `/api/v1/registry` 的 source，由 `@lucky/registry` 按调用解析。

### skill 提供的能力

- **仓库。** `USER_SKILLS_DIR`、`list()`、`get(name)`、`exists(name)`、`search(keyword)`，以及完整性检查对 `verify(name)` / `verifyAll()` —— 目录、SKILL.md、已校验的 frontmatter 与来源 sidecar。
- **枢纽。** `searchHub(query, baseUrl?)`、`downloadHub(id, baseUrl?)`、`install(hubId, registryId?)`、`installSource(source)`、`initDefaultSkills()`、`update(name)`、`uninstall(name)`。
- **dsh 原生视图。** `registrySkills()` 与 `registryGet(name)` 把共享目录中的非 lucky 条目投影成同样的行形状，于是一个面板能同时列出两者，又不混淆正文归谁所有。
- **提示词渲染。** `load(name, sessionId?)`、`preprocessSkillContent(content, skillDir?, sessionId?)`、`validate(content)`。
- **开关。** `setDisabled(name, enabled)` 改写技能自己的 `disable-model-invocation` frontmatter —— 这正是 provider 认的开关，所以各处读到的状态一致 —— `InstalledSkill.enabled` 反映它。
- **适配器。** 来自 `@lucky/skill/sources/index.js` 与 `/sources/types.js` 的 `SKILL_ADAPTERS` 与 `SkillSourceAdapter` 契约。

### 可观测的成功与失败

安装要么落下一个完整目录，要么拒绝：文件路径解析到安装目录之外的包，或 SKILL.md 命中注入模式的包，都会隔离失败且一个字节都不写入；已存在的目录永不覆盖（需先卸载）。宽松解析意味着 frontmatter 缺失或畸形的 SKILL.md 仍会被列出 —— 名字回退到目录名、描述回退到第一行非标题文本 —— 而 `verify()` 会把 frontmatter 的问题作为完整性问题报告出来，而不是把技能藏起来。

`load()` 对已禁用技能返回 `null`，与对不存在技能的行为完全一致，因此关闭的技能对模型不可见。宿主在线时它先问 `ctx.skills`，注册表读取抛错时退回本地仓库；`modelInvocable: false` 的条目永不渲染。加载到的正文前会加上技能的基目录前缀，并展开 `${CLAUDE_SKILL_DIR}` 与 `${CLAUDE_SESSION_ID}`，因此会调用自带脚本的技能能正确解析路径。

模型读的目录是 dsh 的，不是这个服务的：`plugins/lucky-skill` 把 `@deepseek-ai/dsh-skill-filesystem` 挂到技能根上，dsh 的 `tool-skill` 渲染 `<available_skills>` 索引并提供单个技能的正文。留在这里的是枢纽往返与磁盘存储 —— 安装写文件、provider 的监听接手，而 `frontmatter.ts` 套用 provider 自己的解析规则，让两边对"什么算一个技能"的判断一致。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释仓库形态、适配器分发与提示词路径；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

- **目录就是仓库。** `~/.lucky/skills/<name>/SKILL.md` 是用户可以自行阅读、编辑、删除的东西；没有任何内容被镜像进第二种可能漂移的格式。sidecar 文件 `.skill-source.json` 只记录文件本身载不动的东西（来自何处、何时装的）。
- **两条读取路径，一个目录。** 宿主在线时读取走 `ctx.skills` —— 与 dsh 循环的 tool-skill 服务的是同一个注册表，dsh 原生条目也在内。本地扫描是 CLI / 无宿主路径，也是注册同步之前的启动窗口。同名冲突永远由 lucky 自己的条目胜出。
- **适配器是唯一的来源词汇表。** `@lucky/registry` 与本包都 import `SKILL_ADAPTERS`，因此适配器选择从不重复，新增一个来源就是加一个模块加一条映射。
- **写入之前先隔离。** 两项检查都在第一个字节落盘之前对整个包跑完，因此恶意包不会留下半个目录。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 仓库扫描与解析、枢纽搜索/下载、带隔离的安装、完整性检查、提示词渲染、默认播种 |
| [`src/frontmatter.ts`](src/frontmatter.ts) | 按 dsh provider 规则解析 SKILL.md frontmatter —— 切分、字段的宽松回退、调用开关 |
| [`src/sources/index.ts`](src/sources/index.ts) | `SKILL_ADAPTERS` 映射 —— 所有来源的唯一分发表 |
| [`src/sources/types.ts`](src/sources/types.ts) | `SkillAdapter` 判别式、`SkillBundle`，以及 `SkillSourceAdapter` 契约 |
| [`src/sources/skillsh.ts`](src/sources/skillsh.ts) | skills.sh 兼容枢纽：`/api/search`、`/api/download/<owner>/<repo>/<slug>` |
| [`src/sources/github.ts`](src/sources/github.ts) | 经由 Contents API 的多厂商 GitHub 技能源，按仓库给出信任等级 |
| [`src/sources/claude-marketplace.ts`](src/sources/claude-marketplace.ts) | `.claude-plugin/marketplace.json` 索引；抓取委托给 GitHub 适配器 |
| [`src/sources/clawhub.ts`](src/sources/clawhub.ts) | ClawHub：slug 搜索、按版本下载，仅 SKILL.md |
| [`src/sources/lobehub.ts`](src/sources/lobehub.ts) | LobeHub agent 市场，就地把每个 agent JSON 转成 SKILL.md |
| [`src/sources/well-known.ts`](src/sources/well-known.ts) | 从一个 URL 查询发现 `.well-known/skills/index.json` |
| [`src/sources/url.ts`](src/sources/url.ts) | 直接的 SKILL.md URL，带重定向防护，并抓取其引用的支撑文件 |
| [`src/sources/support-files.ts`](src/sources/support-files.ts) | 白名单化的 `references/templates/scripts/assets/examples` 引用扫描，遇穿越即失败关闭 |

### 仓库与它的两条读取路径

`list()` 扫描已注册的根（目前只有一个：`USER_SKILLS_DIR`），同时收录根级 `SKILL.md` 与每个 `<child>/SKILL.md`，逐个宽松解析并按名字去重、最早的根胜出。`registrySkills()` 把共享注册表的条目过滤到"正文不归 lucky 所有且名字不在本地扫描中"的那些，再投影成同样的行形状并标记 `managed: false`。`registrySkills`/`registryGet` 通过默认预设的常驻作用域解析注册表视图 —— 无作用域的 `list()` 只会读到全局层，漏掉原生发现的贡献。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`plugins/lucky-skill`](../../../plugins/lucky-skill/src/index.ts) —— `ctx.skills` 注册、桥服务与文件系统监听。
- [`@lucky/registry`](../../registry/registry/src/index.ts) —— 来源解析（`effectiveSources`、`sourceBaseUrl`、`resolveSkillAdapter`）以及本包据以安装的跨源搜索。
- [`@lucky/util-core`](../../util/core/src/scan.ts) —— `hasInjectionPattern`，隔离审查所用的扫描。
- [skill 领域 README](../README.md) —— 家族地图。
- [根 README](../../../README.md) —— 单仓布局与后端/桌面/dsh 的分工。

-----

<a id="model-experience"></a>
## 模型体验

### 可用技能索引

#### 模型看到什么

索引是 dsh 的，不是这个包的。dsh 的 `tool-skill` 从 `ctx.skills` 渲染 `<available_skills>` 列表，并用 `skill` 工具提供每个正文；这个包决定的是 provider 能找到哪些文件、每个文件的 frontmatter 写了什么。frontmatter 带 `disable-model-invocation` 的技能会被 provider 从索引里过滤掉 —— 也就是 `setDisabled` 写的那个开关。

#### Token 影响

索引文本进入组装后的提示词；单个技能的正文只在 skill 工具加载它时进入，并留在那次工具结果里。

#### KV Cache 影响

技能不变时索引逐字复现。新增、删除或改写描述会改变索引文本，并从第一个变化的条目起改变可复用的前缀。

### 已加载的技能正文

#### 模型看到什么

加载的技能作为工具结果抵达：`Base directory for this skill: <dir>` 前缀，随后是展开了 `${CLAUDE_SKILL_DIR}` 与 `${CLAUDE_SESSION_ID}` 的正文。被禁用或不可被模型调用的技能加载结果为 `null` —— 与不存在的技能结果相同。

#### Token 影响

完整正文保留在该工具结果中直到压缩。

#### KV Cache 影响

只追加；新加载的正文跟在可复用的请求前缀之后。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>


这些限制描述本包今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **一个入口，其余走子路径** —— 本包入口是 `src/index.ts`，以 `@lucky/skill` import；其余模块仍按子路径 import（`@lucky/skill/sources/types.js`）。
- **只有一个根** —— 仓库就是 `~/.lucky/skills`；项目级或用户目录发现属于 dsh 的 `skill-filesystem`，经 `registrySkills()` 只读呈现。lucky 自身代码树携带的技能（应用包之上的 `.agents/skills`）作为同一个 provider 的第二个根（`PROJECT_SKILLS_DIR`）抵达模型。
- **安装是拒绝而非修复** —— 已存在的目录、隔离命中、枢纽空应答都会中止安装；没有合并、差分或部分安装模式。
- **枢纽 id 是位置化的** —— `install()` 从枢纽 id 的最后一段推出技能目录名，`downloadHub` 拒绝任何不是恰好 `owner/repo/slug` 的输入。
- **面向模型的目录不在这里构建** —— 本包提供仓库与正文加载器；模型读到的清单是 dsh 的 `ctx.skills`，描述被截断之处是它自己的 `catalogDescriptionMaxLength`（默认 500）。
- **注册表读取是尽力而为** —— 注册表读取失败会记日志并退回本地仓库，因此一个 dsh 原生技能可能在某次面板渲染里缺席而没有任何可见错误。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是面向维护者的工作上下文，明确不具备权威性 —— 已发布的行为与限制以上文各节及代码为准。本包入口是 `src/index.ts`（`@lucky/skill`）；其余模块按子路径 import。

</details>
