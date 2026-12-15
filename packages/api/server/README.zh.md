---
description: "lucky 后端的 HTTP 接口层：14521 端口上的一个 Hono app，含四个中间件、六个资源路由、一套 OpenAI 兼容面，以及 WebSocket 事件桥。"
kind: "package-reference"
---

# @lucky/api-server

[English](README.md) | 中文

## 概要

用本包提供 lucky 的 HTTP API。`serve()` 构建一个 Hono app，接线四个进程级中间件，挂载六个资源路由加 OpenAI 兼容路由，把事件 WebSocket 挂到同一个 HTTP 服务上，向 stdout 打印就绪哨兵行，在被 spawn 时还回应桌面外壳的生命周期通道（dsh 的 desktop-host 协议：就绪、关停、更新任务锁），并预热热读缓存。它是后端唯一的监听器：web 应用的各个窗口、gateway 的入站 webhook、任何 OpenAI 兼容客户端，以及嵌入式 dsh web host 自己的端口，都以各自的方式抵达进程，而这是 lucky 自己拥有的那一扇门。除挂载以外它不含路由逻辑——各路由目录自己拥有处理器，它们所暴露的能力存在于这些处理器调用的包中。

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

一次调用即可：`import { serve } from '@lucky/api-server/server.js'; await serve()`。进程入口先调用 `initCoreServices()` 再调用它；`serve()` 保留了一个受保护的兜底，使直接调用也能在尚无任何初始化时完成初始化。`serve({ web: true })` 即 web head：同一个 app 同时绑定配置端口与 web 应用自己的端口（`WEB_PORT`，5173），并在第二个监听器上**最后**挂载 `@lucky/web` 的构建文档，使每个 API 路由都保住自己的路径。配置端口只服务后端——没有文档——web 端口则在同一个 origin 上同时服务应用与 `/api`。

### 何时选择

当你就是后端入口，或需要它声明的某个线上契约（请求 schema、OpenAPI 文档、路由集合）而不需要一个运行中的监听器时使用。客户端或客户端库应从 `@lucky/api-types` 或某个路由模块导入它需要的类型，再通过 HTTP 与运行中的服务通信——在另一个进程里挂载本包只会得到面对同一个 `~/.lucky` 的第二个监听器，而不是捷径。

### api-server 提供什么

- **`serve(): Promise<void>`**——完整的监听器生命周期，含端口哨兵行、桌面生命周期通道，以及唯一的关停路径（一个信号，或外壳的 IPC 请求并以 `shutdown-complete` 应答）。
- **中间件链**，按此顺序施加，并从 `./middleware/index.js` 单独再导出：`corsMiddleware`、`compressMiddleware`、`slowLogMiddleware`、`withSlotMiddleware`。
- **各路由**，每个资源目录一个，各自声明自己的挂载路径：
  | 路由 | 挂载点 |
  |---|---|
  | `coreRouter` | `/health`、`/api/v1/config`、`/api/v1/registries`、`/api/v1/models`、`/api/v1/providers`、`/api/v1/usage`、`/api/v1/dsh`、`/api/v1/client-plugins`、`/client-plugins/*` |
  | `chatRouter` | `/api/v1/chat`、`/api/v1/agents` |
  | `sessionRouter` | `/api/v1/sessions` |
  | `capabilityRouter` | `/api/v1/tools`、`/api/v1/skills`、`/api/v1/mcp`、`/api/v1/tts`、`/api/v1/live2d`、`/api/v1/references` |
  | `orgRouter` | `/api/v1/personas`、`/api/v1/permissions`、`/api/v1/memory`、`/api/v1/gateway`，以及 webhook 与飞书回调路径 |
  | `openaiRouter` | `/v1/chat/completions`、`/v1/responses`、`/v1/models` |
- **文档接口。** `openapiSpec`（OpenAPI 3.1，发布于 `/openapi.json`，由 Scalar 在 `/docs` 渲染，主题 `purple`），其中 chat 与 TTS 的请求体由处理器实际校验的同一批 Zod 对象生成。它为 API 挂载的每条路由都持有一条记录——是整个表面而不是抽样——`openapi.selfcheck.mts` 会在已挂载路由与文档两个方向上出现分歧时让 `selfcheck` 失败。
- **请求 schema。** `ChatRequestSchema`（message / content / stream / system / continue / resume，含 `resume` 裁定词汇表与“message、content、resume、continue 四者必有其一”的 refine）与 `TTSRequestSchema`（text、可选 voice、speed、volume、pitch）——引擎与音色都在服务端解析，调用方两者都不指定。
- **事件桥。** `attachEventsWebSocket(httpServer)` 服务于 `/api/v1/chat/events`。
- **供其他树导入的纯类型契约。** 客户端树从 `./routes/org/permissions.js` 导入 `DshPresetSpec` / `PermissionModeState`（`@lucky/client-runtime/apis/permissions.js`），从 `./routes/org/memory.js` 导入 `MemoryGraphBody` / `MemoryTarget`（`@lucky/ui-settings`），于是这些线上形态只声明一次。
- **会话辅助函数**，为原先从这里导入的入口再导出：`createSession`、`getSession`、`listSessions`、`setActiveSession`、`getActiveSession`。

### 可观察的成功与失败

socket 在任何后台阶段结束前先绑定，之后进程才打印就绪行：`[Lucky:prot] <port>`、`[Lucky:listening] http://127.0.0.1:<port>`，以及 web head 上的 `[Lucky:web] <url>`——除非 `--no-open` 抑制，否则那正是交给默认浏览器的地址。这些行是给人或启动器看的；客户端从自己的设置里获知地址，再轮询 `/health`。任一端口上的 `EADDRINUSE` 都是致命错误，会打印 `netstat` / `taskkill` 处置命令而不重试，因为占用者很可能是另一个 `lucky serve`。

槽位耗尽返回 `503 { error: "Server busy, retry shortly" }`；chat 路径被豁免，因此长流永远不会把只读轮询 503 掉。任何耗时超过 50 ms 或返回 ≥ 400 的请求都会记一条 `slow/err` 警告。`SIGINT` / `SIGTERM` 先摘掉 Node 自己的处理器（好让退出码保持 0），在最长 500 ms 的排空与 server close 之间赛跑，清理 MCP 客户端，然后停止 dsh host。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计理念

这个服务是一次装配：路由是各自声明路径的 Hono 子 app，而 `server.ts` 把它们全部挂在 `/`，因为路径本身已是绝对路径。正是这层间接让每个路由目录可以独立阅读——它的 `index.ts` 就是它所服务内容的完整地图——而入口点不必持有路由表。

性能规则是结构性的而非逐处理器的：进程级信号量是中间件，因此没有路由会添加自己的限流；favicon 在启动时读一次，轮询永不触盘；读密集型路由把 loader 包进 `@lucky/bootstrap` 的 mtime 缓存；OpenAI 面则与私有 chat 路由流经同一个 `invoke()` 接缝。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/server.ts`](src/server.ts) | `serve()`：中间件、六个路由挂载、favicon、文档、WebSocket 挂载、ready 行、缓存预热与关停 |
| [`src/concurrency.ts`](src/concurrency.ts) | 进程级在途计数器、`withSlot()`，以及桌面更新交接的准入锁 |
| [`src/desktop-channel.ts`](src/desktop-channel.ts) | 外壳的 IPC 生命周期通道（dsh 的 desktop-host 协议）：由 boot 状态发就绪、关停路由、更新任务锁——同时锁在本 app 的信号量与 dsh host 自己的服务器上——以及退出检查 |
| [`src/middleware/index.ts`](src/middleware/index.ts) | 中间件 barrel |
| [`src/middleware/cors.ts`](src/middleware/cors.ts) | 默认参数的 `cors()`——API 只在回环地址提供服务 |
| [`src/middleware/compress.ts`](src/middleware/compress.ts) | `compress()`；Hono 自带的排除规则保证 `text/event-stream` 不被破坏 |
| [`src/middleware/slow-log.ts`](src/middleware/slow-log.ts) | `slow/err` 警告（>50 ms 或 ≥400） |
| [`src/middleware/with-slot.ts`](src/middleware/with-slot.ts) | 信号量中间件、`/api/v1/chat` 豁免与 503 映射 |
| [`src/openapi.ts`](src/openapi.ts) | OpenAPI 3.1 文档，两个请求 schema 由 Zod 转换而来 |
| [`src/schemas.ts`](src/schemas.ts) | `ChatRequestSchema` 与 `TTSRequestSchema`——运行时契约与文档契约的唯一出处 |
| [`src/ws-events.ts`](src/ws-events.ts) | `/api/v1/chat/events` 桥：gateway 信封、`gateway.ready` 问候与按客户端的会话过滤 |
| [`src/routes/core/index.ts`](src/routes/core/index.ts) | 健康检查与管理面：config、registries、models、providers、usage、dsh host 信息 |
| [`src/routes/core/health.ts`](src/routes/core/health.ts) | `/health` —— `status`、lucky 的 `agent` 状态，以及会话读取必须等待的 dsh `host` 阶段（`pending` / `ready` / `failed`）—— 外加首次探测时即发即忘的 agent 预热 |
| [`src/routes/core/config.ts`](src/routes/core/config.ts) | 设置界面用的 `~/.lucky/config.json` 读取与定向写入 |
| [`src/routes/core/registry.ts`](src/routes/core/registry.ts) | 安装源管理，统一 skills 与 MCP |
| [`src/routes/core/model.ts`](src/routes/core/model.ts) | 已配置模型及其上下文窗口与最大输出 token |
| [`src/routes/core/provider.ts`](src/routes/core/provider.ts) | dsh 设置存储上的 provider CRUD，以及 cc-switch 预置/目录路由 |
| [`src/routes/core/usage.ts`](src/routes/core/usage.ts) | `~/.lucky/usage.db` 上的用量聚合，以及仪表盘的线上形态 |
| [`src/routes/core/dsh.ts`](src/routes/core/dsh.ts) | host 信息（端口、版本、`generation`、带 token 的 URL）与 `POST /restart` |
| [`src/routes/core/client-plugins.ts`](src/routes/core/client-plugins.ts) | `~/.lucky/plugins/` 下的 Lucky 插件发现（Lucky 自有窗口的浏览器扩展，不是 dsh 插件包），以及各包的 `exports["./client"]` bundle |
| [`src/routes/core/web.ts`](src/routes/core/web.ts) | `@lucky/web` 的构建文档，最后挂载且只在 web head 上：SPA 回退、扩展名→MIME 表，以及交给默认浏览器的收尾 |
| [`src/routes/chat/index.ts`](src/routes/chat/index.ts) | chat 与按 agent 的挂载 |
| [`src/routes/chat/chat.ts`](src/routes/chat/chat.ts) | `POST /api/v1/chat`——一条路由同时处理普通回合、流式回合与 resume |
| [`src/routes/chat/agents.ts`](src/routes/chat/agents.ts) | agent 注册表的 HTTP 面：列出、创建、更新、删除 |
| [`src/routes/session/index.ts`](src/routes/session/index.ts) | session 挂载 |
| [`src/routes/session/sessions.ts`](src/routes/session/sessions.ts) | 基于 dsh 会话日志的会话生命周期、历史与统计 |
| [`src/routes/capability/index.ts`](src/routes/capability/index.ts) | capability 各挂载 |
| [`src/routes/capability/tools.ts`](src/routes/capability/tools.ts) | 嵌入式 host 的根工具注册表，含按工具的启用开关 |
| [`src/routes/capability/skills.ts`](src/routes/capability/skills.ts) | 已安装 skills：列出、安装、卸载、搜索 |
| [`src/routes/capability/mcp.ts`](src/routes/capability/mcp.ts) | MCP 服务：列出、添加、移除、测试 |
| [`src/routes/capability/tts.ts`](src/routes/capability/tts.ts) | 语音合成（把 JSON 信封解码为原始音频），以及它写入的引擎表与音色表：`GET/POST /api/v1/tts/engines`、`PUT/DELETE /api/v1/tts/engines/:providerId/:modelId`、`GET/POST /api/v1/tts/voices`、`PUT/DELETE /api/v1/tts/voices/:providerId/:voiceId` |
| [`src/routes/capability/live2d.ts`](src/routes/capability/live2d.ts) | persona 弹窗（`@lucky/ui-settings`）据以填充的 Live2D 模型树 |
| [`src/routes/capability/references.ts`](src/routes/capability/references.ts) | 输入触发器所用的 `@` 文件／会话与 `/` 命令候选 |
| [`src/routes/org/index.ts`](src/routes/org/index.ts) | 自我组织面的各挂载 |
| [`src/routes/org/persona.ts`](src/routes/org/persona.ts) | 基于 characters 目录的 persona 生命周期 |
| [`src/routes/org/permissions.ts`](src/routes/org/permissions.ts) | 权限存储与 dsh preset/mode 快照 |
| [`src/routes/org/gateway.ts`](src/routes/org/gateway.ts) | gateway 的 HTTP 半边——每个处理器都委派给插件的 `luckyGateway` ctx 服务 |
| [`src/routes/org/memory.ts`](src/routes/org/memory.ts) | 记忆图谱：策展笔记、知识区块、persona 卡片 |
| [`src/routes/openai/index.ts`](src/routes/openai/index.ts) | OpenAI 兼容面：chat completions、responses、models |

### 通往同一个回合的两扇门

`POST /api/v1/chat` 与 `POST /v1/chat/completions` 最终都落到 `@lucky/dsh-core` 的 `invoke()`。两者的区别在鉴权与成帧，不在行为：OpenAI 路由接受可选的 `LUCKY_API_KEY` bearer（未配置即开放），会话取自 `x-session-id` 或 `extra_body.session`，默认 `openai`，随后把帧流映射成 OpenAI 的 delta chunk 或 Responses 事件序列。两者都会因客户端断开而中止底层回合。

事件桥是第三扇门，也是唯一的推送门：它订阅共享总线，把每个事件包进 gateway 的 `{ method: "event", payload: { type, … } }` 信封（事件名中的 `:` 换成 `.`），并按 `sessionId` 查询参数逐客户端过滤——携带其他会话 `sessionId`（或 `parentSessionId`）的事件被丢弃，两者都没有的负载送达所有客户端。

### 缓存预热

socket 绑定之后，`prewarmHotCaches()` 加载 personas、skills，以及逐会话的统计与消息，并在会话之间让出事件循环，使预热不阻塞主循环。结果是控制台的首次轮询命中已预热的缓存，而不必支付折叠成本。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [api/ 域 README](../README.md)——该家族，含共享的用量线上形态。
- [@lucky/api-types](../types/README.md)——控制台解析的用量形态。
- [@lucky/bootstrap](../../boot/bootstrap/README.md)——本服务兜底调用的初始化，以及各路由包裹 loader 所用的缓存。
- [@lucky/dsh-core](../../dsh/core/README.md)——路由背后的 host、回合与会话读取。
- [@lucky/dsh-gateway](../../../plugins/lucky-gateway/src/index.ts)——gateway 与 webhook 路由背后的插件。

-----

<a id="model-experience"></a>
## 模型体验

作为包本身没有——它服务于模型的输入输出，但不声明任何提示词段落或工具。一个回合对模型可见的表面由嵌入式 host 启动的 dsh 插件行组装。

#### KV Cache 影响

无直接影响。路由转发完整提示词；provider 缓存什么由回合所追加到的会话日志决定。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **favicon 在启动时只读一次**——更换品牌资源需要重启，而文件缺失时该路由被静默丢弃，而不是让启动失败。
- **信号量是进程级且不是超时**——慢处理器一直持有槽位；第 65 个并发请求被拒绝，这限住了压力但无法中断任何东西。
- **chat 豁免基于路径**——`withSlotMiddleware` 豁免 `/api/v1/chat` 下的全部内容，包括非流式调用，因此豁免面比它所要保护的那个流更宽。
- **CORS 为 `*`**——之所以可接受，是因为 API 只在回环地址服务且路由不携带凭据；若部署改为绑定可路由网卡，需要重新审视。
- **OpenAI 面的用量报零**——completion 对象里的 `prompt_tokens` / `completion_tokens` / `total_tokens` 全为 `0`；真实的逐次调用数字落在全局用量存储中。
- **没有 barrel 模块**——manifest 只声明子路径模式（`./*.js`、`./**/*.js`），没有 `.` 条目，包中也没有 `src/index.ts`；消费方导入子路径（`@lucky/api-server/server.js`、`…/routes/org/permissions.js` 等）。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

新端点有一份清单而非一道闸门：亚秒级、只用 `fs/promises`、loader 读文件时包 `bootstrap` 缓存、长耗时操作贯通 `AbortSignal`、不添加按路由的并发限制。另一件要记牢的是中间件顺序——`withSlot` 最后运行，因此一次拒绝不会跳过慢请求日志。

</details>
