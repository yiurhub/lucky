# lucky loop runtime → dsh SessionEvent 投影对齐报告

对照对象：`@deepseek-ai/dsh-agent-loop`（上游默认 loop）append 的 SessionEvent 序列
vs lucky 投影层 `src/dsh/events.ts`（lucky QueryEngine 线框流 → dsh session log 的平行投影）。

上游参考（deepseek-harness 仓，行号为该仓当前 HEAD）：
- `packages/core/agent-loop/src/agent.ts` — turn/step 驱动、assistant/chunk+message、turn/end reason
- `packages/core/agent-loop/src/tool-calls.ts` — tool/call + tool/result 配对
- `packages/core/session/src/types.ts` — SessionEventMap 全量类型
- `packages/llm/llm/src/types.ts` — StreamChunk / TokenUsage / LlmFailure
- `packages/llm/llm/src/assembler.ts` — BlockAssembler（interruptedBlocks、usage 时序）

## 一、事件级差异表

| 事件 | 上游 payload 契约 | lucky 投影（修复前） | 处置 |
|---|---|---|---|
| `turn/start` | `{ turn }`，step 从 0 计数、首个 step=1 | `{ turn }` + 立即补发第一个 `step/start` | ✅ 形状一致；上游 turn/start 与 step/start 之间有 pre-step claim，投影层无此概念，可接受 |
| `step/start`/`step/end` | `{ turn, step }`；一个 step = 一次模型请求 + 其全部工具调用 | sawTools→nextStep 近似 | ✅ 保留近似并收紧（见 §三 step 语义） |
| `user/message` | `UserMessage`，surfaceOp 必带 | 一致 | ✅ 无偏差。修复了工厂路径下重复 append（插件 drive() 与 runMessage 各记一次 → 删插件侧那次） |
| `assistant/chunk` | `{ turn, step, chunk: StreamChunk }`，chunk 为 `text-delta`/`reasoning-delta`/… | text/thinking 帧 → text-delta/reasoning-delta | ✅ 形状一致。tool-call-delta 不投影（线框无此帧，见未修偏差 #5） |
| `assistant/message` | `{ turn, step, message: AssistantMessage, usage?: TokenUsage, interrupted?: true }` + surfaceOp + sourceEventSeqs | 每 turn 只 flush 一次（finish 时），usage 落最后一个 step | 🔧 已修：每个 step flush 一次——首个 tool/call 到达时强制 flush 当前步的 assistant/message（空流也写，对应上游 known-empty 允许），后续内容开新步再累积；usage 挂在 finish 所在步 |
| `tool/call` | `{ turn, step, callId, name, arguments }`，**arguments = 模型原始参数 JSON 字符串（未解析）** | ❌ **死代码**：消费 `tool_group` 帧，但后端从不生产 tool_group —— 真实帧是 `tool_call`。dsh 日志里从未出现过 tool/call | 🔧 已修：改投 `tool_call` 线框帧；call-model 流式聚合出 raw args JSON（新增 `raw_args` 字段），arguments 用原始流片段而非解析后再序列化 |
| `tool/result` | `{ turn, step, message: ToolResultMessage, error?: {name,code}, meta? }` + surfaceOp + sourceEventSeqs（引 tool/call seq） | 同上死代码 | 🔧 已修：随 tool_call 帧的 completed/error 状态 append；error code=`TOOL_ERROR`（合成码，见未修偏差 #6）；meta 不支持（线框无载体）；sourceEventSeqs 未携带（投影层拿不到 append 返回的 seq——`append()` 包装丢弃返回值，见未修偏差 #7） |
| 中止时的合成 tool/result | abort 对未派发调用 append 合成错误结果（tool-calls.ts:249 `Error: tool call aborted before dispatch`, code TOOL_ABORTED_BEFORE_DISPATCH） | 无 | 🔧 已修：turn/end 时对未完成的 call record 补合成结果（同文案；code 用 `ABORTED_BEFORE_DISPATCH` 对齐语义，非上游常量字面值——不 import dsh-tools 包） |
| `turn/end` reason | 六种：completed / aborted{reason:CancelCause} / blocked / error{error:LlmFailure} / max-tokens / interrupted | 只有 completed/blocked/aborted{legacy}/error；pipe 永远报 completed，即使 turn 内部 error 收尾 | 🔧 已修：(1) 新增 `dshReasonFromFinalState(finalState)`——terminalReason=aborted_streaming→aborted{reason:{kind:"user"}}，errors[] 最后一条→error{message, code:UNKNOWN}（LlmFailure 扁平形状），否则 completed；(2) tapDshTurn 捕获生成器异常→error/UNKNOWN 后重抛 |
| `assistant/message.source` | `{ kind:"model", provider: request.provider, model: request.model }` — 实际路由 | 写死 `{provider:"lucky", model:"lucky-agent"}` | 🔧 已修：turn 开始时异步从 live config + 会话绑定解析（resolveModelId + getEffectiveModelConfig），flush 读最近一次解析值；解析落地前回退占位符（首条消息可能仍是占位——见未修偏差 #4） |
| usage 字段名 | `TokenUsage{ inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?, reasoningTokens? }`，**DISJOINT**（inputTokens 不含缓存命中） | camelCase 正确但把「含缓存的总输入」塞进 inputTokens；cache/reasoning 全丢 | 🔧 已修：wire FinishUsage 扩展 cache_read_tokens/cache_write_tokens/reasoning_tokens；turn.ts 聚合三项总和；tokenUsageOf() 按 disjoint 语义减去缓存拆分。注意 finish 帧是 turn 总和，挂到 finish 所在步（上游 usage 是 per-step 的——见未修偏差 #3） |

## 二、双循环共存模型（组合级，非运行时路由级）

**共存是组合级选择，不是会话级路由。** 依据：

- AgentFactory 槽位排他：`setFactory` 对第二次注册直接抛错
  （上游 `packages/core/agent/src/index.ts:368`，"an agent factory is already registered"）。
  同一进程内 dsh agent-loop 与 lucky-loop 只能活一个。
- lucky 默认组合：lucky-bundle 的 cordis.patch.yml 以 `- id: agent-loop, disabled: true`
  禁用基座层的 agent-loop 行，`@lucky/dsh-loop` 插件占据唯一工厂槽。
- 回到纯 dsh loop 的方式（部署/用户层操作，无需改 lucky 代码）：在 profile 层叠里删掉
  那行禁用、不装载 `@lucky/dsh-bundle`、或自建不含本 bundle 的 profile ——
  dsh agent-loop 插件完整存在且随时可用。
- 曾存在的 `dshLoopSessions`「按前缀路由到 dsh loop」配置是死旋钮：工厂已被禁用，
  命中前缀的会话在 createAgent/resume 里被 throw 且无处可去。已随本次修复删除
  （commit 见 §四；残留的 `dshLoopSessions: []` 配置值仍在 lucky-bundle/cordis.patch.yml，
  schemastery 静默忽略未声明键，功能无害，待 bundle 维护者顺手清掉）。

**lucky 会话与 dsh 原生会话在同一部署里的并存**由双生注册机制承担：
LuckyAgent 通过 `ctx.agents.register()` 挂在工厂旁边，每个 lucky 会话在
ctx.sessions / ctx.agents 双 registry 各有一份登记，dsh web UI 一视同仁地
list / history / trajectory 渲染它们；dsh 原生 loop 创建的会话同样出现在同一
registry 里。这就是「可与 dsh 默认 loop 并存协作」的实际满足形态。

**Deferred（本期不做）**：若未来需要运行时按会话切换 loop，正确路径是把
lucky-loop 工厂内嵌 ReactLoopAgent 构造 + 补齐 dsh LLM adapter 注册
（原 C 方案的工程化），让一个工厂能产出两种驱动。

### 三路径结论

**(a) web UI 新建会话经 LuckyAgent 工厂 — 可用，投影已接通**
- 新会话由工厂 createAgent 创建：sessions.prepare + enter + agents.register，session 在 dsh store 里可见。
- 修复前断路点：这条路径创建的 session 不在 `src/dsh/loop.ts` 的 sessions Map 里，`getDshSession()` 返回 null，全部投影函数静默早退 —— dsh 日志只有 user/message（插件 drive 里手动记的那次）。
- 修复后：`ensureLuckyAgent` 先查 `ctx.sessions.get(sid)` / `ctx.agents.get(sid)`，工厂已发布的直接复用（re-prepare 会抛 "already exists"），投影从此接通。插件 drive() 里重复的 dshUserMessage 已删（runMessage→ensureLuckyAgent 统一记）。

**(b) `dshLoopSessions` 运行时路由 — 死旋钮，已删除**
- 见上文共存模型一节。裁决记录：team-lead 采纳方案 A（删旋钮），deferred 方向留档。

**(c) lucky 会话双生注册出现在 ctx.agents → list/history/trajectory 可渲染 — 可用**
- ensureLuckyAgent 注册的 agent 带 id=session id，ctx.sessions/agents 双 registry 都有登记。
- 注意：TUI/dsh 直驱（agent.followup→drive→invoke）与 HTTP /chat 并发驱动同一会话时靠 engine 的 inflight gate 串行化，事件不会交错。

## 三、step 划分语义核对

上游不变量：一个 step = 一次模型请求 + 它请求的全部工具执行（architecture.md Turn flow）。

lucky 投影的近似：
1. turn 开始 → step 1 打开；
2. 文本/思考 chunk 进当前步；
3. **首个 tool_call 帧到达**（= 该次模型请求已完整结束，工具开始执行）→ 强制 flush 当前步 assistant/message，tool/call、tool/result 落当前步；
4. 完成的 tool result 使 sawTools=true；下一个内容 chunk 或下一个新 call_id → nextStep（关旧开新）。

边界 case 核对：
- **并行工具组**：同一批 tool_call 帧共享同一 step ✅（records 按 call_id 去重，同批不触发 nextStep）。
- **工具后无文本直接 finish**：finish 只 flush（已 flushed 则跳过）、closeStep、turn/end ✅ 无空步泄漏。
- **纯文本 turn**：一个 step，finish 时 flush ✅。
- 与上游的差异：上游在 step/end 之后才可能开下一 step，且工具结果作为 user/message 进下一步边界；lucky 把工具结果记在发起它的 step 内（与上游 `executeToolCalls(turn, step, …)` 相同——上游 tool/result 也落在请求它的 step 里 ✅）。

## 四、已修清单

| 修复 | 文件 |
|---|---|
| tool 投影从死的 tool_group 改为真实 tool_call 帧；raw args JSON 直通 | src/dsh/events.ts、src/agents/query/call-model.ts（raw_args 字段） |
| per-step assistant/message flush（含空流 force） | src/dsh/events.ts |
| turn/end reason 从最终 state 映射（aborted/error/completed） | src/dsh/events.ts（dshReasonFromFinalState）、src/agents/query/pipe.ts、tapDshTurn |
| 未完成 tool/call 的合成中止结果 | src/dsh/events.ts（dshTurnEnd 尾部扫描） |
| usage：FinishUsage 扩展 cache/reasoning；disjoint TokenUsage 折算 | src/agents/wire.ts、src/agents/query/call-model.ts、src/agents/query/turn.ts、src/dsh/events.ts（tokenUsageOf） |
| provenance 从 live config 解析（per-session，异步刷新） | src/dsh/events.ts（provenanceBySid + refreshProvenance） |
| 工厂路径投影接通（复用 ctx.sessions/agents 已发布实例） | src/dsh/loop.ts（ensureLuckyAgent） |
| 插件 drive() 双写 user/message 移除 | plugins/lucky-loop/src/index.ts |
| `dshLoopSessions` 死旋钮删除（配置 schema、前缀路由、throw 分支） | plugins/lucky-loop/src/index.ts |

## 五、未修偏差及理由

1. **`request/header` / `request/context` 不投影**。这两类 log-only 事件要求 EpochHeader（config+system+tools 快照）；lucky 的系统提示词/工具集在线框流里没有对应载体，伪造会污染 headerEquals 变更检测。影响：dsh 侧 requestHeader()==undefined，session 重构走 derived-history 兜底，不影响渲染。
2. **`interrupted: true` 标记缺失**。abort 时 lucky 直接 end turn，没有把已交付的前缀单独 finalize 成 interrupted assistant/message（我们的 flush 在 turnEnd 里统一做，标记丢失）。影响：dsh UI 无法区分"中断截断"与"正常空消息"；低危。
3. **usage 是 turn 总和而非 per-step**。上游每步 assistant/message 挂该步 usage；lucky 的 finish 帧只带 turn 总和，投影挂在最后一步。影响：dsh 侧 per-step token 曲线不准，总量准确。需要 loop 把 per-call usage 透传到线框才能根治（涉及 wire 协议扩展，超出本任务最小管道边界）。
4. **首条 assistant/message 的 provenance 可能仍是占位符**。refreshProvenance 是 fire-and-forget 异步；若首条消息在解析落地前 flush，source 还是 {lucky, lucky-agent}。低危：第二条消息起必然正确。
5. **tool-call-delta / block-start/block-end 不投影**。线框 tool_call 是一次性快照帧（args 聚合完成后才发），没有逐 delta 载体；assistant/chunk 因此缺 tool-call-delta 类型。影响：dsh 回放看不到工具参数的流式过程，只见最终调用。协议级差异，不改前端就无解。
6. **tool/result.error.code 是合成码**（TOOL_ERROR / ABORTED_BEFORE_DISPATCH）。上游用工具内部错误的真实 info{name,code}；lucky ToolMessage 只有字符串 content，无结构化错误身份。影响：dsh 错误分类统计粒度粗。
7. **sourceEventSeqs 未携带**。上游 surface 事件引用来源 chunk/call 的 seq；投影层的 append() 包装吞掉了返回的 event.seq。机械上可修（让包装返回 seq 并记录），但收益仅限 dsh UI 的溯源展示，暂缓。
8. **max-tokens / interrupted 两种 turn/end reason 永不产生**。lucky loop 没有 output-token ceiling 检测（上游 BlockAssembler.finish.kind==='max-tokens'），进程崩溃恢复也不归投影管。影响：这两种原因的 turn 在 lucky 下显示为 completed/error。

## 六、验证

- `npm run typecheck` 绿；`npm run build`（tsc -p tsconfig.build.json）绿；`node scripts/build-plugins.mjs` 五个插件全绿。
- 静态走查覆盖三条驱动路径（HTTP /chat pipe、headless sync 的 tapDshTurn、插件 drive→invoke）。
