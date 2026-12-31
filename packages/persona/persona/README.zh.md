---
description: "Lucky 的角色存储与它的编辑工具 —— ~/.lucky/characters 下的角色文件、会话绑定映射，以及提示词据以构建的角色卡 —— 面向接线、编辑或迁移某个角色的维护者。"
kind: "package-reference"
---

# @lucky/persona

[English](README.md) | 中文

## Summary

`@lucky/persona` 拥有角色文件：每个角色在 `~/.lucky/characters/<id>/` 下一个 `persona.json`，仅在默认的 `lucky` 文件缺失时由 `DEFAULT_PERSONA` 播种，并一同写入一枚源自 lucky 图标的像素风默认头像（`avatar.png`）。它解析某个会话渲染哪个人格（经由 `config.json` 的 `personas` 映射 —— 唯一的绑定存储）、列举并缓存磁盘上的集合，并暴露模型用来就地修改当前角色的 `edit_persona` 实现。它不含提示词段落也不含注册 —— 两者都归 dsh 插件 —— 它也不管理 Live2D 模型：默认人格不绑定任何模型，模型由用户安装在 `~/.lucky/live2d/` 下，`live2d_config` 原封不动地随行，因为渲染器据它驱动模型。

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

消费者包括人格生命周期 RPC 方法（`personas.*`，头像字节仍由 `/media/personas/:id/avatar` 提供）、记忆图谱方法的角色卡锚点、解析会话角色卡的 `chat.send` RPC、回合入口（`@lucky/dsh-core/loop.ts`，在回合上预热人格），以及拥有提示词面与工具注册的两个 dsh 插件。

### 何时选用

凡是要读写角色文件或会话人格绑定的地方都用它。不要新增第二个绑定存储：`config.json` 的 `personas` 映射是唯一事实源。

### 挂载与配置

dsh 插件行来自 bundle patch：

```yaml
- id: lucky-persona
  name: '@lucky/dsh-persona'
```

没有与人格相关的设置命名空间：操作者自己的指令是 dsh 的 `$DSH_HOME/AGENTS.md`，由 dsh 自己加载并渲染，lucky 不保留副本。

### persona 提供的能力

- **角色存储。** `DEFAULT_PERSONA`、`ensureDefaultPersona()`、`writePersona(persona)`、`listPersonas()`、`getPersona(id)`。
- **默认人格与头像。** `DEFAULT_PERSONA` 携带 `lucky` 身份、`ttsVoice`、`avatar: 'avatar.png'` 与默认 Live2D 渲染配置——不含模型绑定。播种时把随包携带的 `assets/default-avatar.png`（256×256 像素画）复制到 `~/.lucky/characters/lucky/avatar.png`。
- **角色用什么声音说话。** 卡上带着两半：`ttsVoice`（朗读它时使用的引擎音色 id）与 `ttsEngine`（它说话所用的引擎，缺省即全局 `config.defaults.tts.primary`）。卡上的 `voice` 字段不属于这一对——它是 `## Voice` 块，描述角色怎么说话，由提示词带给模型阅读。`TtsService.synthesizeVoice`（`tts` Cordis 服务）从卡上读这一对，`tts.synthesize` 为桌面宠物的播放也按同样方式解析引擎——因此这一对随角色走，而不是随某段对话走，lucky 里也没有别处再解析「用什么声音说话」。
- **绑定。** `setSessionPersona(sid, pid)`、`getSessionPersona(sid)`、`getSessionPersonaIds(sids, bindings?)`、`listPersonaBindings()`。
- **工具。** `@lucky/persona/edit-persona.tool.js` 的 `editPersonaTool` —— `edit_persona` 定义，由 `@lucky/dsh-tools` 插件的 `src/persona.ts` 注册到 `ctx.tools`。

### 可观测的成功与失败

`getPersona('lucky')` 在首次被问到时播种默认文件及其像素头像，因此全新安装总有角色卡与头像图；其他 id 一律只读。已有安装上 `ensureDefaultPersona()` 保留用户的角色卡：当 `avatar` 字段为空（旧的自动截帧默认）时写入随包像素头像并记录 `avatar: 'avatar.png'`；显式 `avatar` 字段对应文件缺失时补种；显式设置的头像绝不覆盖；指向旧内置 `lucky/model` 的绑定会被移除。`writePersona` 原子写入（临时文件改名就位），因此半途失败不会损坏角色。`setSessionPersona` 会拒绝没有对应磁盘人格的 id 并返回 `false`；成功时它重写绑定映射、重新加载配置，并派发重绘会话列表的会话元数据事件。

`edit_persona` 编辑的是**当前**角色，从发起调用的会话解析而来 —— 永不新建。会话未挂人格时它返回错误而非去引导创建；人格没有对应文件时它也会说明。`id` 不是可写字段，因此模型无法把角色挪到别的目录，而 `live2d_model` / `live2d_config` 原样带过。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释缓存、绑定解析顺序与惰性播种；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

- **严格的惰性播种与安全迁移。** 默认文件只在它确实不存在时才写入 —— 一个空文件、或一个与将要写入内容相同的文件，都是用户的选择，会被原样保留。已存在的 `lucky` 角色卡若没有 `avatar` 字段，会写入随包像素头像（替换旧的自动截帧 `avatar.png` 并补上字段）；头像文件缺失时补种；显式设置的头像保留；已移除的旧 `lucky/model` 绑定会被清除。要推出改过的默认值，就删掉那个文件。
- **按文件而非按目录的 mtime。** 人格列表以每个 `persona.json` 自身的 mtime 为缓存键，而不是父目录的：在 Windows 上就地编辑不会改变父目录的 mtime，按目录作键会永远提供陈旧的角色卡。
- **单一绑定存储。** `config.json` 的 `personas` 映射，通过配置模块写入并重读。dsh 会话日志载不动这个绑定，而它也不需要存在一个孪生副本才能在会话的下一个回合生效。
- **门面即接缝。** dsh 插件动态加载本模块并投影到角色卡切片上，因此文件布局只在一个地方被知晓。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 存储：默认播种与头像、安全迁移、原子写入、mtime 缓存、查找、绑定解析 |
| [`src/edit-persona.tool.ts`](src/edit-persona.tool.ts) | `edit_persona` 工具：会话→人格解析、保留 `id` 的补丁合并、写回 |
| [`src/watch.ts`](src/watch.ts) | `~/.lucky/characters` 上的 chokidar 监听器——为本进程之外的改动丢弃缓存并派发 `personas:changed` |
| [`assets/default-avatar.png`](assets/default-avatar.png) | 播种时复制的 256×256 像素风默认头像（由 [`scripts/generate-default-avatar.mjs`](../../../scripts/generate-default-avatar.mjs) 生成） |

### 解析顺序

`getSessionPersona(sid)` 先读绑定映射；已绑定的会话解析出那个人格，若文件此后消失则退回 `DEFAULT_PERSONA`。未绑定的会话依次退回 dsh 会话自身的 `config.persona`、最后是字面量 `lucky` —— 因此一个 dsh 原生会话与一个显式绑定到 `lucky` 的 lucky 会话渲染同一张卡，这正是重启与新建 agent 保持一致的原因。`getSessionPersonaIds(sids, bindings?)` 一次人格扫描、一次并发会话记录读取即可为整张列表解析出同样的 `.id`，保持 绑定 → 会话记录 → `lucky` 的解析顺序。

### 文件

`DEFAULT_PERSONA` 携带身份（`id: 'lucky'`、名字 `LUCKY`）、`ttsVoice`、`avatar: 'avatar.png'`，以及一个空的 Live2D 配置，其中带渲染器需要的两个运行时默认值（`idleTriggerMs`、`lipSyncParam`）。表情、待机动作组与点击反应初始为空，因为前端人格配置在运行时拥有它们。它不携带 `live2d_model` 绑定：模型由用户安装在 `~/.lucky/live2d/` 下，有可用模型时按角色绑定。头像资源经由 `new URL('../assets/default-avatar.png', import.meta.url)` 解析，从 `src/` 与构建后的 `lib/` 都指向包内的 `assets/`，且包的 `files` 列表发布 `assets/**`，因此部署后的后端也随包携带它。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`plugins/lucky-persona`](../../../plugins/lucky-persona/src/index.ts) —— `lucky:persona` 段落与保持角色卡最新的监听器。
- [`plugins/lucky-tools/src/persona.ts`](../../../plugins/lucky-tools/src/persona.ts) —— `edit_persona` 在 `ctx.tools` 上的注册；它画出的待处理调用卡提示来自 `@lucky/tools`。
- [`@lucky/api-server`](../../api/server/src/rpc/org.ts) —— `personas.*` 生命周期处理器（含头像写入）；头像字节路由在 `routes/org/persona.ts`。
- [`@lucky/settings`](../../settings/settings/src/schemas.ts) —— `Persona`、`PersonaCard`、`Live2DConfig` 与 `ClickAction`。
- [persona 领域 README](../README.md) —— 家族地图。

-----

<a id="model-experience"></a>
## 模型体验

### 角色卡

#### 模型看到什么

`@lucky/dsh-persona` 每次模型步骤都渲染角色卡，而不是每个会话一次：一行身份，随后是可选的 Character、Personality Traits 与 Voice 块，再加上保持角色的提醒，并在下方追加该人格声明的 Live2D 词汇表（表情名与情绪向量标签），让模型无论提示词是否提及都知道它们。点击反应不在其中；渲染器在触摸时于客户端触发。

#### Token 影响

角色卡文本进入该会话每一次组装的提示词。词汇表追加部分由人格声明的内容限定。

#### KV Cache 影响

角色卡文本不变则前缀逐字相同。一次人格编辑或绑定切换会从变化的那一块起改变下一次组装的系统消息。

### edit_persona 工具

#### 模型看到什么

`edit_persona` 接收 `name`、`character`、`traits`、`voice`、`ttsEngine`、`ttsVoice`、`emotionVector` 的任意子集；省略的字段保持不动，结果会说明人格名与被改动的字段。会话没有人格时它报错，且它无法触碰 `live2d_config`。

#### Token 影响

一份工具定义加上一行结果。被编辑的角色卡会改变下一次组装的提示词。

#### KV Cache 影响

改变角色卡的编辑会从第一个变化的块起改变可复用前缀；只改动角色卡从不渲染的字段（例如 `ttsVoice`，它是合成用的事实、不是提示词文本）则让提示词文本保持逐字相同。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>


这些限制描述本包今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **一个入口，其余走子路径** —— 本包入口是 `src/index.ts`，以 `@lucky/persona` import；其余模块仍按子路径 import（`@lucky/persona/edit-persona.tool.js`）。
- **工具无法新建人格** —— `edit_persona` 只编辑已绑定到会话的人格；新建是 `personas.create` RPC 方法的职责。
- **两个字段从工具不可达** —— `backstory` 与 `avatar` 是人格文件与 `personas.*` RPC 方法的一部分，但不在编辑工具的 schema 里。
- **`live2d_config` 只被携带、不被编辑** —— 工具原样保留它，因此表情、待机动作组与点击反应只能手改或经渲染器修改。
- **删除角色目录会留下悬空绑定** —— `setSessionPersona` 在写入时校验，但此后被删掉的人格会在 `config.json` 里留下它的绑定，而会话会静默退回默认角色卡。
- **列表缓存按 mtime 索引** —— `writePersona` 会显式清除它，且 `~/.lucky/characters` 上的 chokidar 监听器会在任何 `persona.json` 的 add/change/unlink 时清除它，因此唯一会读到陈旧的窗口是「监听器尚未起来时的写入」（它随第一个角色而非随进程启动）。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是面向维护者的工作上下文，明确不具备权威性 —— 已发布的行为与限制以上文各节及代码为准。`@lucky/dsh-persona` 以动态 import 加载人格门面，因此改动本模块的导出形状会在运行时而非类型检查时令它崩溃；`@lucky/dsh-tools` 中注册该工具的模块（`src/persona.ts`）则是静态 import。默认头像放在包根目录（`assets/`），使得 `../assets/...` 从 `src/` 与构建后的 `lib/` 都解析到同一个文件；运行时资源请留在包根目录而不是 `src/` 内，因为构建是按源码文件一一对应地输出 `lib/`。

</details>
