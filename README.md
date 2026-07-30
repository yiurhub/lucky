# lucky

基于 LangChain 的本地 AI Agent：TUI、HTTP API、CLI 三种入口同一套后端服务。配套前端是同级仓 `lucky-live2d`（Electron + Live2D），通过本仓暴露的 HTTP/WS 接口对话。

默认模型 `minimax/MiniMax-M2.7`，默认角色 `lucky`，默认会话 `main`。

## 运行

```bash
npm run typecheck   # tsc --noEmit — 唯一的静态检查；改完即跑
npm run dev         # 启动 TUI（node --import tsx --watch src/index.ts）
npm start           # 单次启动 TUI
npm run serve       # 启动 HTTP API（同 `lucky serve`）
npm run build       # 输出 dist/
node bin/lucky.mjs  # 等价入口（关联到全局时即 `lucky`）
```

**没有测试、没有 lint**，`typecheck` 就是门。

### 三种入口（同一进程 dispatch）

所有入口都走 `src/index.ts`，由 `process.argv` 分派：

| 模式 | 触发 | 说明 |
| --- | --- | --- |
| TUI | 无参数，或 `-s/--session <id>` | Ink + React 终端应用 |
| CLI | 其他参数 | `commander` 子命令，见下表 |
| HTTP | `lucky serve` | Hono 监听 **14521**，API 文档 `/docs`，OpenAPI 规范 `/openapi.json` |

TUI/CLI/Server 都先经过同一份 `initCoreServices()`（`src/services/bootstrap.ts`）：配置、目录、persona、记忆、知识、技能、外部 MCP、agent、cron/task。任何入口特定初始化都加在 `bootstrap`，不要散到 `index.ts`。

### CLI 子命令

```
lucky serve                                 # HTTP API
lucky -s <id> | lucky --session <id>        # TUI 指定会话
lucky task      list|show|pause|resume|cancel|stats  [-s <id>]
lucky write     <path> <content>             [-s <id>]
lucky read      <path>                       [-s <id>]
lucky find      <keyword>
lucky history   <path>                       [-s <id>]
lucky diff      <path> <v1> <v2>             [-s <id>]
lucky rollback  <path> <version>             [-s <id>]
lucky skill     list|search <kw>|install <name>
lucky memory    add|search|list|update|delete|get|history|delete-all [-s <id>]
lucky cron      list|add "name|cron|task"|stop|remove|toggle|get
lucky knowledge ...
lucky mcp       ...
lucky persona|char  list|switch <id>|current
lucky config    [--show | --path]
lucky compact   [sessionId] [-p <prompt>]
```

子命令通过 `await import("@/...")` 按需加载。

## 架构

### 单点初始化

- `src/services/bootstrap.ts` 的 `initCoreServices()` 是唯一初始化入口；TUI/CLI/HTTP 共用。
- 顺序强依赖（按文件内注释序号）：外部 MCP `registerExternalTools()` 必须在 `initAgent()` 之前完成——`ToolNode` 编译时读工具列表。
- 配置用 `src/config/`：Zod 校验、mtime 热加载、自愈（解析失败 → 恢复 `.bak` → 重新生成默认值；写入用 rename 原子替换）。
- `~/.lucky/` 是唯一根目录；每个 service 自己 `mkdir` 子目录。

### Agent 流水线（`src/agents/`）

LangChain 1.x（LLM 客户端 + `BaseMessage` 类型）；LangGraph `StateGraph` 运行时已弃用，换成手搓的 async-generator loop（`loop.ts`）。同一套控制流，三个 LangGraph 原语被移除——`interrupt()`/`Command({resume})`、`Command({goto})`/reducer、`compiled.stream({streamMode})`：

```
callModel ⇄ approveTool ⇄ tools → reviewOutput → {compactContext | finalize}
```

- `state.ts`：`AgentStateType`（messages、`phase`、`pendingApprovals`、累积的 `errors`、`metadata`）。
- `loop.ts`：`runTurn` 直接驱动 `llm.stream()`，自己产出 `StreamChunk`（`message_start`/`token`/`thinking*`/`tool_start`/`tool_end`/`phase`/`error`）。LLM 调用重试 3× 指数退避、单次 120s、共享断路器（5 次限流 → 30s open），全部内联。**无 LangGraph 的中断/恢复**：到审批/ask 点，loop 建一个 deferred promise、yield 一个 `ParkSignal`（`pipeTurn` 拦截它、登记被挂起的 generator、产出对端的 `{type:"interrupt"}`），然后 `await` 那个 deferred；`runResume` resolve 它、**同一个** generator 继续跑——没有 checkpoint 重放，所以中断只浮现一次（旧的"第二次审批卡死"结构性消失）。`ask`/`exit_plan_mode` 在 `executeTools` 里特判（它们原先 body 里调过 `interrupt()`）。
- `nodes.ts`：现在全是纯函数（无 node 工厂）——`compactMessages`、`ensureSystemFirst`、`sanitizeToolMessages`、`computeApprovalDiff`、`rebuildMessage`（把 lc 序列化的 checkpoint 字典还原成活的 `BaseMessage`）。被 `loop.ts` 原样复用。
- `tools.ts`：约 15 个内置工具（`bash`、`read`/`write`/`find`、`memory_*`、`cron_add`、`task_add`、`skill`、`ask`）。`ToolMeta` 装饰器带渲染提示（riskLevel、interactive、showDiff），TUI 和 loop 都消费。`registerExternalTools(extra)` 追加 MCP 工具，按名去重——同名的内置赢。
- `index.ts` 模型选择走 config（`config.defaults.model.primary`，格式 `provider/modelId`）；`api` 字段决定 `ChatOpenAI` vs `ChatAnthropic`。`invoke()` 返回 `string` 或 `AsyncGenerator<StreamChunk>`。`InvokeOptions.unattended: true` 跳过审批（cron/task 路径）。
- `checkpoint.ts`：显式 `persistCheckpoint(threadId, channelValues, metadata)`（工具执行后 + finalize 时各一次）替换 LangGraph 的逐节点自动 checkpoint；`readLatestCheckpoint`/`readCheckpointHistory` 支撑 `getAgentState*`；`syncCheckpoint` 仍写 `messages`/`usage_log`/`messages_fts*` 表。每线程 SQLite 在 `~/.lucky/sessions/<threadId>/checkpoints.db`（WAL）。

### Services（`src/services/`）

| 模块 | 职责 |
| --- | --- |
| `persona.ts` | `initPersona()` 每次启动都用 `DEFAULT_PERSONA` 重写 `~/.lucky/characters/lucky/persona.json`（处理字段过时）；其它角色 ID 一概不动 |
| `config/index.ts` | 单例 `config`；mtime 热加载 + 自愈 |
| `memory.ts` | mem0 包装（默认 Ollama embedder/llm，内存 sqlite 向量库）；按 sessionId（同时是 checkpoint thread id 和 mem0 `agentId`）隔离 |
| `knowledge.ts` | 平铺文件 KB 在 `~/.lucky/knowledge/<charId>/`；只有 `facts.json` 注入系统提示。`qdrant` 只是 mem0 向量库的可选项，不被 knowledge 使用 |
| `skill.ts` | `~/.lucky/workspaces/skills/<name>/SKILL.md`，通过 `@mcp-b/agent-skills` |
| `tts.ts` | 注册式；`"edge"` 用 `msedge-tts`，否则通用 HTTP T2A。每次 `synthesize` 重新读 `apiKey`，支持热轮换 |
| `filesystem.ts` | **名字叫"git"但跟 git 无关**（`noGit` 标志会照实提示）——自定义 sha1 全内容快照，存在 `~/.lucky/file-history/<sessionId>/<pathHash>/<contentHash>@v<n>`。**sha1 必须完整 40 位 hex，绝不截断**（截断会撞历史）。`writeFile` 返回 unified diff |
| `sessions.ts`、`cron.ts` | 会话、croner + 文件监听 |
| `task.ts` | 数据驱动的状态机 |
| `events.ts` | 全局 EventEmitter（`bus`），事件 `CRON_RESULT` / `TASK_RESULT` |
| `mcp-client.ts` | **只连外部 MCP**（config 里 Claude Code 风格的 `mcpServers`），通过 `@langchain/mcp-adapters` `MultiServerMCPClient` 拉工具。每个 server 一个 client，15s 超时，失败跳过——不阻塞 agent |
| `live2d.ts` | Live2D 模型目录、刷新等 |

> **MCP 方向**：lucky 只做 **client**，不做 builtin MCP server；旧 FastMCP server 已删除。

### 前端/后端耦合

- 前端是同级仓 `../lucky-live2d`（独立 git 仓库，独立 `package.json`，electron-vite 根，`renderer/` 在仓库根）。
- 两仓互相绑定，一起演进；任何一边都可以改以匹配另一边。
- 对话走 SSE（`POST /api/v1/chat`）；前端可以传 `tools`（如 `live2d_expression`），后端把这些作为 **passthrough** 工具——schema 暴露给 LLM，真正执行在前端监听 `tool_start` SSE 事件后由前端完成，后端工具体直接返回 stub。

## 磁盘布局（`~/.lucky/`）

```
config.json (+ .bak)            characters/<id>/persona.json
live2d/lucky/                   knowledge/<charId>/{catalog.json,*.md,*.jsonl,facts.json}
workspaces/{memory,skills/}     sessions/<id>/{session.json,history.jsonl,checkpoints.db}
file-history/<sid>/<pathHash>/<contentHash>@v<n>   cron/<id>.json   tasks/<sid>/<id>.json
```

## 约定

- **不要硬编码，也不要过度配置**——只把真正运行时变量（模型、API key、端口、用户可改的路径）放进 config/env。实现内部常量（格式串、算法常量、派生 id）留在代码里；别为了"看起来可配置"挪进 config。
- **不要重复造**——有就用；加新抽象前先看有没有现成的。
- **代码尽量精简**——一行能解决就一行；别写废话注释、别为"将来可能用得上"搭脚手架。
- **Windows 优先假设**：`bash`/`read` 带 GBK 回退、`chcp 65001`（启动时设置控制台编码）、Git Bash（`findGitBash()` + MSYS 环境变量防路径篡改）解压 skill（`public/live2d/model.zip`）、skill 安装时 CRLF 处理。
- **注释写机制，不写具体值**——别绑特定 Live2D 部位、动作、模型名，别写"参考 XXX 文件"。

## HTTP API 速查

- `lucky serve` → `http://localhost:14521`
- `/docs` — Scalar API 文档
- `/openapi.json` — OpenAPI 3 规范
- `/api/v1/chat` — SSE 流式对话

路由模块在 `src/api/routes/`：`chat`、`config`、`cron`、`health`、`mcp`、`models`、`personas`、`providers`、`registries`、`sessions`、`skills`、`tasks`、`tools`、`tts`、`usage`。事件走 `ws-events.ts`。

## 前端

主前端在同级仓 [`lucky-live2d`](https://example.com/lucky-live2d)（占位链接）。其它前端（CLI、TUI、第三方）只要遵守上面的 `tools` passthrough 约定即可。
