---
description: "lucky 的规则层，作为 dsh 审批 waterfall 最前面的一个额外 answerer —— deny 规则拒绝、allow 规则免去提问 —— 外加 dsh 自有权限预设之上的引擎中立 preset 接缝，以及把「允许始终」挂到 dsh 自己审批卡片上的浏览器半边，面向 ~/.lucky/permissions.json 的维护者。"
kind: "package-reference"
---

# @lucky/dsh-permissions

[English](README.md) | 中文

## Summary

`@lucky/dsh-permissions` 把 lucky 的权限规则放到 dsh 审批 waterfall 的前面。命中的规则按它被写下的方向认领请求：`behavior: 'deny'` 在任何交互式 answerer 被咨询之前返回 `rejected`，`behavior: 'allow'` 则不再拉起任何审批面、直接返回 `allowed-once` —— 这样的规则来自人类按下的一次「允许始终」，所以 waterfall 放行的永远是那个人已经放行过的东西。其余未成规则的结果 —— 没有匹配、命中 `ask` —— 都调用 `next()`，抵达这次请求原本就会抵达的那条链。规则本身来自 `@lucky/permissions`，它拥有 `~/.lucky/permissions.json`、它的五层以及匹配语义；本插件只贡献接缝、没有自己的词汇表。

同一个包还发布 `ctx.permissions`（`AgentPermissionsService`）—— lucky 控制台读取的引擎中立 preset 接缝。dsh 自己的 `permissionPresets` 服务仍是词汇表与写入路径 —— 进程目录、每会话的 sandbox/approval 旋钮、持久化的 `permission/preset` 记录 —— 这半边只把它们映射到契约上：可选预设表、按"活着的会话 → 持久日志 → 组合默认"解析出的会话预设，以及面板订阅的变更通知。这里不发明任何 preset id 或解析规则。

它的浏览器半边（`client.js`，因为包声明了 `dsh.client` 而被装进 dsh Web 客户端）就是那个判决的第三个入口：dsh 自己的审批卡片。dsh 在这张卡片上没有声明 action 槽 —— 它的槽目录里有 `conversation.plan-review.actions`，审批却没有等价物，两颗按钮是写死的标记、结果词表也是封闭的 —— 因此这半边把一颗按钮追加到卡片已经渲染出的动作行里，用 dsh 自己的按钮类名；点击时先持久化 lucky 审批窗口与 gateway 写下的同一条规则，再按 dsh 自己的允许按钮继续。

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

bundle patch 以指向 `@lucky/dsh-permissions` 的 `lucky-permissions` 行挂载它，且没有任何东西需要配置：模块导出一个名字和一个 `apply` —— 没有 `Config` —— 因为规则住在 lucky 的 store 里、预设词汇表是 dsh 的。dsh 的预设行存在时它发布 `ctx.permissions`；它唯一的路由落在 dsh 自己的 web 服务器上，浏览器半边则由包的 `dsh.client` 条目加载。

### 该行注册了什么

一个监听器，前置于 `approval/request` waterfall：

| 情形 | 该行返回 |
|---|---|
| 匹配到的规则带 `behavior: 'deny'` | `rejected` —— 请求不会抵达任何其他 answerer |
| 匹配到的规则带 `behavior: 'allow'` | `allowed-once` —— 免去提问；写下这条规则的那次判决早已回答过它 |
| 其余一切 —— 没有匹配、命中 `ask` | `next()` —— 由原生链决定 |

`rejected` 是 dsh 封闭审批结果之一，因此一次 deny 会像人类拒绝一样让工具调用定案。`prepend` 是设计而非实现细节：deny 必须在任何本会授予或弹窗的 answerer 之前被认领。权限模式不属于这道闸门 —— 它们在下方的独立服务里，而那个服务只是转发给 dsh 的预设。

### preset 服务

只要 dsh 的 `permissionPresets` 服务存在，该行还会发布 `ctx.permissions`（`AgentPermissionsService`）—— lucky 后端读取 Live2D 会话预设的接缝。预设 id、它们的 sandbox/approval 组合以及写入都是 dsh 的；服务只做映射：

| 方法 | 它回答什么 |
|---|---|
| `catalog()` | dsh 的进程目录，每个可选预设一个 `{id, name, description, sandbox, approval}`（Auto 在其集成存活时包含在内） |
| `presetOf(sessionId)` | 活会话自身的旋钮推导，否则其持久日志里最后一条 `permission/preset` 记录，否则 dsh 配置的默认值 |
| `current(session)` / `set(session, name)` | 转发给 `permissionPresets` |
| `defaultPreset` | dsh 为新会话配置的默认预设 |
| `onChange(listener)` | `permission` 命名空间的设置提交加实时目录变更；返回 disposer |

没有 dsh 预设行的 profile 仍保留规则闸门，只失去 `ctx.permissions`。

### 规则如何抵达判决

审批请求携带工具名、调用 id、一条原因与一个中止信号 —— 但不携带参数，而内容规则需要参数。因此该行按调用 id 从活着的会话里取回原始参数：倒序扫描会话事件，找到 `callId` 匹配的那条 `tool/call`，解析其 `arguments`，拿它去匹配。参数取不回来时匹配在空对象上进行，于是整工具规则仍然把关，而内容规则不会。

### 可观测的成功与失败

没有规则匹配时，可观测的一切都没有变化：请求沿着没有这一行时同样的链继续。命中 deny 时，工具调用以拒绝定案，且永远不会为它显示任何审批面 —— lucky 的窗口或 dsh 的卡片都不会出现。命中 allow 时调用直接执行，同样不显示任何审批面：写下这条规则的人早在很久以前看过它最后一次弹窗，而规则一旦不再匹配，提问就会回来。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释这个判决的两个部件；可观测行为已在[使用本包](#use-this-package)中覆盖。

### 设计理念

- **规则认领的，都是人已经决定过的。** 两个方向都由文件定案，因为一条规则之所以存在，就是有人对它按过「不再询问」—— 在这里、在 lucky 审批窗口里，或在 gateway 聊天里。除此以外没有任何东西会写 allow 规则，因此 waterfall 永远不会放行一件没人放行过的事。
- **接缝是 dsh 的。** 监听器是 dsh 自己 waterfall 上的一个普通 answerer，注册在组合层、紧邻预设那一行；浏览器半边则走 dsh 自己的 `dsh.client` 条目。这里没有任何东西分叉审批流水线，请求自身的派发、作用域与审计仍归 dsh。
- **规则词汇表是 lucky 模块的。** 层序、解法与内容匹配都在本行所调用的权限模块里；本行只问一条规则指向哪边，并据此行动。
- **dsh 卡片仍由它自己判决。** 多出来的按钮从不替 dsh 作答：它先写下规则，再按下 dsh 自己的允许按钮，于是授予仍是那张卡片自己的 `allowed-once`，两者不会各说各话。
- **preset 接缝是委派。** `AgentPermissionsService` 不携带任何预设词汇表：id、组合与写入都是 dsh 的。它仅有的自身逻辑是解析顺序（活会话 → 持久日志 → 默认）以及面板订阅的两个变更来源。
- **构造上无状态。** 没有缓存、请求之间不留状态 —— 规则层在每次判决时从它们的 store 读取，预设答案每次调用都来自 dsh 的活服务，因此手改过的权限文件或一次预设翻转无需重启即可生效。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 前置的 answerer、从会话日志取回工具参数、`ctx.permissions` 预设接缝，以及写规则的路由（`POST /lucky/approval-remember`） |
| [`client.js`](client.js) | dsh Web 客户端半边：找到 dsh 的审批卡片、用 dsh 自己的类名追加「允许始终」按钮、上报请求事实、按下 dsh 的允许按钮 |

### 一个判决，三个入口，同一条规则

判决之所以存在三份，是因为审批面有三处：lucky 的系统审批窗口（`allowed-always`）、gateway 的聊天选项、以及 dsh 自己的卡片。三者最后都落到同一个 `rememberApproval` 调用，所以在哪个界面回答对持久化的内容没有影响 —— 而其中任何一处写下的规则，在所有地方都免去提问，包括 dsh 自己的 UI 驱动的回合。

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

- **allow 规则被当作已写下的授予** —— 命中 allow 时本行不再追问，因此手改出来的一行就是一份长期授予；撤销它只能靠删掉那一行。
- **dsh 卡片上的按钮是标记层面的** —— dsh 没有为审批卡片声明 action 槽（它给 plan-review 留了 `conversation.plan-review.actions`，审批没有等价物），因此浏览器半边把按钮追加到已渲染的动作行，并从 dsh 自己发布的待处理交互快照里读取请求。它钉在 dsh 卡片的结构上（`data-approval-key` 根、作为卡片最后一个元素的动作行、允许按钮的类名）；dsh 改版重塑卡片时，按钮会不再出现，而不会出错。
- **`ask` 规则在这里不被执行** —— 命中 `ask` 会像任何其他结果一样委派下去，是否出现提示是 dsh 的决定，不是规则文件的决定。
- **内容规则依赖取回的参数** —— 没有匹配 `tool/call` 事件的请求，或 `arguments` 无法解析的请求，会按空调用匹配，于是 bash 前缀规则悄无声息地不匹配，而整工具规则仍然匹配。
- **认领不带原因** —— 拒绝就是那个裸结果，本行自身不记任何日志；某条规则触发过的唯一痕迹是会话日志里 dsh 自己的审批审计记录。
- **只有被询问的才能被拒绝** —— 本行看到的是抵达审批 waterfall 的请求，因此预设从不询问的调用不会在这里被拦。
- **判决不做记忆化** —— 每次请求都重新解析工具参数、重新匹配规则层，这很便宜，但对重复调用会重复同样的工作。
- **preset 接缝是转发** —— `ctx.permissions` 只公布和切换 dsh `permissionPresets` 服务携带的东西。进程没有活着的会话从其持久日志解析，`custom` 只被报告、永远不是切换目标。
- **匹配语义是间接的** —— 层优先级与内容匹配属于权限模块，因此规则文件的行为可能在本行未被改动的情况下就变了。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是工作上下文，明确不具备权威性 —— 已发布的行为以上文各节及代码为准。`prepend` 标记是全部机制所在，不能去掉：落在一个会认领请求的 answerer 后面，deny 规则就变成了一次弹窗，读起来就像"规则文件被忽略了"。第二条红线是参数路径上的失败即关闭 —— 读不出的会话日志把匹配收窄到整工具规则，任何把它变成掉落到 `next()` 的改动都会悄悄废掉内容规则。第三条是两个方向只读同一份规则文件、别的什么都不读：认领 allow 的存在意义是让「不再询问」在每个界面都成立，而浏览器半边绝不能替 dsh 作答（它只写规则，然后按 dsh 自己的按钮），否则一条规则可能放行 dsh 预设本要拒绝的调用。第四条是路由的信任边界 —— 它在 dsh 自己的 web 服务器上、按拿到的工具名写一条 allow 规则，与控制台权限路由同一姿态；在那里加调用方校验属于新机制。第五条是这颗按钮正本清源属于上游：该改的是 dsh 自己的槽契约（它已经有 `conversation.plan-review.actions`），一旦审批也有了 actions 槽，这半边就该改成注册进去，而不是伸进 dsh 的标记里。第六条是 `ctx.permissions` 必须保持委派 —— 在这里发明 id、组合或解析规则，就是在 dsh 的词汇表旁再造一套，控制台的快照将不再与 composer 一致。

</details>
