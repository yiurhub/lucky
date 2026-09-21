---
description: "lucky 进程内的事件总线：后端、插件与面向客户端的 WebSocket 桥用于宣告状态变化的具名事件。"
kind: "package-reference"
---

# @lucky/events

[English](README.md) | 中文

## 概述

`@lucky/events` 是每个 lucky 模块宣告状态变化、以及 WebSocket 桥订阅的唯一总线。它是一个 Node `EventEmitter` 加两处扩展：能看到全部事件的 `onAny` 订阅，以及固定的 `EVENTS` 映射，让每个事件名只有一种拼法。触发用 `dispatch`，监听用 `bus`；有载荷的事件，其载荷形状写在名字旁边的注释里。它不携带领域逻辑也不存储任何东西——错过事件的订阅者就是错过了，而事件真正有意思的内容（会话的消息、工具的输出）始终位于事件所指的那个存储里。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

```ts
import { dispatch, EVENTS, bus } from '@lucky/events';

dispatch(EVENTS.CONFIG_CHANGED);                       // 生产者：名字取自映射，绝不写字面量

const off = bus.on(EVENTS.AGENT_DONE, (payload) => { /* … */ });
const offAny = bus.onAny((event, payload) => console.log(event));  // 用单个订阅者看全部事件
off(); offAny();
```

### 何时选择它

当某处的变化必须引发进程另一处的动作时使用它——渲染器需要重新拉取的设置开关、刚结束的后台任务、挂起的审批。不要把它当作请求/响应通道或工作队列：它没有回复、没有重试，除了"监听器在发射方从 `super.emit` 返回之后运行"之外也没有顺序保证。跨进程边界的信号属于 HTTP API。

### @lucky/events 提供什么

- **`EVENTS`**——具名事件，每个都在源码中紧随其名注明了载荷。
- **`dispatch(event, payload?)`**——唯一的发射入口。
- **`bus`**——共享发射器；来自 `EventEmitter` 的 `on`/`once`/`off`，外加 `onAny(fn)`（返回取消订阅函数）与 `offAny(fn)`。
- **`EventName`** 与 **`CompactionDonePayload`**——事件名联合类型，以及唯一被建模的载荷类型。

### 事件清单

| 常量 | 名称 | 含义 |
|---|---|---|
| `CRON_TRIGGERED` | `cron:triggered` | 一个 cron 任务触发，其回合即将开始 |
| `SKILL_SUGGEST` | `skill:suggest` | 一次 cron 运行产出了技能建议 |
| `BG_TASK_DONE` | `bg:task:done` | 一个后台 bash 任务落定 |
| `BG_TASK_OUTPUT` | `bg:task:output` | 后台 bash 任务的流式输出片段 |
| `AGENT_DONE` | `agent:done` | 一次后台 agent 运行落定 |
| `AGENT_PROGRESS` | `agent:progress` | 后台 agent 的周期性进度摘要 |
| `APPROVAL_PENDING` | `approval:pending` | 某个回合停在审批上，且没有活跃聊天流可承载 |
| `APPROVAL_SETTLED` | `approval:settled` | 停驻的审批或提问已从任一渠道落定 |
| `SKILL_INSTALL_PROGRESS` | `skill:install:progress` | 技能安装进度 |
| `COMPACTION_DONE` | `compaction:done` | 一次压缩重写了检查点 |
| `TOOL_ENABLED_CHANGED` | `tool:enabled-changed` | 某工具的启用状态被切换 |
| `SKILL_ENABLED_CHANGED` | `skill:enabled-changed` | 某技能的启用状态被切换 |
| `MCP_ENABLED_CHANGED` | `mcp:enabled-changed` | 某 MCP server 的启用状态被切换 |
| `SESSION_META_CHANGED` | `session:meta-changed` | 某会话的模型/effort 绑定变化 |
| `SESSION_ADDED` | `session:added` | 会话加入列表（载荷中不含 sessionId） |
| `SESSION_REMOVED` | `session:removed` | 会话离开列表（载荷中不含 sessionId） |
| `CONFIG_CHANGED` | `config:changed` | 磁盘上的 `config.json` 变化 |
| `PERSONAS_CHANGED` | `personas:changed` | 磁盘上的人格被新增、编辑或删除 |
| `USAGE_RECORDED` | `usage:recorded` | 写入了一行用量记录 |
| `PERMISSION_MODE_CHANGED` | `permission:mode-changed` | dsh 的权限默认预设变化 |

### 可观察的成功与失败

`dispatch` 无返回值且总是成功——没有监听器的事件就是被丢弃了。`onAny` 内抛错的监听器会被吞掉，其余 `onAny` 监听器继续运行；具名监听器抛错则会从 `emit` 传播出去，因此一个粗心的订阅者可以让生产者出故障。两个会话生命周期事件刻意不携带会话 id：WebSocket 桥按会话为每个客户端过滤事件，而每个列表消费者无论如何都必须重新读取。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中完整覆盖；本节说明它们是如何产生的。

### 设计理念

两个决定，都关乎可达性。第一，**所有东西共用同一个总线实例**，包括插件的那份模块拷贝——总线被放在 `Symbol.for('lucky.eventBus')` 全局量上，与 dsh 宿主使用同一套跨构建技巧，因为加载进 dsh 树的插件可能解析到本包的另一份拷贝，而在那里触发的事件仍须到达源码侧订阅者。第二，**`onAny` 在具名监听器之后**：`emit` 先调 `super.emit`，然后才扇出到通配订阅者，因此具名处理器先于任何观察者看到事件。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `BusWithAny` 发射器、共享实例桥、`EVENTS`、`EventName`、`CompactionDonePayload` 与 `dispatch` |
| — | 未发布运行时不变式伴生模块；总线是纯进程内发射器，没有持久化状态可供交叉核对。 |

### 发射顺序与全局实例

`emit` 返回具名监听器的返回值，随后按插入顺序遍历 `onAny` 集合，每次调用都被包裹，因此单个失败无法阻止其余调用。`sharedBus` 在全局符号上惰性创建实例并复用已存在的那一个，因此同一进程中的两份模块拷贝共用一条总线；`setMaxListeners(50)` 容纳了许多地方同时订阅的场景。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [util/ 家族](../README.zh.md)——本领域中的三个库包。
- [util core 包](../core/README.zh.md)——另一组跨领域辅助函数，包含这些事件通常经由其记录日志的日志器。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词表层。总线不承载面向模型的内容；与对话相关的事件通过对其采取行动的系统到达模型。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了总线何时不适合使用、或需要额外运维注意。它们是当前的包约束，不是任务清单。

- **载荷没有类型**——只有 `compaction:done` 有声明类型；其他事件的载荷在监听器处都是 `unknown`，形状只写在注释里。生产者与消费者可以彼此漂移而不产生任何编译错误。
- **不存储也不重放**——没有历史、没有迟到订阅者的追赶、没有跨重启的持久化；在事件之后才挂上的订阅者永远错过了它。
- **投递是同步的，跨生产者无序**——监听器顺序即订阅顺序，缓慢的监听器会拖慢生产者自身的调用；没有队列也没有背压。
- **具名监听器抛错会传播**——只有 `onAny` 的失败被隔离，因此一个粗心的 `bus.on` 订阅者可以弄坏发射它的生产者。
- **总线是裸导出的**—— `bus.emit` 是公开的，生产者可以绕过 `dispatch` 及其名字查找；把所有名字收进 `EVENTS` 只是约定，不是强制规则。
- **每个订阅者自己负责退订**——模块不保存注册表，因此生命周期长于其组件的监听器会在整个进程期间泄漏。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

`Symbol.for` 实例是关键所在：lucky 在 tsx 下从源码加载本模块，而 dsh 插件 import 的是构建产物，若没有这个全局量，插件触发的事件（cron 结果、技能建议）将只在开发环境中对源码侧的 WebSocket 桥不可见——正是那种会一路发布出去的 bug。新增事件时，请在常量旁写下载荷注释；那条注释是监听器唯一拥有的契约。

</details>
