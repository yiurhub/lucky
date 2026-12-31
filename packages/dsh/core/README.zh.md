---
description: "lucky 的嵌入式 dsh 运行时：在进程内启动并监督用户自己的 dsh web profile、在 dsh 的 agent 层上驱动回合，并提供文件系统与凭据接缝——供后端与插件作者阅读。"
kind: "package-reference"
---

# @lucky/dsh-core

[English](README.md) | 中文

## 概要

用本包把 dsh 托管在 lucky 后端进程内。`startDshHost()` 通过官方启动器启动用户自己的 dsh web profile，并以 `plugins/lucky-bundle/cordis.patch.yml` 作为 `--patch` 覆盖层——磁盘上从不存在 lucky 的 profile 层——然后交回一个活的 cordis `Context`；`invoke()` 在该树的原生 agent 层上驱动一个回合；`read.ts` 把 dsh 会话日志折回客户端所需的消息形态；`fs.ts` 与 `credentials.ts` 是工具层与设置层写入所用的接缝。同一个模块还负责监督这棵树，因为树内没有任何东西能观察树本身。本包不含 HTTP 路由、不含工具声明、不含提示词段落：RPC 处理器调用它，工具是 dsh 插件。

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

host 由 `@lucky/bootstrap` 的 `agent` 阶段启动一次，其后所有消费方都只是读取它。

### 何时选择

当你需要活的 dsh context、一个回合，或一条覆盖 dsh 自身服务的接缝时使用。不要启动第二个 host，也不要自行触碰 `$DSH_HOME`：本包拥有唯一的启动路径、唯一的监督策略，以及唯一一处会在两棵树之间丢弃 dsh 侧缓存的地方。只需要知道树是否在跑的消费方，应读 `isDshHostReady()` 而不是等一个 context。

### dsh-core 提供什么

- **Host 生命周期。** `startDshHost()`（幂等——重复调用共享同一个 promise）、`stopDshHost()`、`restartDshHost()`、`getDshContext()`、`isDshHostReady()`、`getDshHostState()`，以及 `setDshBootHook(fn)`——用于注册重启后必须重跑的启动后安装。
- **回合。** `invoke(prompt, opts)` 返回助手文本，或返回一串 wire 帧的 `AsyncGenerator<IResponseMessage>`。`opts` 承载 `sessionId`、`streaming`、`unattended`、`chat`、`awaitParks`、`signal`、`system`、`images` / `files`、`cwd`，以及供已暂停回合使用的 `resume` / `continue` 裁定对。其余接口为 `ensureDshAgent()`、`disposeDshTwin()` / `disposeDshTwinAwaited()`、`resolvePark()`、`isChatDrivenSession()`、`getDshSession()`、`attachWorkspace()` 与 `resetDshRuntimeState()`。
- **网关桥。** `provideGatewayBridge(ctx)` 发布 `agentBridge`，网关插件按平台消息解析：会话创建/绑定走引擎、回合走 `invoke`、活跃度走 `ctx.sessionQuery`、回复经 `dshSurfaceMessages()` / `dshTranscriptMessages()` 落定。它是 `GatewayHostPort` 的 dsh 实现，由 `@lucky/dsh-gateway` 插件在 apply 时调用。
- **会话读取。** `loadDshSurface()`、`loadDshRawLog()`、`dshSessionLog()`、`dshSessionViews()`、`dshSurfaceMessages()`、`dshTranscriptMessages()`、`dshTrajectoryKinds()`、`dshFirstUserPrompt()`、`dshLogVersion()` 与 `invalidateDshReads()`。
- **文件系统接缝。** 工具层用的 `readFile()` / `writeFile()` / `getFileSize()`（读取窗口、token 上限、二进制拒绝、CRLF 安全行编辑、unified diff），加上原始接缝原语 `seamResolve`、`seamStat`、`seamReadBytesAt`、`seamReadTextAt`、`seamWrite`、`seamEditGuard`、`seamWriteGuarded`、`hasFsSeam()`，以及 `SeamFsError` / `seamErrorCode()` 错误分类。
- **凭据。** `setStoredCredential()` 与 `describeStoredCredential()` 作用于 host 的凭据存储——配置里只保留引用名。
- **Agent 层更新。** `updates.ts` 为 dsh 实现 `AgentUpdateProvider`：`check` 读取 `@deepseek-ai/dsh` 的 npm 发布线（区分 channel），`prepare` 解析配置的 npm registry（环境变量，其次 `.npmrc`），按目标版本依赖图收集 `@deepseek-ai` 包（含新版本新增的包），以有界并发与瞬断重试下载，通过 `onProgress` 上报逐包进度并暂存到 `~/.lucky/agent-updates/dsh/<version>/node_modules`，`apply` 通过 `active.json` 激活。后端 `--import` 预加载（`apps/cli/src/agent-overlay.ts`）让更新的暂存 `@deepseek-ai/*` 包先于内置闭包解析，overlay 内其它裸依赖回退到内置闭包解析以保持共享模块单例；过期的 overlay 会被忽略。
- **命令头。** `cli-head.ts` 以 `lucky` 之名运行 dsh 自己的 `runCli`（`@deepseek-ai/dsh/lib/bin.js`），通过 `resolvedProfile` 传入应用自有 profile（`loadProfile('lucky', name, appPackageJson())`，带 `--from-default-profile` 时先走 dsh 的 `initializeProfileFromDefault` 重置），使行从 lucky 已安装的闭包解析；`lucky -V/--version` 仍输出 lucky 的包版本。
- **一个 ctx 服务，挂在被启动的树上。** `dshSupervisor`（`{ restart(), state() }`），使该树上的其他插件行无需导入本包即可请求重启。

### 可观察的成功与失败

启动是响亮的。profile 加载失败、`webServer` 始终没有分配端口，或启动钩子抛错，都会让 `startDshHost()` reject，进而清空 `cachedHost` 并使 `isDshHostReady()` 为 false；`@lucky/bootstrap` 把它转成进程退出。启动之前，若 `$DSH_HOME/profiles/node_modules.lock` 中记录的 pid 已不存在，该锁会被移除——dsh 把孤儿恢复视为运维动作，被杀的持有者会让之后每次启动都超时。

启动之后，存活检测是每 5 s 对 host 自己的端口做一次 TCP 连接。连续三次未命中即请求重启；重启会 dispose 该树、丢弃 lucky 的 dsh 侧缓存（`resetDshRuntimeState()`）并再次启动，然后重跑启动钩子。成功的启动会清零未命中与尝试计数并递增 `generation`。三次重启都失败后，watchdog 收手：置 `armed` 为 false 并记日志，让 host 停在关闭状态而 lucky 继续服务——`dsh.info`（RPC）会报告这一点，显式重启则重置预算。

对调用方而言，host 关闭是一个正常且有上报的状态：`getDshContext()` 抛 `dsh host not started — call startDshHost() first`，`ensureDshAgent()` 返回 `null`，`invoke()` 抛 `dsh host not started`。

## 理解实现

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计理念

三个决定塑造了本包。第一，host 通过 dsh 自己的启动器（`runProfile`，`dsh` 二进制本身启动的那个模块）抵达，而不是 lucky 侧的启动，lucky 的组合行以官方 `--patch` 覆盖层形式到来——于是 dsh 的 profile 模型、模块 heal 与补丁语义全部保持上游所有。第二，启动出的 context 与监督计数器挂在 `Symbol.for` 全局上：后端两次加载本模块（tsx 下的源码，以及插件侧构建出的 lib），两个实例必须对“哪棵树在跑”达成一致。第三，模块监督自己的树，因为 cordis effect 会在根发出那记本应报告自身销毁的状态变更之前被注销——树内的监听器永远观察不到树的死亡。

回合是原生驱动的：lucky 没有自己的循环。`invoke()` 通过 `ctx.agents` 解析会话、经附件存储接纳图片与文件、把以 `/` 开头的行交给 dsh 命令注册表（一次不开启回合的模型外执行），然后 steer 或 followup。chat RPC 所发布的 wire 帧是推导出来的，不是发出来的——`installFirehose` 从 `session/event` 取已定帧、从 `agent/assistant-stream` 取实时增量。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/host.ts`](src/host.ts) | 启动、监督与 `Symbol.for` 运行时全局：`startDshHost`、`stopDshHost`、`restartDshHost`、孤儿 heal 锁恢复、启动钩子，以及 `dshSupervisor` 的 provide |
| [`src/cli-head.ts`](src/cli-head.ts) | dsh 命令头：`launcherProfile` 扫描启动器 flag 区域定位 profile 锚点，`runHead` 把调用连同惰性 `resolvedProfile` 交给 dsh 的 `runCli` |
| [`tests/cli-head.spec.ts`](tests/cli-head.spec.ts) | 针对启动器 profile 扫描的 vitest 测试 |
| [`src/watchdog.ts`](src/watchdog.ts) | 只有存活策略——探测节奏、未命中阈值、重启预算，以及纯粹的 `probeStep()` 状态转移 |
| [`tests/watchdog.spec.ts`](tests/watchdog.spec.ts) | 针对收手规则的 vitest 测试（`pnpm test`） |
| [`src/loop.ts`](src/loop.ts) | 回合驱动：agent 建立、firehose 监听、answerer 瀑布、`invoke`、park，以及按会话的运行时映射 |
| [`src/read.ts`](src/read.ts) | dsh 日志 → 读模型的各种折叠（surface、transcript、trajectory 类型计数）与调用方用来做缓存键的变化信号 |
| [`src/fs.ts`](src/fs.ts) | `ctx.fs` 接缝与面向模型的读写呈现，无 host 时退化为直接的 `node:fs` 路径 |
| [`src/credentials.ts`](src/credentials.ts) | 凭据接缝的读写，含 Windows 重命名竞争的有限重试 |

### 启动、身份与鉴权 URL

启动会先把 lucky 自身的包闭包 heal 进共享的 profile fallback，再调用 `runProfile`，使解析 `@lucky/*` 的覆盖层行能找到它们；dsh 侧由 `runProfile` 自行 heal。补丁路径从 app 包向上最多走四层去找 `plugins/lucky-bundle/cordis.patch.yml`——开发期是工作区根，打包后的后端是 app 目录本身。不传 `--port`，由 dsh web 自身的默认值决定，因此 host 在多次重启之间保持稳定端口。

`up` 在树的 context 可用、运行时已发布时即为真；`state.ready` 是更窄的事实，只在启动钩子跑完后置位。这一区分很关键：启动后安装通过 `getDshContext()` 解析 host，若它们去等 ready 标志，就会让启动与自身死锁。带 token 的 `authUrl` 每次启动都重新签发（走 host 的 `connection` 服务）——重启后的树会回应一个新的 URL，跟随 `generation` 的界面会重新加载到它上面。

### 回合的 park 归属

park 按回合而非按会话归属。`installAnswerers` 把审批 answerer 与提问 answerer 前插到 dsh 的瀑布上；两者都先检查该会话**当前**回合是否由 lucky 的交互式聊天界面驱动。若是，请求就停在（park）前端的裁定上，帧里原样带走 dsh 的事实；若不是，answerer 调用 `next()`，回合保留 dsh 自己的链条（内联卡片、组合的规则 answerer）。归属在 `turn/end` 时丢弃，因此同一个会话可以逐回合地在两种界面之间切换。无人值守的驱动从不 park——它们在建立会话时就把审批策略设为 `never`。

lucky 的允许/拒绝规则位于该守卫之下、park 之上：拒绝规则直接拒绝而不弹窗，允许规则（由此前的「允许始终」裁定写入）直接放行而不弹窗，而一次会话级的接受会持久化规则，供下一次匹配的调用命中。

### 文件系统接缝

每次写入都经过 dsh 的 intent 瀑布与观察策略，观察主体是该会话的 dsh 孪生会话——因此同一会话的 lucky 驱动回合与 dsh 原生回合共享同一份已观察状态映射，读写前先读与陈旧版本守卫在两边含义一致。读取则留在 lucky 侧：原始字节由 provider 返回，解码、二进制拒绝与读取窗口都在这里施加。host 未启动时模块退化为直接的 `node:fs` 路径，并在每个进程内只记一次日志，这正是不带 host 的命令模式仍可用的原因。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [dsh/ 域 README](../README.md)——本包即是该家族的全部。
- [@lucky/bootstrap](../../boot/bootstrap/README.md)——调用 `setDshBootHook` 与 `startDshHost` 的 `agent` 阶段。
- [@lucky/api-server](../../api/server/README.md)——消费该 host、回合与会话读取的 provider 服务。
- [@lucky/agent](../../core/agent/src/index.ts)——为面向 agent 的 RPC 处理器再导出 `invoke` 与注册表的兼容 barrel。
- [lucky-bundle 补丁清单](../../../plugins/lucky-bundle/cordis.patch.yml)——本 host 启动时所用的组合行。
- dsh 源码（`node_modules` 下的 `@deepseek-ai/dsh-*`）——本包消费的每条接缝的真源。

-----

<a id="model-experience"></a>
## 模型体验

间接相关：本包驱动每一次模型调用，并推导客户端渲染所需的帧，但它自身不贡献提示词段落、工具或目录行。一个回合看到的提示词由 host 组合出的树（persona、knowledge、memory、skill 各行）加上 dsh 自己的工具目录共同组装。

#### KV Cache 影响

无直接影响。回合只是向会话既有日志追加一条用户消息，因此 provider 缓存的 prefix 正是上一回合留下的那一段。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **重启是全有或全无**——一次重启会 dispose 整棵树并重跑启动钩子；无法只重载某一行，且所有 dsh 侧的 lucky 缓存随之丢弃。
- **存活检测就是一次端口探测**——watchdog 只信任对 web 服务端口的 TCP 连接，因此 fiber 卡死但 socket 仍能接受的树会被判为存活；不读 dsh 内部状态就观察不到更细的信息。
- **收手后直到被再次请求为止都是终局**——第三次重启失败后 watchdog 收手，没有任何东西会重试；只有 `restartDshHost()`（`dsh.restart` RPC、服务或控制台）能把预算放回去。
- **`generation` 是进程内的**——它统计的是同一个后端进程内的启动次数，因此跨后端重启缓存帧的客户端无法区分新进程的第一棵树与旧进程的树。
- **补丁覆盖层必须能被找到**——向上查找以 app 包之上四层为界；更深的布局会在启动时抛错，而不是惰性组装组合行。
- **两个启动入口，一个 host**——`startDshHost()` 在每个进程内幂等，但第二个 lucky 进程面对同一个 `$DSH_HOME` 会启动自己的树；profile 锁与 heal 是共享的，host 不是。
- **只有聊天驱动的回合会把 park 送到窗口**——由 dsh 自身 UI 驱动的回合或无人值守回合会刻意保留 dsh 的 answerer 链条，因此期望所有审批都出现在自己窗口里的前端会漏掉那些。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

双重加载（`Symbol.for`）的安排是最容易让新维护者意外的地方：加到 `host.ts` 或 `loop.ts` 上、却**没有**放进该全局的模块级状态，会在源码加载副本与构建 lib 副本之间静默不一致，表现为某个检查经插件驱动时静默失效。supervisor 驱动的重启会 dispose 整棵树，而不是只重跑启动钩子：半销毁的树不是 dsh 内部任何东西能干净上报的状态。

</details>
