---
description: "lucky 后端的 HTTP 服务：14521 端口上的纯 node:http 监听器，承载 provider 层方法 RPC（POST /api/:namespace/:method）、剩余的静态/媒体/webhook/health 路由与 /ws WebSocket 桥。"
kind: "package-reference"
---

# @lucky/api-server

[English](README.md) | 中文

## 概要

用本包提供 lucky 的 HTTP API。`serve()` 在 14521 端口（以及 web head 上 web 应用自己的端口）绑定纯 `node:http` 监听器，运行同一条请求管线——CORS 响应头、web head 浏览器认证、`withSlot` 准入信号量与慢请求日志——然后分派两个面：provider 层方法 RPC（`POST /api/:namespace/:method`，dsh 的 Typert wire 信封，处理器在 `src/rpc/`），以及仍留在 HTTP 上的传输路由（health、媒体字节、客户端插件 bundle、入站 webhook 与构建出的 web 文档）。它把事件 WebSocket（`/ws`）挂到同一个服务上、打印就绪哨兵行、在被 spawn 时回应桌面外壳的生命周期通道（dsh 的 desktop-host 协议：就绪、关停、更新任务锁），并持有唯一的关停路径。这里没有 OpenAPI 文档、没有 REST 资源路由，也没有 OpenAI 兼容面：业务 JSON 全部走 provider 层分派，处理器委派给 `@lucky/agent-contract` 服务或 lucky 自己的包——接入的 agent 引擎（默认 dsh）是契约背后的实现层，客户端永不直接寻址它。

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

一次调用即可：`import { serve } from '@lucky/api-server/server.js'; await serve()`。进程入口先调用 `initCoreServices()` 再调用它；`serve()` 保留了一个受保护的兜底，使直接调用也能在尚无任何初始化时完成初始化。`serve({ web: true })` 即 web head：同一个服务同时绑定配置端口与 web 应用自己的端口（`WEB_PORT`，5173），并通过带认证的 web 监听器**最后**挂载 `@lucky/web` 的构建文档。配置端口只服务后端——没有文档，也没有浏览器认证——web 端口则在同一个 origin 上同时服务应用与 `/api`。

### 何时选择

当你就是后端入口，或需要它声明的某个线上契约（请求 schema、RPC 传输契约、HTTP 路由表）而不需要一个运行中的监听器时使用。客户端应从 `@lucky/agent-contract/remote.js` 或 `@lucky/api-types` 导入它需要的类型，再与运行中的服务通信——在另一个进程里挂载本包只会得到面对同一个 `~/.lucky` 的第二个监听器，而不是捷径。

### api-server 提供什么

- **`serve(): Promise<void>`**——完整的监听器生命周期，含端口哨兵行、桌面生命周期通道，以及唯一的关停路径（一个信号，或外壳的 IPC 请求并以 `shutdown-complete` 应答）。
- **请求管线**，在 `server.ts` 中按顺序施加：CORS 响应头（`Access-Control-Allow-Origin: *`）与 `OPTIONS` 预检、web head 浏览器认证（仅 web 端口：文档与 `/api/*` 需要会话 cookie，静态/媒体资源匿名放行；`?token=` 由连接 agent 的 `ctx.remoteUrl` 完成交换）、`withSlot` 准入（进程级在途上限 64，溢出返回 503，`lockAdmission()` 在桌面更新交接期间拒绝一切请求），以及慢请求日志（>50 ms 或 ≥ 400）。
- **provider 层 RPC 面**——`POST /api/:namespace/:method`，由 `rpc/index.ts` 挂载。请求携带 dsh 的 Typert wire 信封 `{ rpcId, payload: { args: { input } } }`，应答是 `{ type: 'server-response', rpcId, result: { ok: true, value } }`；处理器抛错时折成 `{ ok: false, error: { code: 'gateway/internal', message, details: {} } }`；未在 `@lucky/agent-contract` 的 `REMOTE_NAMESPACES` 中声明的端点返回 404。命名空间与方法如下：
  | 命名空间 | 方法 |
  |---|---|
  | `skillStore` | `listSkills`, `localSearch`, `search`, `sources`, `preview`, `installSkill`, `uninstallSkill`, `skillDetail`, `toggleSkill` |
  | `mcp` | `listServers`, `refresh`, `search`, `sources`, `preview`, `addServer`, `removeServer`, `updateServer`, `toggleServer`, `authorizeServer` |
  | `toolCatalog` | `listTools`, `toggleTool` |
  | `providers` | `listProviders`, `providerCatalog`, `catalogDetail`, `providerSources`, `searchProviders`, `providerPresets`, `providerIcons`, `discoverProviderModels`, `addProvider`, `updateProvider`, `removeProvider`, `providerUsage`, `testProviderUsage`, `saveProviderUsage`, `setDefaultProvider` |
  | `config` | `cwd`, `setCwd`, `export` |
  | `registry` | `catalog`, `setSources` |
  | `usage` | `aggregate`, `session`, `requestLogs`, `providerStats`, `modelStats`, `trends` |
  | `plugins` | `list`, `search` |
  | `pluginManager` | `listBundles`, `listPlugins`, `inspect`, `installBundle`, `cancelInstall`, `waitForInstall`, `setBundleEnabled`, `setPluginEnabled`, `removeBundle`, `listVersions`, `updateBundle`, `registries`, `readBundleDetail` |
  | `pluginInventory` | `list` |
  | `pluginRegistryProbe` | `fastest` |
  | `theme` | `get`, `set` |
  | `model` | `list` |
  | `dsh` | `info`, `modelCatalog`, `restart` |
  | `agentUpdate` | `get`, `check`, `prepare`, `apply` |
  | `tray` | `menu`, `click` |
  | `live2d` | `listModels`, `model`, `getPrompt`, `setPrompt`, `dispatch` |
  | `tts` | `listEngines`, `createEngine`, `updateEngine`, `deleteEngine`, `listVoices`, `addVoice`, `updateVoice`, `deleteVoice`, `getDecoders`, `setDecoder`, `installFfmpeg`, `synthesize` |
  | `references` | `listFileReferences`, `listSessionReferences`, `listCommands` |
  | `personas` | `list`, `create`, `update`, `deletePersona`, `setAvatar` |
  | `permissions` | `list`, `add`, `delete`, `match`, `getMode`, `setMode` |
  | `memory` | `search`, `distill`, `graph` |
  | `gateway` | `status`, `logs`, `getConfig`, `setConfig`, `reconnect`, `setSession`, `getCredential`, `setCredential`, `send`, `resetSession` |
  | `sessions` | `list`, `active`, `get`, `history`, `messages`, `stats`, `usage`, `create`, `bind`, `getPersona`, `setPersona`, `delete`, `setModel`, `setEffort`, `reset`, `deleteMessage`, `truncate`, `replaceMessage` |
  | `agents` | `list`, `get`, `create`, `update`, `setCwd`, `delete` |
  | `chat` | `send`, `attach`, `cancel` |
- **聊天回合方法**（`chat.*`）。`chat.send` 接受 `ChatRequestSchema` 加一个 `requestId`：`stream: false` 时跑一次性回合并返回 `{ response, sessionId }`；否则（默认）启动后台回合，立即返回 `{ requestId, sessionId }`，并把 wire 帧作为总线事件发布：`chat:frame`（`{ requestId, sessionId, frame }`）、`chat:error`（`{ requestId, sessionId, error }`）与 `chat:done`——客户端监听 `/ws` 并按 `requestId` 匹配。`chat.attach` `{ requestId, sessionId }` 跟随会话实时帧而不启动回合；`chat.cancel` `{ requestId }` 中止活动回合或 tap（`{ ok }`）。`tts.synthesize` 接受 `TTSRequestSchema`，返回 `{ base64, contentType }`（解析引擎/音色后的音频）。
- **剩余的 HTTP 传输路由**，每个模块导出一份 `HttpRoute[]` 表：
  | 模块 | 路由 |
  |---|---|
  | `routes/core/static.ts` | `GET /health`、`GET /media/providers/:source/:slug`（图标字节）、`GET /client-plugins/manifest.json`、`GET /client-plugins/:id/client.js` |
  | `routes/capability/live2d.ts` | `GET /media/live2d/files/*` —— 模型树字节 |
  | `routes/org/persona.ts` | `GET /media/personas/:id/avatar` —— 头像字节 |
  | `routes/org/gateway.ts` | `ALL /hooks/webhook/*`、`POST /hooks/feishu/webhook`、`POST /hooks/feishu/:instance/webhook` |
  | `routes/core/web.ts` | web head 上构建出的 `@lucky/web` 文档 |
  | `server.ts` | `GET /favicon.ico`（启动时读一次，缺失则省略该路由） |
- **请求 schema。** `ChatRequestSchema`（message / content / stream / system / continue / resume，含 `resume` 裁定词汇表与“message、content、resume、continue 四者必有其一”的 refine）、`TTSRequestSchema`（text、可选 voice、speed、volume、pitch、sessionId）、`CreateEngineSchema` 与 `UpdateEngineSchema`，全部在 `schemas.ts` 中——RPC 处理器校验的是同一批 Zod 对象。
- **事件桥。** `attachEventsWebSocket(httpServer)` 服务于 `/ws`：接受连接即发 `gateway.ready` 与就绪事实（当某启动阶段状态变化使事实改变时重发），随后把每个总线事件包进 `{ method: "event", payload: { type, … } }` 信封，事件类型点号化，并按连接客户端的 `sessionId` 过滤（`session:active-changed` 对所有人广播）。
- **node:http 管道**（`http.ts`）。`sendJson`、`sendText`、`sendBytes`、`sendEmpty`、`sendWebResponse` / `pipeWebStream`、面向引擎处理器的 `toWebRequest`，以及 `{ method, path, handler }` 表上的 `dispatch(ctx, routes)`。
- **session-console 接缝**（`session-console.ts`）。`sessionConsole()` 从连接 agent 读取 `ctx.sessionConsole`——dsh 的实现是 `@lucky/dsh-sessions`（`plugins/lucky-sessions`）；session RPC 处理器经它读取，不触碰引擎内部。
- **供其他树导入的纯类型契约。** 客户端树从 `./rpc/org.js` 导入 `DshPresetSpec` / `PermissionModeState` 与 `MemoryGraphBody` / `MemoryTarget`（`@lucky/client-runtime/apis/permissions.js`、`@lucky/ui-settings-memory`），于是这些线上形态只声明一次。

### 可观察的成功与失败

socket 在任何后台阶段结束前先绑定，之后进程才打印就绪行：`[Lucky:prot] <port>`、`[Lucky:listening] http://127.0.0.1:<port>`，以及 web head 上的 `[Lucky:web] <url>`——等连接 agent 的 remote-URL/认证接缝就绪后印出（带 token 的 URL），除非 `--no-open` 抑制，否则那正是交给默认浏览器的地址。客户端从自己的设置里获知地址，再读 `/health` 或事件 socket。任一端口上的 `EADDRINUSE` 都是致命错误，会打印 `netstat` / `taskkill` 处置命令而不重试，因为占用者很可能是另一个 `lucky serve`。

槽位耗尽（或桌面更新交接的准入锁）返回 `503 { error: "Server busy, retry shortly" }`。任何耗时超过 50 ms 或返回 ≥ 400 的请求都会记一条 `slow/err` 警告。`SIGINT` / `SIGTERM` 先摘掉 Node 自己的处理器（好让退出码保持 0），在最长 500 ms 的排空与 server close 之间赛跑，停止 agent runtime（它停止 dsh host 及其 MCP 连接），并回应外壳的关停交接。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计理念

这个服务是一次装配，而不是一个 REST 路由表。`server.ts` 由各路由模块拼出一份 `apiRoutes` 表（favicon、媒体、webhook、静态，再追加唯一的 RPC 路由 `POST /api/:namespace/:method`），并在 web 监听器上追加文档路由。`dispatch()` 按顺序遍历该表，每个模块拥有自己的处理器与路径。RPC 端点让 provider 层保持很薄：`rpc/index.ts` 用 `REMOTE_NAMESPACES` 校验端点、解出 Typert 信封、调用由各领域模块汇总的处理器表；每个处理器都委派给 `@lucky/agent-contract` 服务或 lucky 的包，所以客户端看不到 agent 引擎自己的 API。

性能规则是结构性的而非逐处理器的：进程级信号量在分派之前运行，因此没有路由会添加自己的限流；favicon 在启动时读一次，轮询永不触盘；媒体响应经 `pipeWebStream` 带背压流式输出；流式聊天回合作为单个后台循环在总线上发布帧，而不是占住一条 HTTP 连接。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/server.ts`](src/server.ts) | `serve()`：请求管线、`apiRoutes` 表（媒体/静态/webhook + RPC）、web head 监听与文档挂载、favicon、WebSocket 挂载、ready 行与关停 |
| [`src/http.ts`](src/http.ts) | node:http 辅助：JSON/文本/字节响应、流管道、Web `Request` 桥、路由表与 `dispatch()` |
| [`src/concurrency.ts`](src/concurrency.ts) | 进程级在途计数器、`withSlot()`，以及桌面更新交接的准入锁 |
| [`src/desktop-channel.ts`](src/desktop-channel.ts) | 外壳的 IPC 生命周期通道（dsh 的 desktop-host 协议）：由 boot 状态发就绪、关停路由、更新任务锁与退出检查 |
| [`src/ws-events.ts`](src/ws-events.ts) | `/ws` 桥：gateway 信封、带就绪事实的 `gateway.ready` 问候、点号化事件类型与按客户端的会话过滤 |
| [`src/middleware/web-auth.ts`](src/middleware/web-auth.ts) | web head 的浏览器会话认证：经 `ctx.remoteUrl` 完成 `?token=` 交换 → 签名 cookie，文档/API 设门，静态媒体匿名 |
| [`src/rpc/index.ts`](src/rpc/index.ts) | RPC 端点：端点校验、Typert 信封解码、处理器分派与 `server-response` 成帧 |
| [`src/rpc/handlers.ts`](src/rpc/handlers.ts) | `skillStore`、`mcp`、`toolCatalog`、`providers`、`config`、`registry` 处理器 |
| [`src/rpc/core.ts`](src/rpc/core.ts) | `plugins`、`theme`、`model`、`dsh`、`agentUpdate`、`tray` 处理器 |
| [`src/rpc/session.ts`](src/rpc/session.ts) | `sessions` 与 `agents` 处理器，基于 session-console 接缝、agent 注册表与持久化存储 |
| [`src/rpc/chat.ts`](src/rpc/chat.ts) | `chat.send`、`chat.attach`、`chat.cancel`——后台回合发布 `chat:frame` / `chat:done` / `chat:error` 总线事件 |
| [`src/rpc/org.ts`](src/rpc/org.ts) | `personas`、`permissions`、`memory`、`gateway` 处理器 |
| [`src/rpc/media.ts`](src/rpc/media.ts) | `live2d`、`tts`（含 `synthesize`）与 `references` 处理器 |
| [`src/rpc/usage.ts`](src/rpc/usage.ts) | `usage` 处理器（`ctx.lucky` 的用量方法） |
| [`src/rpc/visibility.ts`](src/rpc/visibility.ts) | `isVisibleSession`——控制台会话列表规则，独立于路由导入以供测试使用 |
| [`src/schemas.ts`](src/schemas.ts) | `ChatRequestSchema`、`TTSRequestSchema`、`CreateEngineSchema`、`UpdateEngineSchema` |
| [`src/session-console.ts`](src/session-console.ts) | `sessionConsole()`——连接 agent 的 `AgentSessionConsoleService` |
| [`src/routes/capability/live2d.ts`](src/routes/capability/live2d.ts) | `/media/live2d/files/*` 上的 Live2D 模型树字节 |
| [`src/routes/core/static.ts`](src/routes/core/static.ts) | `/health`、provider 图标字节、客户端插件清单与 bundle |
| [`src/routes/core/web.ts`](src/routes/core/web.ts) | 构建出的 `@lucky/web` 文档，最后挂载且只在 web head：MIME 表、资源缓存、API 保留路径 |
| [`src/routes/org/persona.ts`](src/routes/org/persona.ts) | `GET /media/personas/:id/avatar` —— 头像字节 |
| [`src/routes/org/gateway.ts`](src/routes/org/gateway.ts) | 入站 webhook（`/hooks/webhook/*`、飞书 `/hooks/feishu/webhook` 与实例回调）委派给 gateway 服务 |

### 聊天回合与事件推送

`chat.send` 运行 `@lucky/agent` 的 `invoke()`，并把它的 wire 帧作为带 `requestId` 的 `chat:frame` / `chat:error` / `chat:done` 事件发布到共享总线；`ws-events.ts` 把每个总线事件包进 gateway 的 `{ method: "event", payload: { type, … } }` 信封（事件名中的 `:` 换成 `.`，如 `chat:frame` → `chat.frame`），并按 `sessionId` 查询参数逐客户端过滤——携带其他会话 `sessionId`（或 `parentSessionId`）的事件被丢弃，两者都没有的负载送达所有客户端（`session:active-changed` 总是转发）。客户端打开 socket、调用 `chat.send`，一直折叠帧到 `chat.done`；`chat.cancel` 通过同一个 `AbortController` 中止在途回合。

### web head 认证

后端端口是本机桌面的 API（回环、无会话 cookie）。web 端口经连接 agent 的 `ctx.remoteUrl` 服务为文档（`/`、`/index.html`、`/ask.html`、`/approval.html`）与 `/api/*` 设门：没有有效浏览器会话的请求得到 401（或由 token-URL 交换处理器重定向/下发 cookie），而带哈希的资源、媒体路由与其他静态文件匿名放行。缺少 `remoteUrl` 服务时回答 503，而不是打开端口。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [api/ 域 README](../README.md)——该家族，含共享的用量线上形态。
- [@lucky/agent-contract](../../agent/contract/README.md)——RPC 处理器委派的服务树以及 Remote 命名空间声明（`remote.js`）。
- [@lucky/api-types](../types/README.md)——控制台解析的用量形态。
- [@lucky/client-runtime](../../client/runtime/README.md)——说这套接口面的客户端 Remote 栈与事件 socket 客户端。
- [@lucky/dsh-core](../../dsh/core/README.md)——契约背后默认实现的 host 与回合。

-----

<a id="model-experience"></a>
## 模型体验

作为包本身没有——它服务于模型的输入输出，但不声明任何提示词段落或工具。一个回合对模型可见的表面由嵌入式 host 启动的 dsh 插件行组装。

#### KV Cache 影响

无直接影响。处理器转发完整提示词；provider 缓存什么由回合所追加到的会话日志决定。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **favicon 在启动时只读一次**——更换品牌资源需要重启，而文件缺失时该路由被静默丢弃，而不是让启动失败。
- **信号量是进程级且不是超时**——慢处理器一直持有槽位；第 65 个并发请求被拒绝，这限住了压力但无法中断任何东西。流式聊天不再占住 HTTP 连接，因此不再需要按路径豁免。
- **CORS 为 `*`**——之所以可接受，是因为 API 只在回环地址服务且路由不携带凭据；若部署改为绑定可路由网卡，需要重新审视。
- **RPC 输入是普通对象**——Typert 信封把方法输入放在 `payload.args.input`；校验与错误映射由各处理器负责，未知端点只能在分派前通过 404 区分。
- **TTS 合成是缓冲式**——`tts.synthesize` 用 `{ base64, contentType }` 返回整段音频载荷而不是流式字节；配置为 PCM 的引擎仍先经服务端转码再编码。
- **没有 barrel 模块**——manifest 只声明子路径模式（`./*.js`、`./**/*.js`），没有 `.` 条目，包中也没有 `src/index.ts`；消费方导入子路径（`@lucky/api-server/server.js`、`@lucky/api-server/http.js`、`…/rpc/org.js` 等）。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

新 RPC 方法有一份清单而非一道闸门：在 `@lucky/agent-contract/remote.js` 声明命名空间/方法，在 `src/rpc/` 对应模块加处理器，委派给契约服务或 lucky 包（绝不委派给引擎内部），保持亚秒级、只用 `fs/promises`、长耗时操作贯通 `AbortSignal`。新的 HTTP 路由只在字节、webhook 或 health 场景才值得存在——任何 JSON 都走 RPC 面，推送流走总线/事件 socket。另一件要记牢的是管线顺序——`withSlot` 在分派之前运行，因此溢出永远到不了路由，而慢日志依然看得到那次 503。

</details>
