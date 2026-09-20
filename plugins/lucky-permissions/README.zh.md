---
description: "lucky 的 deny 层，作为 dsh 审批 waterfall 最前面的一个额外 answerer：命中 deny 规则即拒绝调用，其余一切委派下去 —— 面向 ~/.lucky/permissions.json 的维护者。"
kind: "package-reference"
---

# @lucky/dsh-permissions

[English](README.md) | 中文

## Summary

`@lucky/dsh-permissions` 把 lucky 的权限规则放到 dsh 审批 waterfall 的前面，并且只让它们做一件事：deny。匹配到 `behavior: 'deny'` 的规则会认领请求，在任何交互式 answerer 被咨询之前返回 `rejected`；其余任何结果 —— 没有匹配、命中 `allow`、命中 `ask` —— 都调用 `next()`，抵达这次请求原本就会抵达的那条链。因此授予权仍留在 dsh 放它的地方（预设与策略层），规则只可能收紧 waterfall 本会放行的东西。规则本身来自 `@lucky/permissions`，它拥有 `~/.lucky/permissions.json`、它的五层以及匹配语义；本插件只贡献接缝、没有自己的词汇表、也没有配置。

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

bundle patch 以指向 `@lucky/dsh-permissions` 的 `lucky-permissions` 行挂载它，且没有任何东西需要配置：模块导出一个名字和一个 `apply` —— 没有 `inject`、没有 `Config` —— 因为该行不拥有自己的服务，规则按需从 lucky 的 store 读取。

### 该行注册了什么

一个监听器，前置于 `approval/request` waterfall：

| 情形 | 该行返回 |
|---|---|
| 匹配到的规则带 `behavior: 'deny'` | `rejected` —— 请求不会抵达任何其他 answerer |
| 其余一切 —— 包括没有匹配与命中 `allow` 规则 | `next()` —— 由原生链决定 |

`rejected` 是 dsh 封闭审批结果之一，因此一次 deny 会像人类拒绝一样让工具调用定案。`prepend` 是设计而非实现细节：deny 必须在任何本会授予或弹窗的 answerer 之前被认领。权限模式不属于这一行 —— dsh 的预设仍是模式词汇表，本插件既不读也不写它们。

### 规则如何抵达判决

审批请求携带工具名、调用 id、一条原因与一个中止信号 —— 但不携带参数，而内容规则需要参数。因此该行按调用 id 从活着的会话里取回原始参数：倒序扫描会话事件，找到 `callId` 匹配的那条 `tool/call`，解析其 `arguments`，拿它去匹配。参数取不回来时匹配在空对象上进行，于是整工具规则仍然把关，而内容规则不会。

### 可观测的成功与失败

没有规则匹配时，可观测的一切都没有变化：请求沿着没有这一行时同样的链继续。命中 deny 时，工具调用以拒绝定案，且永远不会为它显示任何审批面 —— lucky 的窗口或 dsh 的卡片都不会出现。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释这个判决的两个部件；可观测行为已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **只 deny，失败即关闭。** 这一行的全部权力就是它可以立刻认领的一次拒绝。它不能授予、不能弹窗、也不会意外否决一次授予 —— 它唯一能做的就是拦住一次调用，这正是参数取回失败时它收窄匹配、而不是掉进一条宽松路径的原因。
- **接缝是 dsh 的。** 监听器是 dsh 自己 waterfall 上的一个普通 answerer，注册在组合层、紧邻预设那一行。这里没有任何东西分叉审批流水线，请求自身的派发、作用域与审计仍归 dsh。
- **规则词汇表是 lucky 模块的。** 层序、deny 全局优先的解法与内容匹配都在本行所调用的权限模块里；本行只问"这是不是一次 deny？"，并据此行动。
- **构造上无状态。** 没有服务、没有缓存、请求之间不留状态 —— 规则层在每次判决时从它们的 store 读取，因此手改过的权限文件无需重启即可生效。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 前置的 answerer、从会话日志取回工具参数，以及只认领 deny 的判决 |

### allow 那一侧在别处

这一行从不认领 allow。allow 规则由 lucky 自己的聊天驱动安装的 answerer 消费，它只拥有 lucky 驱动的回合，其余一切停泊在它自己的面上；dsh 窗口里的对话保持着未被触碰的原生 answerer 链。正是这个分工让规则文件不会变成一份需要本插件去捍卫的授予权 —— 也正因如此，单靠规则文件通过这一行授予不了任何东西。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

该行的契约不够用时，读这些。

- [`@lucky/permissions`](../../packages/permissions/permissions/README.md) —— 存储、五个层、匹配语义，以及本行所读规则背后的"不再询问"写入路径。
- [`@lucky/dsh-core`](../../packages/dsh/core/README.md) —— 进程内宿主：聊天驱动自己的 answerer 装在哪里，以及其审批请求抵达这个 waterfall 的回合路径。
- [bundle patch](../lucky-bundle/cordis.patch.yml) —— 挂载本插件的行，以及 lucky 的其余 dsh 面。
- [Monorepo 指南](../../CLAUDE.md) —— "权限模式保持 dsh 原生"这条规则与 `~/.lucky/` 的磁盘布局。

-----

<a id="model-experience"></a>
## 模型体验

### 被拒绝的调用

#### 模型看到什么

没有本插件写下的任何东西：没有工具、没有提示词段、没有消息。拒绝像任何一次回绝那样抵达模型 —— 作为该工具调用自身的失败结果；认领的是裸的 `rejected` 结果，因此产出它的那条规则不在那段文本里。

#### Token 影响

本插件自身没有。被拒绝的调用以一条工具结果取代执行，比它所阻止的输出更短；提示词本身不被这一行触碰。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>


这些限制描述这一行今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **allow 规则在这里授予不了任何东西** —— 本行从不认领 allow，因此只有本插件时规则文件只能限制；授予路径属于 lucky 聊天驱动安装的 answerer 与 dsh 自己的链。
- **`ask` 规则在这里不被执行** —— 只消费 `deny`，因此命中 `ask` 会像任何其他结果一样委派下去，是否出现提示是 dsh 的决定，不是规则文件的决定。
- **内容规则依赖取回的参数** —— 没有匹配 `tool/call` 事件的请求，或 `arguments` 无法解析的请求，会按空调用匹配，于是 bash 前缀规则悄无声息地不匹配，而整工具规则仍然匹配。
- **认领不带原因** —— 拒绝就是那个裸结果，本行自身不记任何日志；某条规则触发过的唯一痕迹是会话日志里 dsh 自己的审批审计记录。
- **只有被询问的才能被拒绝** —— 本行看到的是抵达审批 waterfall 的请求，因此预设从不询问的调用不会在这里被拦。
- **判决不做记忆化** —— 每次请求都重新解析工具参数、重新匹配规则层，这很便宜，但对重复调用会重复同样的工作。
- **模式不在范围内** —— 本行不读 lucky 持久化的权限模式，也不携带预设词汇表；改变"允许什么"是 dsh 的事。
- **匹配语义是间接的** —— 层优先级与内容匹配属于权限模块，因此规则文件的行为可能在本行未被改动的情况下就变了。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是工作上下文，明确不具备权威性 —— 已发布的行为以上文各节及代码为准。`prepend` 标记是全部机制所在，不能去掉：落在一个会认领请求的 answerer 后面，deny 规则就变成了一次弹窗，读起来就像"规则文件被忽略了"。第二条红线是参数路径上的失败即关闭 —— 读不出的会话日志把匹配收窄到整工具规则，任何把它变成掉落到 `next()` 的改动都会悄悄废掉内容规则。第三条是与聊天驱动那个 answerer 的分工：在这里认领 allow 就等于由本行决定一次授予，而那些回合"先停泊再记住"的逻辑属于那个 answerer，两者会用不同的规则回答同一个问题。

</details>
