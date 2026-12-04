---
description: "lucky 后端的进程启动：serve 路径与 HTTP 服务共用的唯一初始化入口、分阶段热加载驱动、mtime 读取缓存与持久化的 agent 定义表。"
kind: "package-reference"
---

# @lucky/bootstrap

[English](README.md) | 中文

## 概要

使用本包可启动 lucky 后端进程，并获得其他后端包共同依赖的进程级状态：启动状态机、读取缓存与持久化的 agent 定义表。`initCoreServices()` 是 `apps/server/src/index.ts` 与 HTTP 服务共用的唯一入口——它安装进程日志 sink，跑一次同步初始化，然后注册热加载阶段（`live2d`、`knowledge`、`skills`、`agent`、`plugins`）并立即触发，使 HTTP 监听可以在任何阶段结束之前先绑定端口。`agent` 阶段是承重的一环，它失败即进程退出。本包还持有读密集型路由包裹其 loader 的 mtime 缓存。本包不含 agent 循环、不含路由、不发模型调用：那些都在它所驱动的能力包中。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在进程入口调用一次 `initCoreServices()`。此后的一切要么是对状态机的读取，要么是对总线的订阅；下面的阶段自行推进。

### 何时选择

当你就是进程入口，或需要这几份进程级状态之一（启动状态、读取缓存、持久化的 agent 定义）时使用本包。不要在其旁边另加入口专属的初始化：两个入口调用同一个 `initCoreServices()`，多一条初始化路径正是阶段列表在同一进程内跑两遍的成因。只需要一次缓存读取或一个事件名的包，应导入它需要的子路径，而不是从启动入口下手。

### @lucky/bootstrap 提供什么

- **唯一初始化入口。** `initCoreServices()` 安装进程日志 sink 并 await `setup()`；`setup()` 先 await `initOnce()` 与持久化 agent 的重新挂载，随后注册全部阶段并触发它们，自身不等待它们完成即返回。
- **启动状态机。** `getBootState()` / `onBootState(fn)` 暴露 `{ status, startedAt, finishedAt, phases, message }`；`registerPhase` / `markPhaseRunning` / `markPhaseReady` / `markPhaseFailed` 驱动它；`awaitAllPhases(timeoutMs = 60_000)` 阻塞至无阶段处于 `pending`。`tryClaimCore()` 是幂等闩锁，`isCoreInitialised()` 是它的读侧。
- **一次性初始化。** `initOnce()`（受闩锁保护，已被其他调用方执行时返回 `false`）先加载 `~/.lucky/.env` 再加载配置，好让 `${VAR}` 引用得以展开；随后加载并校验 `config.json`、初始化权限存储、hydrate 持久化的模式，并翻转 loaded 闸门。`initAndWait()` 在它之后执行 `awaitAllPhases()`，返回 `0` 或 `1` 供 CLI 传给 `process.exit()`。
- **读取缓存。** `cachedJson(key, file, loader)`、`cachedByMtimes(key, files, loader)`、`cachedJsonString(key, files, loader)`（预先序列化，路由因此可以 `c.body(str, …)`，省掉 Hono 每次响应的 `JSON.stringify`）、用于自身携带变更信号的键的 `cachedByKey(key, loader)`，以及 `invalidate(key)` 与 `clearCache()`。
- **持久化 agent 存储。** `AgentDef`、`listAgentDefs()`（按目录 mtime 记忆）、`hydrateAgentFromDef()`、`writeAgent()`、`deleteAgentFile()`、`invalidateAgentStore()`、`markLoaded()` / `isLoaded()`。

### 可观察的成功与失败

HTTP 监听会先绑定并打印 ready 行，此时各阶段仍在推进；当最后一个阶段离开 `pending`，启动状态翻为 `ready`。`agent` 阶段是所有“软失败”规则的例外：启动失败会标记启动失败、记录日志，并在 100 ms 后退出进程（没有降级模式——没有 host 就没有工具、没有 provider、没有回合）。`live2d`、`knowledge`、`skills`、`plugins` 失败只记一条警告并把该阶段标记为失败，进程继续服务。

`initOnce()` 是幂等的：第一个调用方胜出，后续调用方得到 `false`。`cachedByMtimes` 把全零 mtime 行（文件尚不存在）视为无条件未命中，好让第一次写入落盘；而 `2_000` ms 的 TTL 为每个按 mtime 索引的条目兜底（`cachedByKey` 除外——它的键本身就是变更信号），因此 mtime 信号漏掉的变化（原地重写、SQLite WAL checkpoint 未触及主 `.db` 的 mtime）也会在约两秒内被重新读取。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计理念

有两样东西是刻意做成进程全局的，也正是本包存在的理由：启动状态（一个状态机、一个闩锁、可观察）与总线（一个 emitter，所有生产者都走 `dispatch`）。其余一切皆为一个阶段——一段具名的异步预热工作，其失败策略在注册时选定，而非在阶段内部决定。

阶段在任何阶段被触发之前就先注册完毕，因此等待整组阶段的消费方在首帧即可看到完整列表。每个阶段经一层包装器即发即忘地运行：标记 running，随后 ready 或 failed；没有任何人 await 它们，这正是 socket 得以先绑定的原因。第三个独立的观察者订阅状态机，在所有阶段结束后把启动翻为 ready。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `initCoreServices()`——进程日志 sink 加 `setup()`，并再导出状态机 |
| [`src/setup.ts`](src/setup.ts) | 阶段列表、即发即忘的驱动、ready 观察者、持久化 agent 重挂载，以及 dsh 启动钩子（`bootDshRuntime`） |
| [`src/init.ts`](src/init.ts) | `initOnce()`（dotenv → 配置 → 权限 → 模式 → loaded 闸门）与 `initAndWait()` |
| [`src/state.ts`](src/state.ts) | 启动状态机：`BootState`、阶段记录、各 mark、core 闩锁、`awaitAllPhases()` |
| [`src/cache.ts`](src/cache.ts) | mtime 驱动的 LRU（256 条，2 s TTL 下限）与四个 loader 包装 |
| [`src/agent-store.ts`](src/agent-store.ts) | `~/.lucky/agents/<name>.json`——读取、写入、删除，以及旧字段向 session 门面的 hydrate |

### dsh 启动钩子

`setup()` 不把启动后的接线写死在阶段里。它把 `bootDshRuntime` 注册为 host 的启动钩子，然后启动 host，于是 supervisor 在重启后会重跑同一套接线：默认的 `main` 会话、provider 存储桥、已退役 effort 域的一次性迁移、gateway 插件按平台消息解析的 `luckyAgentBridge`，以及外部 MCP 工具加载。钩子以 MCP 加载收尾，因为它负责填充第一回合要绑定的 `ctx.tools`。

### 缓存的失效信号

`cachedByMtimes` 对每个被 key 的文件做 stat，并把 mtime 行与缓存行比较：相同即命中，其余情况——行不同、全零行、TTL 过期——一律重跑 loader。TTL 是下限而非主信号：mtime 有效时提供亚 100 ms 的失效速度，TTL 则保证一次漏掉的 mtime 不会把某个条目永久冻住。

### 跨构建身份的总线

总线在 `@lucky/events`，不在这里：同一个模块会被不止一个构建加载（后端在 tsx 下从源码加载，插件从各自构建出的 lib 加载），因此实例挂在 `Symbol.for('lucky.eventBus')` 上而不是模块作用域里——插件触发的 `skill:suggest` 才能在开发期与打包安装中一样抵达源码侧的 WebSocket 订阅者。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [boot/ 域 README](../README.md)——启动 dsh profile 而非 lucky 自身服务的命令头。
- [@lucky/boot-cli](../cli/README.md)——`lucky` 启动器：该路径不启动任何 lucky 服务，因此这里的一切都不参与。
- [@lucky/dsh-core](../../dsh/core/README.md)——`agent` 阶段所启动并监督的 host。
- [@lucky/api-server](../../api/server/README.md)——调用 `initCoreServices()` 并在读处理器中包裹本缓存的 HTTP 服务。
- [@lucky/events](../../util/events/src/index.ts)——WebSocket 桥订阅的同一个总线模块。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词接口。dsh 启动钩子会安装一个回合所需的会话/provider/gateway 接线，但它自身不贡献任何提示词段落、工具或消息。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **各阶段即发即忘**——除通过状态机上的 `awaitAllPhases()` 之外，没有消费方能等待“进程已预热”；而一个软失败的阶段会留下一个仍在服务、但只部分预热的运行时。
- **失败策略按阶段写死**——`agent` 阶段退出、其余阶段警告；没有第三种策略，也没有按阶段重试。
- **缓存是进程内、按路径 mtime 索引的**——同用一个 `~/.lucky` 的两个进程不会互相失效，2 s 的 TTL 是漏掉的 mtime 能服务陈旧数据的唯一上界。
- **状态机不留历史**——`getBootState()` 返回活动对象，因此阶段结束后才到达的订阅者只能看到最终状态，永远看不到转换过程。
- **barrel 是唯一不走子路径的入口**——`src/index.ts` 导出 `initCoreServices()` 与状态机的各标记；缓存、agent 存储与阶段驱动都经子路径抵达（`@lucky/bootstrap/cache.js`、`@lucky/bootstrap/agent-store.js`）。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

阶段列表是这里唯一会随能力包落地而变化的东西：新的预热应加入 `setup.ts` 的 `phases` 数组，同步注册，并刻意选定其失败策略。

</details>
