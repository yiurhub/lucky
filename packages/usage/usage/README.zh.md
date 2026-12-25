---
description: "lucky 用量仪表盘背后的 token 与成本账本，供查看花费数字或排查某次调用为何被（或未被）记录的用户与维护者阅读。"
kind: "package-reference"
---

# @lucky/usage

[English](README.md) | 中文

## 概述

使用本包可把每次模型调用记成 `~/.lucky/usage.db` 这张全局 SQLite 账本里的一行，并把它们读回为聚合、请求日志与逐次调用成本。账本位于任何 session 树之外，因此清空或删除 session 永远不会抹掉累计用量；一行以 assistant 消息 id 为主键，因此重放或重新折叠的事件会去重而不是重复计数。它只负责存储与计价——仪表盘形状、缓存与线上类型属于 API 路由，而模型调用本身是 dsh 的。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

写入侧是 dsh firehose tap 的一次调用（dsh 循环里的 `recordCallUsage`），读取侧是喂给控制台的聚合路由。两者都经由本包，schema、语义与成本模型因此只声明一次：`~/.lucky/usage.db` 每次调用时打开，没有任何消费方持有长连接。

### 何时选择

当有东西需要持久化或读取逐次调用的 token 与成本历史时，选择本包。不要用它跟踪进行中的一轮对话——那是 `@lucky/events` 与会话日志的事——也不要用它当 session 存储：用量有意与 session 无关，因此行上的 `thread_id` 是归属信息，不是所有权。

### 本包提供什么

- **写入路径。** `writeUsageRow(threadId, row)` 以 `message_id`（主键）上的 `INSERT OR IGNORE` 插入一行 `usage_log`，顺带创建、打开并迁移数据库。缺少 `threadId` 或 `messageId` 的写入被丢弃，抛错的写入被吞掉——用量记录永远不会阻塞一轮对话。
- **Schema。** `usage_log`：`message_id`（主键）、`thread_id`、`created_at`、`total_tokens`、`input_tokens`、`output_tokens`、`cache_read`、`cache_write`、`reasoning_tokens`、`model`、`provider`、`latency_ms`、`status_code`、`input_token_semantics`，五个 USD 成本列（`input_cost_usd`、`output_cost_usd`、`cache_read_cost_usd`、`cache_write_cost_usd`、`total_cost_usd`，均为 TEXT），以及 `task`。
- **Token 契约。** `input_tokens` 存的是**总量**——输入加缓存读加缓存写——由 `input_token_semantics = 1` 标记，即总量口径的语义常量。未命中（fresh）输入在聚合时以 `input_tokens − cache_read − cache_write` 推导。dsh 的 `TokenUsage` 是互斥口径（其 `inputTokens` 只是未命中输入），因此调用方在写入前要把缓存桶加回去；dsh 循环是唯一这样做的地方。
- **读取路径。** `readUsageRows(filter)` 返回 `[from, to]` 区间内的行，最新在前，可选 `thread` 与 `statusCode` 过滤；`readUsageFoldRows(filter)` 与 `readUsageStatsRows(filter)` 返回仪表盘折叠与 provider/model 统计所需的窄投影；`readUsagePage(filter, page, pageSize)` 返回同区间的分页结果与分页前的总数。两者都以只读方式打开数据库，因此读者永远不会阻塞写者；结果缓存到写入代际或 db/WAL 文件指纹变化为止。
- **成本模型。** `computeCallCost(modelId, fresh, output, cacheRead, cacheWrite)` 按模型目录价中每个桶各自的每百万 token 费率计价（经由合并 provider 视图），返回五个 6 位小数的 USD 字符串；未定价的模型处处为零而不是抛错。

### 可观测的成功与失败

到达 tap 的一次调用恰好产生一行：同一 message id 的首次写入胜出，之后同 id 的写入不改变任何东西——包括 `usage:recorded` 事件，它只在确实插入了行时触发。数据库按需创建，运行在 WAL 模式并带 5 秒 busy 超时，并在 `(thread_id, created_at)`、`(created_at)` 与覆盖索引 `usage_log_fold` 上建索引，供仪表盘折叠读取。

缺少某列的旧数据库会在打开时迁移：`ensureColumns` 读取 `PRAGMA table_info(usage_log)`，只添加缺失的列，因为 `CREATE TABLE IF NOT EXISTS` 永远不会改动已存在的表。

读取给出的是诚实的零而不是错误：缺失、不可读或损坏的数据库对 `readUsageRows` 返回 `[]`、对 `readUsagePage` 返回 `{rows: [], total: 0}`，因此仪表盘渲染出一个空区间而不是失败。写入侧正相反——失败按设计是静默的，也就是说，一行没被写入除了「没有它」之外不留任何痕迹。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

本节解释账本的 schema 决策与其生命周期；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

一张全局账本，每次模型调用一行，每次调用一个键。这与 Hermes 对齐：用量必须在 session 重置与删除后存活，因此存储不能放在 session 树里；而消息 id 是重放事件仍然携带的唯一标识符。于是 `INSERT OR IGNORE` 取代了任何去重表——数据库自身的主键就是幂等机制。

第二个决定是行由消费方写入，而不是由知道 token 的那一层写入。dsh 报告的 `TokenUsage` 与本存储读者期望的口径互斥，因此翻译——把缓存桶加回去、标记语义、计算成本——在 firehose tap 处一次性完成。这让存储的 schema 忠实复制总量口径词汇表，而不是随写入方是哪个 harness 而漂移的形状。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/store.ts`](src/store.ts) | 写入路径、`usage_log` schema、列迁移、数据库路径 |
| [`src/read.ts`](src/read.ts) | 仪表盘与请求日志使用的只读查询 |
| [`src/cost.ts`](src/cost.ts) | `computeCallCost`——按模型目录费率逐桶计价（USD） |

### 写入路径

`writeUsageRow` 只做一件事：先 `open()`（建目录、`CREATE TABLE IF NOT EXISTS`、`ensureColumns`、两个索引），再执行一条准备好的、插入 20 列的 `INSERT OR IGNORE`，然后若 `changes > 0` 则 `dispatch(EVENTS.USAGE_RECORDED)`。全部包在吞掉异常的 try/catch 中，连接在 `finally` 里关闭。成本列以 TEXT 写入以保留精度；需要算术的读者自行解析。

语义由调用方提供：`inputTokens` 必须已经是总量，`inputTokenSemantics` 必须为 `1`，逐次成本来自 `computeCallCost`。dsh 循环自己计量这次调用：`latencyMs` 是该 step 的墙钟耗时（dsh 的 `step/start` 到该 step 的 `assistant/message`，工具执行在其后），而 `statusCode: 200` 与 `task: 'main'` 仍是这个 tap 的常量。

### 读取路径

读取函数都从过滤器（时间区间，加上给出时的 thread 与 status）拼出同样的 `WHERE` 子句，并按调用方读取的列投影——`readUsageRows` 返回完整行，`readUsageFoldRows` 与 `readUsageStatsRows` 返回窄的折叠/统计投影，`readUsagePage` 增加 `LIMIT`/`OFFSET` 与用于分页前总数的 `COUNT(*)`；API 层在后台预热并刷新仪表盘窗口。连接是 `{readonly: true}`，在 WAL 下这正是仪表盘能在一轮对话写入的同时轮询的原因。

### 成本

`computeCallCost` 通过合并 provider 视图解析模型并读取其目录费率，同时接受缓存费率的 camelCase 与 snake_case 两种写法，因为到达存储的行来自不止一个来源。每个桶是 `tokens × rate / 1_000_000`，格式化为 6 位小数；`totalCostUsd` 是先求和再格式化的四部分结果，而不是从费率重新推导，因此它跟随各列展示的值。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Usage 域](../README.md)——本包与 providers、TTS、Live2D 域之间的关系。
- [`api/rpc/usage.ts`](../../api/server/src/rpc/usage.ts)——`usage.*` RPC 方法（`aggregate`、`session`、`requestLogs`、`providerStats`、`modelStats`、`trends`），本存储之上的缓存线上形状。
- [`dsh/core/loop.ts`](../../dsh/core/src/loop.ts)——把 dsh 互斥口径的 `TokenUsage` 翻译成这里所写行的 firehose tap。
- [`providers/index.ts`](../../providers/providers/src/index.ts)——`computeCallCost` 计价所依据的合并视图。
- [`events/index.ts`](../../util/events/src/index.ts)——行确实写入时派发的事件总线事件。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词表面。用量是事后记录的，从不进入请求。

#### KV Cache 影响

无——这里没有任何内容进入请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了账本不去主张的内容。它们是当前的包约束，不是任务清单。

- **dsh 路径不陈述结果**——`status_code` 恒为 200、`task` 恒为 `main`：只有落定的 assistant 消息才写行，所以失败或重试的尝试完全不留行，而写下的每一行都来自 turn 循环。`latency_ms` 是实测值（该 step 的墙钟耗时），仅在 tap 没看到 step 开始时留空。
- **总量口径要求读者自行推导未命中输入**——把 `input_tokens` 当作未命中输入来读的消费方会把未命中输入高估出缓存桶的量；语义列的存在是为了让这一点显式，而不是强制。
- **每次调用打开一个连接**——每次写入与读取都打开并关闭一个 `better-sqlite3` 句柄；在 WAL 下正确性没问题，但高频读者每次轮询都要付打开成本。
- **账本没有任何清理机制**——没有保留期、vacuum 或容量上限；请求日志的窗口是调用方的过滤条件，而不是存储级策略。
- **用量归属于 thread，而非 session 生命周期**——`thread_id` 是写入时的 session id；被删除又重建的 session 会复用同一归属，而这些行有意在删除后存活。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确非权威——已发布的行为与限制以上文各节与代码为准。

- `input_tokens` 的总量约定是相信仪表盘数字之前唯一需要确认的事；每一个「输入·未命中」数字都必须来自 `input − cache_read − cache_write`，绝不能直接读原始列。
- 写入路径的静默是有意的，因此缺失的行要到 tap（`recordCallUsage`）处排查，而不是这里——如果事件从未到达 firehose，本包就从未见过这次调用。
- 新增列意味着既要在 `ensureColumns` 里加一行，也要改 `CREATE TABLE`，因为既存数据库只会被 ALTER，永远不会被重建。

</details>
