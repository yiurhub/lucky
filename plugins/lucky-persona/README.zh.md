---
description: "把 lucky 按会话绑定的角色卡渲染成 dsh 的 system-prompt 段落 —— 人格绑定、Live2D 词汇表，以及提示词可插值的 persona 变量。"
kind: "package-reference"
---

# @lucky/dsh-persona

[English](README.md) | 中文

## Summary

`@lucky/dsh-persona` 把一个回合所属会话的角色卡送到模型面前。它通过 lucky 的人格门面解析绑定 —— `config.json` 的 `personas` 映射，以 `getSessionPersona(sid)` 读取 —— 把角色卡渲染成 `lucky:persona` system-prompt 段落，并追加卡片携带的 Live2D 词汇表：人格的表情名与其情感向量标签，因此无论提示词是否提到，形象的词汇表都在上下文里。还有两项贡献搭在同一张卡上：承载用户自有提示词的 `lucky:persona-prompt` 段落（本插件的 `lucky-persona` dsh 设置命名空间），以及那段提示词可以插值的七个 `persona_*` 变量。它在磁盘上不拥有任何角色卡 —— `~/.lucky/characters/<id>/persona.json` 是 lucky 的人格文件，本插件只读它，并在监视回调里重新解析，使一次编辑落到下一次装配上。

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
- id: lucky-persona
  name: '@lucky/dsh-persona'
```

插件声明 `inject: ['systemPrompt', 'settings']`，且不接受任何选项（`Config` 是空对象）：它渲染的每个值都来自人格文件与 dsh 的设置。只要一个会话需要以角色身份运行就该用它 —— 角色卡负责把人格的名字、角色文本、性格特质与声线带进提示词，外加 Live2D 工具所作用的词汇表。它没有按会话的开关：没有绑定的会话会解析到默认角色，因此宿主运行的每个回合里该段落都在。

| 角色卡字段 | 渲染位置 |
|---|---|
| `name` | 身份行 `You are roleplaying as: <name>` |
| `character` / `traits` / `voice` | `## Character`、`## Personality Traits` 与 `## Voice` 块，各自仅在该字段有内容时出现 |
| expressions | 作为 `Available Expressions (call live2d_expression with the name)` 块追加到段落 —— 从 `live2d_config.expressions` 摊平而来，无论它是扁平数组还是分类映射 |
| emotion vector | 作为 `Emotion Vector Label (use inline in replies when natural)` 块追加 |
| click reactions | 永不进入段落 —— 它们只作为 `persona_click_actions` 变量存在，因为点击反应由渲染端在客户端触发 |

整张卡包在 `<persona>…</persona>` 里，并在人格拥有的可选块之后以 `Always stay in character.` 收尾。

### 用户提示词与它的变量

`lucky-persona` 设置命名空间持有 `{ prompt: string }`，默认 `''`，以 `applies: 'live'` 注册。dsh 负责解析 schema 默认值、组合基线与用户层，而插件在每次装配时读取该值，因此一次保存对下一个回合生效，插件本身不需要任何监视器；该值住在 dsh 的用户文档里，lucky 不保留副本。它渲染成紧跟在角色卡之后的独立段落，空值不贡献任何东西（dsh 会丢弃空段落）。

想让提示词引用人格自身文本时，可插值这些变量：`persona_name`、`persona_character`、`persona_traits`、`persona_voice`、`persona_expressions`、`persona_emotion_vector`、`persona_click_actions` —— 每个都是完整的带标题块或 `''`，绝不会是 `undefined`，因为 dsh 的插值是严格的。它们来自与段落渲染所用的同一份按会话角色卡，因此提示词与角色卡不可能彼此矛盾。

### 可观测的成功与失败

磁盘上的角色卡编辑会重新渲染：`~/.lucky/characters` 被递归监视，因此一次 `persona.json` 写入会重新解析每个已缓存会话；`~/.lucky` 也被监视，对应一次 `config.json` 写入所代表的绑定切换。一分钟的定时器重新解析绑定与角色卡，作为漏掉监视事件的兜底。任一路径失败都只记一条 warn 并保留装配已有的角色卡 —— 段落绝不会因读取出错而消失。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释一张角色卡如何抵达同步的提示词提供者；可观测行为已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **同步提供者架在异步存储之上。** dsh 同步求值段落的文本提供者，因此角色卡来自一份按会话的缓存；未命中时先送默认角色卡，再异步读取并在下一次装配时纠正，没有任何回合会等待文件 I/O。
- **在 apply 时预热，而非首次使用时。** 门面在 apply 时被急切解析 —— 先是磁盘上的默认角色卡，再是每个由配置绑定的会话 —— 因此重启后的第一次装配就已经渲染该会话自己的角色卡。
- **默认值是一个探针，而非特例。** 默认角色卡通过向门面索取一个永远不可能是真实会话的会话 id（`__lucky_default__`）来解析，这正是"未绑定会话"与"部署默认"共用同一条代码路径的原因。
- **监视器求即时，定时器求真实。** `fs.watch` 让一次编辑立即重渲染；定时器覆盖监视器漏掉的事件，而 `~/.lucky` 的监视器刻意不做文件名过滤，因为 Windows 上的原子写入报告其临时名的次数与报告目标名一样多。
- **失败保持柔软。** 门面不可达时只记一条 warn 并让插件停在兜底角色卡上，因此无宿主的 dsh 启动仍然渲染一个人格，而不是让整棵树失败。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 整个插件：角色卡投影与渲染、按会话缓存、门面加载器、监视器，以及段落与变量注册 |

### 渲染与缓存

`toCard()` 把门面的 `Persona` 投影成提示词所展示的那一片，并对每个字段取默认而非信任这份可手改的文件：缺失的 `live2d_config` 得到空表达式，非数组的 `emotionVector` 得到空列表。`renderCard()` 构造 `<persona>` 块，`variables()` 把同样的字段渲染成带标题的块，`runtimeAppend()` 把表情与情感向量块追加到段落上 —— 仅当该人格拥有它们时。

`cardFor()` 是段落与每个变量共用的同步读取；`refresh()` 重新解析一个会话并在失败时保留默认角色卡，`refreshAll()` 重新解析已缓存的集合（一次人格文件编辑），`refreshBound()` 重新解析由配置绑定的 id（一次绑定切换）。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`@lucky/persona`](../../packages/persona/persona/src/index.ts) —— 本插件据此渲染的门面：`getSessionPersona`、`listPersonaBindings`，以及仅在文件缺失时播种的默认人格。
- [`plugins/lucky-tools/src/persona.ts`](../lucky-tools/src/persona.ts) —— `edit_persona` 的 dsh 原生注册，即模型修改自己当前所运行角色卡的方式。
- [`@lucky/settings`](../../packages/settings/settings/src/schemas.ts) —— 角色卡切片所投影自的 `Persona` 与 `ClickAction` 形状。
- [`plugins/lucky-knowledge`](../lucky-knowledge/src/index.ts) —— 为知识库解析同一份会话→人格绑定的姊妹段落。
- [Monorepo 指南](../../CLAUDE.md) —— 人格在 `~/.lucky/` 下的位置，以及哪些存储属于 dsh。

-----

<a id="model-experience"></a>
## 模型体验

### persona 提示词

#### 模型看到什么

两个 system-prompt 段落，每个模型步都重新装配。order 为 1 的 `lucky:persona` 紧跟在 dsh 自身的部署人格前缀之后，承载 `<persona>` 块 —— 身份行、该人格拥有的 Character/Traits/Voice 块、角色内提醒 —— 随后是该人格注册了表情与情感向量时的表情名块与情感向量块。order 为 2 的 `lucky:persona-prompt` 逐字携带 `lucky-persona` 命名空间的 `prompt` 值，为空时什么都不带，而 `{{persona_*}}` 变量正是在那里解析，来源与第一个段落渲染所用的同一张角色卡。缓存从未见过的会话在那一次装配里渲染默认角色的卡。

#### Token 影响

角色卡自身的文本加上两个词汇表块，再加用户提示词自身的长度及其变量所插值的内容 —— 各自设置期间每个步都如此。没有任何东西截断角色卡：人格文件里有什么，模型就收到什么。

#### KV Cache 影响

两个段落每一步都从同样的来源重新装配，因此未变的角色卡与提示词产出相同的文本。一次人格编辑、绑定切换或提示词保存会改动 system prompt 靠前处的文本，从而使缓存前缀从那一点起失效。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定角色卡何时需要特别留意。它们是当前包约束，不是任务清单。

- **角色卡可能滞后一次编辑一个周期间隔，而首次见到的会话会渲染一次默认卡** —— 同步提供者读的是缓存，由 `fs.watch` 事件或一分钟定时器填充它；未命中时先送默认角色卡再异步填充，因此第一次看到某会话的那次装配可能尚未携带该会话自己的卡。
- **门面通过动态 import 解析** —— 当 `@lucky/persona` 无法加载时，插件停在兜底角色卡（`{ name: 'LUCKY' }`）上并只记一条 warn；该失败对回合不可见。
- **角色卡文本从不截断** —— `character` 字段很长的人格会在每一步把全部内容送出去。
- **绑定存储是 `config.json` 的 `personas` 映射** —— 未绑定的会话经由会话自身的 persona 字段、再经由内置默认解析，因此错误的绑定表现为错误的角色卡，而非一条错误；提示词值属于 dsh 自己，lucky 不保留它的副本。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

这个插件有两处容易招致错误的改动。第一是缓存：它正是同步提供者得以成立的原因，因此任何新增的提示词贡献都必须经 `cardFor()` 读取它，而不是自己解析门面，否则一个步里渲染出的角色卡与一组变量可能互相矛盾。第二是预热 —— 它存在的意义是冷缓存会以兜底角色卡渲染的那唯一一个步，而这恰恰是"懒一点更好"的重构会删掉的东西。监视器与定时器也是一对有意的组合：定时器不是缺失功能的替代品，而是 Windows 在原子写入下丢失监视事件的兜底。

</details>
