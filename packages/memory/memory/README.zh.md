---
description: "Lucky 的两个面向提示词的存储 —— 精选笔记文件与扁平文件知识库 —— 面向接线、读取或迁移 agent 记忆内容的维护者。"
kind: "package-reference"
---

# @lucky/memory

[English](README.md) | 中文

## Summary

`@lucky/memory` 拥有两个喂养 agent 提示词的存储。精选笔记是 `~/.lucky/memory` 下的 markdown 文件 —— `USER.md` 是跨会话的用户画像，`<sid>/MEMORY.md` 是某个会话自己的笔记 —— 按单行条目读取，每个作用域有字符预算。知识库是 `~/.lucky/knowledge/<charId>/` 下的扁平文件树，其中 `facts.json` 是唯一被注入系统提示词的文档；其余已编目的文档只列出名字，按需读取。文件**就是**存储：可手改、被控制台的记忆面板读取，且从不镜像进 dsh 存储域。它不含面向模型的工具，也不含提示词段落 —— 那些住在消费它的插件里。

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

两个 dsh 插件与两个后端调用点消费它。`@lucky/dsh-memory` 把笔记渲染成 `<notes>` 提示词上下文并注册 `memory` 工具；`@lucky/dsh-knowledge` 把知识事实渲染成 `<knowledge>` 上下文；记忆方法（provider RPC 面上的 `memory.graph`）为控制台面板把笔记、知识与角色卡拼在一起；`bootstrap/setup.ts` 则把 `initKnowledge()` 作为 `knowledge` 启动阶段调用。解析、预算与路径都在这里，插件与后端因此以同样的方式读写同样的文件。

### 何时选用

只要有什么需要读写这些文件 —— 新的提示词段落、新的面板、一次迁移 —— 就用它。不要新加第二个解析器或第二份路径常量：单一所有者让每个读取方对齐同一套布局，而这里的任何分叉都会悄悄改变模型记住的东西。

### 挂载与配置

dsh 插件行来自 bundle patch：

```yaml
- id: lucky-knowledge
  name: '@lucky/dsh-knowledge'

- id: lucky-memory
  name: '@lucky/dsh-memory'
```

没有任何可配置项。字符预算与目录布局是代码而非配置 —— 它们不是运行时可变的，为其加旋钮只会是一个没人会拧的旋钮。

### memory 提供的能力

- **笔记存储。** `Target`（`'memory' | 'user'`）、`ENTRY_LIMITS`、`NOTES_DIR`（笔记根目录）、`notesFile(target, sid)`，以及条目级 API：`readEntries`、`writeEntries`、`readAllEntries`、`parseEntries`、`renderEntries`、`serializeEntries`、`entriesChars`。
- **知识库。** `knowledgeGraph(charId?)`、`loadKnowledgeContext(charId?)`、`initKnowledge()` 与 `ensureDefaultKnowledge`。
- **播种内容。** 来自 `default-knowledge.ts` 的 `DEFAULT_FACTS`、`DEFAULT_WORLDVIEW_MD` 与 `DEFAULT_DIALOGUES_JSONL` —— 默认值是数据，因此播种逻辑里不含内联文本。

### 可观测的成功与失败

缺失的笔记文件读作空列表而非错误 —— 记忆工具的第一次 `add` 会把它建出来。`readEntries` 会折叠空行、标题与重复项，因此手改无法把条目翻倍；而含有换行的条目在重新序列化时该换行会被压成空格，因为按定义一条条目就是一个项目符号。

写用户画像会按需创建 `~/.lucky/memory/`；写某个会话的笔记会创建该会话的目录。`initKnowledge()` 创建知识库并**仅在文件缺失时**播种三份默认文档 —— 用户编辑过的文档永不被覆盖，且只有确实被写入的文件才会添加目录条目，因此已存在文档的 `importedAt` 保持原样。其他角色 id 永不被触碰。

当事实文档为空或不可读时，`loadKnowledgeContext(charId)` 返回 `''`，插件随后完全不贡献提示词文本 —— 未配置的知识库零成本。事实存在时，渲染出的块是 `<knowledge>…</knowledge>`，内含事实内容，外加一行提示按名字列出其他文档及其读取路径。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释磁盘形态与播种规则；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

- **文件就是存储。** 没有索引、没有数据库、没有镜像。用户可以直接 `cat` 自己的笔记；手改能抵达下一个回合，因为读取方重新读文件。
- **条目即行。** 整个笔记 API 就是按行拆分与重新拼接，这正是"手改过的文件"与"工具写出的文件"无法区分的原因。
- **默认值是数据。** `default-knowledge.ts` 持有播种文本，因此 `knowledge.ts` 里的播种逻辑是纯机制，内容是某个值，改它不需要读懂代码路径。
- **路径只算一次。** 所有路径都由 `getLuckyDir()` 派生，因此 lucky home 一变，两个存储一起移动。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 桶文件 —— 重导出笔记存储、知识库与播种默认值 |
| [`src/notes.ts`](src/notes.ts) | 笔记文件、条目解析/渲染对、每作用域预算，以及提示词镜像据以播种的全作用域读取 |
| [`src/knowledge.ts`](src/knowledge.ts) | 知识目录、事实渲染器与播种路径 |
| [`src/default-knowledge.ts`](src/default-knowledge.ts) | 全新安装时播种的三份默认文档 |

### 布局与预算

`notesFile('user', '')` 是 `~/.lucky/memory/USER.md`；`notesFile('memory', sid)` 是 `~/.lucky/memory/<sid>/MEMORY.md`。`ENTRY_LIMITS` 把 memory 作用域限制在 2,200 字符、user 作用域限制在 1,375 —— 这既是记忆工具执行的限额，也是提示词块渲染百分比时的分母。

知识库是 `~/.lucky/knowledge/<charId>/`，带一个 `catalog.json` 索引，条目形如 `{id, name, uri, docType, filePath, importedAt}`。`knowledgeGraph(charId)` 读取每个已编目文件，并把路径以 `facts.json` 结尾的那一个从普通文档中拆出来；`loadKnowledgeContext` 只保留那份事实内容进入提示词。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`plugins/lucky-memory`](../../../plugins/lucky-memory/src/index.ts) —— `<notes>` 提示词上下文、`memory` 工具、注入隔离审查与镜像刷新。
- [`plugins/lucky-knowledge`](../../../plugins/lucky-knowledge/src/index.ts) —— `<knowledge>` 提示词上下文及其刷新定时器。
- [`@lucky/api-server`](../../api/server/src/rpc/org.ts) —— `memory.graph` RPC 方法，控制台面板的读取。
- [memory 领域 README](../README.md) —— 家族地图。
- [根 README](../../../README.md) —— 单仓布局与 `~/.lucky/` 磁盘目录树。

-----

<a id="model-experience"></a>
## 模型体验

经由 `@lucky/dsh-memory` 与 `@lucky/dsh-knowledge` 间接生效 —— 提示词段落与工具由它们拥有。

### 笔记块

#### 模型看到什么

一个 `<notes>` 块，最多含两个标题段 —— `MEMORY (your personal notes)` 对应组装中的会话，`USER (user profile)` 对应跨会话画像 —— 每段带使用百分比、字符数与限额，随后是条目列表。没有会话的部署级组装只渲染画像；空存储完全不渲染该块。命中注入模式的条目渲染为隔离占位符，而非其内容。

#### Token 影响

笔记文本在该作用域每个回合都进入组装后的提示词。预算上限从构造上就把它限制了。

#### KV Cache 影响

笔记不变时逐字复现。工具写入、手改抵达刷新、或配额百分比变化，都会改变下一次组装的系统消息及其可复用前缀。

### 知识块

#### 模型看到什么

一个 `<knowledge>` 块，含事实文档，随后是一行提示按名字列出其他已编目文档及其读取路径。事实为空时不渲染任何内容。

#### Token 影响

事实文本加上文档名提示进入每一次组装的提示词。

#### KV Cache 影响

事实文档不变时稳定；编辑它会改变前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>


这些限制描述本包今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **预算是代码而非配置** —— `ENTRY_LIMITS` 是常量；改限额就是改代码，提示词里的百分比随之变化。
- **只有事实进入提示词** —— 其余每份文档都只是提示行里的一个名字；要读它意味着模型对 `~/.lucky/knowledge/<charId>/<name>` 发起一次读取。
- **笔记只经调用方清理** —— `forgetSessionNotes(sid)` 与 `pruneSessionNotes(keep)` 会删除会话笔记目录（会话删除、agent 移除与启动时的清理都会调用它们），但知识目录从不删除条目：本包中没有任何东西会删除其中一条。
- **条目是单行的** —— 条目内的换行在序列化时被压成空格，因此多行笔记无法表达。
- **每次调用只针对一个角色** —— `loadKnowledgeContext(charId = 'lucky')` 只渲染一个角色的事实；知识插件传的是该会话自己的人格绑定，因此默认值只对不指定角色的调用方生效。
- **笔记解析是文本式的** —— 查重是 trim 之后的精确字符串相等；仅在标点上不同的两条会同时存活。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是面向维护者的工作上下文，明确不具备权威性 —— 已发布的行为与限制以上文各节及代码为准。记忆插件的镜像是它所渲染笔记文本的唯一写入方，因此写入与定时刷新可能交错；工具持久化路径正是在磁盘写入之后才更新镜像，原因就在于此。

</details>
