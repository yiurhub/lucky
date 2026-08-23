# 审批 / Ask 双模式切换（审批 surface）

## 配置项

`~/.lucky/config.json`：

```jsonc
{
  "interaction": {
    "approval": { "surface": "window" },  // "window" | "inline"
    "ask":      { "surface": "window" }   // "window" | "inline"
  }
}
```

| 值 | 行为 |
|---|---|
| `window`（默认） | OS 弹窗（独立审批窗口 / 询问窗口）与 dsh 内联卡片**双通道竞速**：先答者胜，另一通道经 AbortSignal 撤回 |
| `inline` | **只走 dsh 单通道**（Agents 窗口 composer takeover 卡片），不弹任何 OS 窗口 |

- Schema 校验：`src/config/schemas.ts`（`interaction.approval.surface` / `interaction.ask.surface`，enum 硬校验）。
- 默认值：`src/config/defaults.ts`（两处均 `window`）。
- 后端读写路由：
  - 读：`GET /api/v1/config/export`（全量 config）。
  - 写：`PUT /api/v1/config/interaction-surface`，body `{ "approval": "inline", "ask": "inline" }`（两项均可选）。走 load → mutate → `writeConfig` → `reloadConfig` 的既有模式。
- 前端开关：设置 → 权限面板顶部「审批/询问展示方式」下拉（`approval-surface-switch.tsx`），approval 与 ask 同步切换。

### 热生效机制

park 是每次新发生的事件；挂接点在**每次 park 时调用 `loadConfig()` 现读**（`pipe.ts` 的 `approvalSurface()` / `askSurface()`），不在模块加载期缓存。config.json 的 mtime watcher（2s 轮询）保证写盘后进程内配置即时更新，因此切换后**下一个 park 即用新模式，无需重启或刷新前端**。已验证 mtime 变更后 fresh read 立即可见新值。

## 两模式行为矩阵

| 场景 | window（默认） | inline |
|---|---|---|
| pet 对话流发起审批 | SSE 发 `permission` 帧 → sse-client 开 OS 弹窗；同时 dsh 卡片就绪；先答者胜，败方撤回 | **不发 permission 帧**（后端不发开窗事件），SSE 静默结束该响应；dsh 卡片决策经 driveResume 驱动 engine.resume() 续跑 |
| agents 窗口（dsh UI）发起 | dsh 卡片直接答（waterfall），胜则驱动 resume；OS 弹窗仍可用作第二通道 | 仅 dsh 卡片（agents 窗口本来就在用 dsh UI，行为不变） |
| 子代理 / cron / task（inlineParks 路径） | `approval:pending` 总线事件照发（TUI 可见）；raceAsk/raceApproval 双通道竞速 | 总线事件照发（TUI 可见状态）；只等 dsh 卡片；5 分钟 INLINE_PARK_TIMEOUT 兜底不变 |
| unattended（cron/task 无头） | 本就不弹窗、自动拒绝 —— 不受此配置影响 | 同左 |
| dsh host 未启动 / 无 twin | dshSubmit* 返回 null，OS 弹窗单通道兜底，行为同旧版 | dsh 返回 null → 无应答通道：非 inline 路径 turn 挂起等待（resumeTurn 可救），inlineParks 路径由 5 分钟超时 abort。**inline 模式要求 dsh host 存活** |
| Esc / 关闭弹窗 | approval=deny；ask=空 answers（no-answer） | 无弹窗可关；dsh 卡片关闭 = ASK_CANCELLED → deny/no-answer |

## 生命周期场景表

创建 → 等待 → 决议各环节两模式均覆盖：

| 环节 | window | inline |
|---|---|---|
| 创建 | pipeTurn 发帧 + dshApprovalLoop/dshAskLoop 提交 waterfall；submission 进 pendingSubmissions 追踪表 | inlineApproval/inlineAsk(drive=true) 提交；同样进追踪表 |
| 通过 | behavior=allow（accept-session 附 destination=localSettings 写权限规则） | dsh allowed-once → mapApprovalOutcome → allow |
| 拒绝 | deny（feedback='rejected'） | rejected/cancelled/unavailable 均 fail-closed → deny |
| 取消 | 关窗 = deny；abortSuspendedTurn resolve(undefined) 终止 turn | cancelDshSubmissions(sid) abort controller；dsh 侧 resolved 帧 |
| 超时 | 无显式超时（用户主权）；inlineParks 路径 5 分钟兜底 | 同左（inlineParks）；非 inline 路径无超时（卡片常驻直到决议） |
| 新消息顶掉 pending | abortSuspendedTurn → resolve(undefined)，旧 turn 终止 | 同一机制，另加 resumeTurn 内 cancelDshSubmissions 撤卡 |

### 切换语义（pending 请求归属）

**pending 请求按发起时的模式走完，新请求用新模式。**

实现依据：surface 在 park 时读取一次并决定该次 park 的通道集合；已挂起的 park 不再重读配置。具体地：

- window 模式下发起、切到 inline：已弹的 OS 窗口仍然有效（其 verdict 经正常 resume 路径落地），dsh 卡片仍在竞速；不会有新弹窗出现。
- inline 模式下发起、切到 window：该 park 只等 dsh 卡片；新的 park 会恢复双通道。
- 切换瞬间不中断任何已存在的 pending 提交（AbortController 只在「被别家先答」时触发）。

## 与 dsh 插件体系的兼容

- inline 模式完全复用 dsh 官方交互面：`ctx.approval.request()`（user-approval waterfall，outcome 词表 allowed-once/rejected/cancelled/unavailable，fail-closed）+ `ctx.userQuestions.ask()`（ui-user-questions provider → composer takeover 卡片）。lucky 侧只做 outcome→ResumeValue 映射，不绕过任何 dsh seam。
- window 模式的双通道竞速同样经由这两个官方 seam 提交，只是额外并联了 OS 弹窗通道；dsh 侧审计记录（approval/asked+decided）两种模式下都完整落盘。

## 数据流互通

- 决策回流统一走 `engine.resume(sid, { resume })`（driveResume）或前端 `POST /api/v1/chat` 带 `resume` —— 两条路径都汇入同一个 deferred resolve。
- resumed stream 的 chunk 经 pipeTurn 的 `dshSinkChunk` 投影进 dsh twin 日志，agents 窗口的会话记录保持完整（含审批前后的工具轨迹）。
- mirror 守卫（app.tsx approval:verdict/ask:reply 处理器）：`takePendingApprovalSession()` + `wasLastStreamInterrupted()` 逻辑未动；inline 模式下后端根本不发开窗事件，pet 侧不可能误抢。

## 弹窗组件核对表（dsh 原版 vs lucky 弹窗）

只核对记录，样式层归 A5/A7。

| 维度 | dsh ApprovalPanel（composer takeover） | lucky approval-window.tsx | 差异结论 |
|---|---|---|---|
| 按钮集合 | Refuse / Allow once（2 键） | 拒绝 / 仅本次批准 / 批准并不再询问（3 键） | lucky 多 accept-session（CC parity 的 don't-ask-again，落 local 层规则）——功能超集，保留 |
| 结果词表 | allowed-once / rejected | allow-once / accept-session / deny(+reject option) | lucky 侧更丰富；桥映射层已覆盖（accept-session 在 lucky 侧本地生效，dsh 收 allowed-once） |
| 标题区 | amber waiting strip + justification headline | Titlebar(dialog) + 工具名 + risk 徽章 + reason | 形态不同（卡片 vs 窗口），信息等价 |
| 参数/diff | command line（仅 bash 家族 args.command） | 结构化 ArgsView（递归 typed rows）+ Shiki diff（懒加载） | lucky 功能超集 |
| 滚动约束 | body 内滚动 cap，按钮恒可达 | approval-scroll 区 + footer 固定 | 等价 |
| one-shot 防重 | answered latch，失败 re-arm | settled ref + busy state | 等价 |
| Esc | 无（web 卡片无 Esc 约定） | Esc = reject（明确不绑 Enter-approve） | lucky 有键盘约定，保留 |
| 关闭纪律 | resolved 帧后 InputBar 回归 | 窗口永不自关，main 在 reply 后 hide | 各自平台惯例，等价 |
| Ask 卡片 | ui-user-questions：分页问答/多选/custom/plan-review intent/跳过=blank item/关闭=ASK_CANCELLED | ask-window.tsx：Tabs 分页/多选/__other__ 自定义/Esc=空 answers | lucky 缺 plan-review intent 渲染（lucky 的 exit_plan_mode 走审批通道而非 ask intent，故不需要）；其余等价 |

## 已修复的桥接缺陷

`dshSubmitAsk` 此前把 `q.id`（ask 工具的问题没有 id 字段 → undefined）作为 dsh 问题的 id，而 ask site 按 `answers[q.question]` 回读 —— 回答永远落不到槽位。现已改为 `id: q.id ?? q.question`，以问题文本为稳定键，round-trip 正确落位。此修复对两种模式都是前置必需。

## 改动文件

**lucky（后端）**
- `src/agents/query/pipe.ts` — surface 读取器 + 两处 park 分支的单通道退化
- `src/dsh/interaction.ts` — inlineApproval/inlineAsk（drive 闭环）+ ask id 键修复
- `src/api/routes/core/config.ts` — PUT /interaction-surface

**lucky-live2d（前端）**
- `renderer/apis/interaction.ts` — 新增 API 模块
- `renderer/ui/settings/approval-surface-switch.tsx` — 新增开关组件
- `renderer/ui/settings/permissions-panel.tsx` — 一行 import + 一处挂载（最小侵入）
