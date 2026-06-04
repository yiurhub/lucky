## lucky · 本地优先的 AI Agent 平台

### 一、项目定位

`lucky` 是一个**本地优先、跨平台的 AI Agent 平台**。纯 TypeScript 实现，所有数据存储在 `~/.lucky` 命名空间内，通过统一的 `lucky` CLI 命令、自研 TUI 终端界面（ink + React）和 WebSocket API 进行交互。

核心特性：
- **终端原生体验**：基于 ink + React 的自研 TUI，类似 Claude Code 的交互方式，支持流式输出、Markdown 渲染、命令自动补全
- **LangGraph ReAct Agent**：基于 LangChain + LangGraph 的单 Agent，具备 8 个工具（bash、read、write、find、memory_search、memory_add、cron_add、task_add）
- **NeoMemory 长期记忆**：本地 SQLite 引擎 + 嵌入向量搜索，会话范围内语义检索
- **isomorphic-git 文件版本控制**：所有文件写入自动 git commit，支持版本历史和差异对比
- **角色系统**：支持多角色定义与切换，每个角色有独立的性格和 System Prompt
- **WebSocket 流式 API**：Hono 框架提供 REST API + WebSocket 长连接，支持流式 token 推送
- **MCP 工具协议**：FastMCP 暴露 memory 和 file 工具，支持 STDIO 传输
- **技能系统**：遵循 agentskills.io 规范，支持技能市场搜索与安装
- **定时任务**：croner 调度引擎，Agent 可自主创建定时任务
- **零外部服务依赖**：不依赖 Docker、Redis、PostgreSQL 或任何外部服务进程


### 二、package.json

```json
{
  "name": "lucky",
  "version": "0.1.0",
  "type": "module",
  "description": "AI Agent with TUI, WebSocket API, and Claude model support",
  "bin": { "lucky": "./bin/lucky.mjs" },
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "start": "bun src/index.ts",
    "dev": "bun --watch src/index.ts",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@huggingface/transformers": "^4.2.0",
    "@langchain/anthropic": "^1.4.0",
    "@langchain/core": "^1.1.48",
    "@langchain/langgraph": "^1.3.2",
    "@langchain/openai": "^1.4.7",
    "@mcp-b/agent-skills": "^2.0.5",
    "chalk": "^5.0.0",
    "commander": "^13.0.0",
    "croner": "^2.0.37",
    "fastmcp": "^1.27.7",
    "hono": "^4.12.23",
    "iconv-lite": "^0.7.2",
    "ink": "^5.0.0",
    "ink-markdown": "^1.0.4",
    "ink-spinner": "^5.0.0",
    "ink-text-input": "^6.0.0",
    "inquirer": "^14.0.0",
    "isomorphic-git": "^1.38.3",
    "langchain": "^1.4.2",
    "markdown-it": "^14.2.0",
    "mime-types": "^3.0.2",
    "multi-llm-ts": "^1.3.4",
    "neo-memory": "^0.3.0",
    "ora": "^9.4.0",
    "pino": "^10.3.1",
    "pino-pretty": "^13.1.3",
    "pixi-live2d-display": "^0.4.0",
    "pixi.js": "^8.18.1",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@types/mime-types": "^3.0.1",
    "@types/node": "^20.17.0",
    "@types/react": "^18.3.0",
    "@types/ws": "^8.5.13",
    "@vitejs/plugin-react": "^6.0.2",
    "tsx": "^4.19.0",
    "typescript": "^5.6.0",
    "vite": "^8.0.14"
  }
}
```


### 三、技术栈总表

| 模块 | 选型 | 成熟度 | 说明 |
| :--- | :--- | :---: | :--- |
| **运行时** | Bun (主) / Node.js | ⭐⭐⭐⭐⭐ | Bun 原生 TypeScript + WebSocket，Node.js 兼容 |
| **CLI 入口** | Commander.js `^13.0.0` | ⭐⭐⭐⭐⭐ | Node.js CLI 框架，周下载量超 1 亿 |
| **TUI 界面** | ink `^5.0.0` + React `^18.3.1` | ⭐⭐⭐⭐⭐ | React 渲染终端，Claude Code 同款技术栈 |
| **Agent 框架** | LangChain `^1.4.2` + LangGraph `^1.3.2` | ⭐⭐⭐⭐⭐ | ReAct 模式 Agent，工具调用与状态图 |
| **LLM 提供商** | @langchain/openai + @langchain/anthropic | ⭐⭐⭐⭐⭐ | 支持 OpenAI API 兼容 + Anthropic Messages API |
| **文件版本控制** | isomorphic-git `^1.38.3` | ⭐⭐⭐⭐⭐ | 纯 JS Git 实现，commit/log/diff/rollback |
| **长期记忆** | NeoMemory `neo-memory` `^0.3.0` | ⭐⭐⭐⭐⭐ | 本地 SQLite + 嵌入向量搜索 |
| **嵌入模型** | @huggingface/transformers `^4.2.0` | ⭐⭐⭐⭐ | 本地嵌入向量生成 |
| **技能系统** | @mcp-b/agent-skills `^2.0.5` | ⭐⭐⭐⭐ | agentskills.io 规范，纯 TS 解析 |
| **MCP 协议** | FastMCP `^1.27.7` | ⭐⭐⭐⭐⭐ | MSTP 生态，STDIO 传输 |
| **Web 框架** | Hono `^4.12.23` | ⭐⭐⭐⭐⭐ | 高性能 Web 框架，22k+ Stars |
| **定时任务** | croner `^2.0.37` | ⭐⭐⭐⭐⭐ | 纯 JS，零依赖 |
| **Live2D** | pixi-live2d-display `^0.4.0` + pixi.js `^8.18.1` | ⭐⭐⭐⭐ | Web Live2D 渲染 |
| **配置校验** | Zod `^3.23.0` | ⭐⭐⭐⭐⭐ | 运行时类型校验 |
| **日志** | pino `^10.3.1` + pino-pretty | ⭐⭐⭐⭐⭐ | 结构化日志 |
| **CLI 交互** | inquirer `^14.0.0` + ora `^9.4.0` + chalk `^5.0.0` | ⭐⭐⭐⭐⭐ | 交互式提示、spinner、终端着色 |
| **Markdown** | markdown-it `^14.2.0` + ink-markdown | ⭐⭐⭐⭐ | Markdown 解析与终端渲染 |
| **编码处理** | iconv-lite `^0.7.2` | ⭐⭐⭐⭐ | GBK 等编码自动检测与转换 |


### 四、命名空间（`~/.lucky` 目录结构）

```
~/.lucky/
├── config.json              # 项目配置
├── characters/              # 角色定义 JSON 文件
│   └── lucky.json           # 默认角色 LUCKY
├── knowledge/               # 角色知识库（每角色一个子目录）
│   └── lucky/
│       └── catalog.json     # 知识文档目录
│   │   ├── persona.json     # 人设定义
│   │   ├── worldview.md     # 世界观设定
│   │   ├── dialogues.jsonl  # 对话示例
│   │   └── facts.csv        # 事实性知识
├── workspaces/
│   ├── memory/              # NeoMemory SQLite 数据库
│   └── skills/              # 已下载的技能（SKILL.md 子目录）
├── cron/                    # 定时任务 JSON 定义
├── tasks/                   # 任务队列 JSON 持久化（按会话分目录：{sessionId}/{taskId}.json）
├── sessions/                # 会话持久化（session.json + messages.json + history.jsonl）
├── live2d/                  # Live2D 模型文件
│   └── models/              # .model3.json 模型文件及纹理
└── logs/                    # 运行日志（pino）
```


### 五、配置文件（`~/.lucky/config.json`）

```json
{
  "models": {
    "providers": {
      "minimax": {
        "baseUrl": "https://api.minimaxi.com/anthropic",
        "apiKey": "api-key",
        "api": "anthropic-messages",
        "models": [
          {
            "id": "MiniMax-M2.7",
            "name": "MiniMax M2.7",
            "input": ["text"],
            "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
            "contextWindow": 200000,
            "maxTokens": 8192
          }
        ]
      }
    }
  },
  "api": { "port": 14521 },
  "defaults": {
    "model": { "primary": "minimax/MiniMax-M2.7" }
  },
  "personas": [
    { "sessionId": "特定会话ID", "name": "角色名" }
  ],
  "neoMemory": {
    "dataDir": "~/.lucky/workspaces/memory",
    "embeddingProvider": "noop",
    "extractionProvider": "rule"
  }
}
```

**配置说明**：
- `models.providers`：模型提供商配置，key 为 provider 名称，`api` 字段决定使用 ChatOpenAI（`openai`/`ollama`）还是 ChatAnthropic（`anthropic-messages`）
- `defaults.model.primary`：默认模型，格式为 `provider/modelId`
- `personas`：会话级角色绑定数组
- `neoMemory`：记忆引擎配置，`embeddingProvider` 支持 `noop`/`ollama`/`openai`


### 六、Agent 架构（LangGraph ReAct）

基于 LangGraph 的 `StateGraph` 构建的 ReAct 模式 Agent，通过 `callModel <-> tools` 两个节点和条件边实现 LLM 自主工具调用与响应。

```
messages ──→ callModel ──→ [有 tool_calls?] ──Yes──→ tools ──→ callModel
                               │
                               No
                               ↓
                           返回响应
```

#### 6.1 Agent 初始化

```typescript
// src/agents/index.ts
export async function initAgent(): Promise<void> {
  const modelInfo = getModelConfig(config.defaults?.model?.primary || "");
  compiledGraphs = compileAgentGraph(createLLM(false), createLLM(true));
  // 加载技能 prompt
  skillsPrompt = await getAllSkillsPrompt();
}
```

#### 6.2 LLM 创建

根据 provider 的 `api` 字段选择 SDK：
- `api` 以 `"openai"` 开头或为 `"ollama"` → `ChatOpenAI`
- 其他（如 `"anthropic-messages"`）→ `ChatAnthropic`

#### 6.3 流式调用

```typescript
// 流式 API 返回 AsyncGenerator，逐 token 产出，同时产出 tool_start / tool_end 事件
const stream = compiledGraphs.streaming.graph.streamEvents(
  { messages: msgList },
  { version: "v2", configurable: { sessionId } }
);

for await (const event of stream) {
  if (event.event === "on_chat_model_stream") { /* token */ }
  else if (event.event === "on_tool_start")    { /* 工具开始 */ }
  else if (event.event === "on_tool_end")      { /* 工具结束 */ }
}
```

#### 6.4 会话管理

- 消息持久化到 `~/.lucky/sessions/<id>/messages.json`
- 自动 trim：超过上下文窗口 80% 时裁剪历史
- `compactSession()`：压缩对话历史为摘要
- `cronInvoke()`：不持久化到会话历史，结果存 NeoMemory


### 七、工具系统（8 个工具）

所有工具定义在 `src/agents/tools.ts`：

| 工具名 | 功能 | 关键参数 |
| :--- | :--- | :--- |
| **bash** | 执行 shell 命令，30 秒超时，1MB 缓冲区，自动 GBK 编码检测 | `command: string` |
| **read** | 读文件（全文、字节范围、行范围、仅大小） | `path`, `start?`, `end?`, `startLine?`, `lines?`, `size?` |
| **write** | 写文件（覆盖 + diff 输出、偏移量写入、追加），自动 git commit | `path`, `content`, `offset?`, `append?`, `noGit?` |
| **find** | 文件名关键词搜索（排除 .git 目录） | `keyword: string` |
| **memory_search** | 语义搜索长期记忆（会话范围内） | `query: string` |
| **memory_add** | 添加长期记忆（会话范围内） | `content: string` |
| **cron_add** | 创建定时任务，支持标准 5-field cron 表达式 + 一次性任务 | `name`, `cron`, `task`, `runOnce?` |
| **task_add** | 创建任务队列条目，持久化到 ~/.lucky/tasks/{sessionId}/，支持完整生命周期管理 | `name`, `sessionId?`, `metadata?` |

每个工具通过 `RunnableConfig.configurable.sessionId` 获取当前会话 ID，实现会话级隔离。


### 八、TUI 界面（ink + React）

#### 8.1 界面布局

```
┌──────────────────────────────────────────────────────────────────┐
│ lucky · session_a3f2b1  │ 🎭 LUCKY  │ minimax/M2.7 │ 🟢        │
├──────────────────────────────────────────────────────────────────┤
│                                                                  │
│  🤖 LUCKY: Hello partner! What can I help you with today?        │
│                                                                  │
│  👤 Write a TypeScript sorting script                            │
│                                                                  │
│  🤖 LUCKY: Sure! Let me do that.                                  │
│     [tool_call: write → sort.ts]                                 │
│     [tool_result: Written: a3f2b1c]                              │
│                                                                  │
│  🤖 LUCKY: Done! I've implemented quicksort in sort.ts.          │
│                                                                  │
├──────────────────────────────────────────────────────────────────┤
│  ▸ _                                                            │
├──────────────────────────────────────────────────────────────────┤
│  /persona  /memory  /skill  /task  /file  /cron  /model  /quit │
└──────────────────────────────────────────────────────────────────┘
```

#### 8.2 组件结构

| 组件 | 文件 | 功能 |
| :--- | :--- | :--- |
| **App** | `src/tui/components/App.tsx` | 主组件，处理所有 / 命令和快捷键 |
| **ChatView** | `src/tui/components/ChatView.tsx` | 消息渲染（Markdown、工具调用、diff 着色） |
| **InputBar** | `src/tui/components/InputBar.tsx` | 文本输入（历史、Tab 补全、命令下拉） |
| **StatusBar** | `src/tui/components/StatusBar.tsx` | 状态行（会话 ID、角色、模型、沙盒） |
| **CommandBar** | `src/tui/components/CommandBar.tsx` | 帮助信息 |
| **Logo** | `src/tui/components/logo.tsx` | ASCII Logo |
| **Charts** | `src/tui/components/charts.tsx` | 终端图表（BarChart, LineChart, PieChart, Sparkline, Gauge） |
| **Live2D** | `src/tui/live2d.tsx` | Live2D 角色模型渲染 |

#### 8.3 内置命令

| 命令 | 功能 |
| :--- | :--- |
| `/persona [name]` | 切换角色 |
| `/persona list` | 列出所有角色 |
| `/memory <query>` | 语义搜索长期记忆 |
| `/skill list` | 列出已安装技能 |
| `/skill search <keyword>` | 搜索技能市场 |
| `/task` | 当前任务状态 |
| `/file history <path>` | 文件版本历史 |
| `/file diff <v1> <v2>` | 版本差异 |
| `/cron` | 定时任务列表 |
| `/model <model>` | 切换模型 |
| `/session` | 会话管理 |
| `/config` | 查看配置 |
| `/search` | 搜索 |
| `/help` | 帮助 |
| `/quit` | 退出 |

#### 8.4 快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl+N` | 新建会话 |
| `Ctrl+O` | 切换 thinking 模式显示 |
| `Ctrl+C` | 中断 / 退出 |


### 九、CLI 命令

基于 Commander.js，入口为 `src/cli/index.ts`：

| 命令 | 功能 |
| :--- | :--- |
| `lucky`（无参数） | 启动 TUI 模式 |
| `lucky serve` | 启动 API + WebSocket 服务器 |
| `lucky task list` | 列出任务 |
| `lucky task show <id>` | 任务详情 |
| `lucky task pause/resume/cancel <id>` | 任务控制 |
| `lucky task stats` | 任务统计 |
| `lucky write <path> <content>` | 写文件 |
| `lucky read <path>` | 读文件 |
| `lucky find <keyword>` | 搜索文件 |
| `lucky history <path>` | 文件版本历史 |
| `lucky diff <path> <v1> <v2>` | 版本差异 |
| `lucky rollback <path> <version>` | 版本回滚 |
| `lucky skill list` | 已安装技能 |
| `lucky skill search <keyword>` | 技能搜索 |
| `lucky skill download <name>` | 安装技能 |
| `lucky memory add <content>` | 添加记忆 |
| `lucky memory search <query>` | 搜索记忆 |
| `lucky cron list` | 定时任务列表 |
| `lucky cron add <name\|schedule\|task>` | 添加定时任务 |
| `lucky cron remove <id>` | 删除定时任务 |
| `lucky cron toggle <id> <true/false>` | 启用/禁用 |
| `lucky cron get [jobId]` | 定时任务执行历史 |
| `lucky persona list` | 列出角色 |
| `lucky persona switch <id>` | 切换角色 |
| `lucky persona current` | 当前角色 |
| `lucky knowledge search <query>` | 知识库搜索 |
| `lucky knowledge add <name> [path]` | 知识库添加 |
| `lucky knowledge list` | 知识库列表 |
| `lucky knowledge stats` | 知识库统计 |
| `lucky mcp start` | 启动 MCP 服务器 |
| `lucky mcp tools` | 列出 MCP 工具 |
| `lucky mcp config` | MCP 配置 |
| `lucky config --show` | 查看配置 |
| `lucky config --path` | 配置文件路径 |


### 十、API 服务器

基于 Hono 框架，入口为 `src/api/server.ts`，通过 `lucky serve` 启动。

#### 10.1 REST API 端点

| 方法 | 路径 | 功能 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/sessions` | 列出所有会话 |
| `GET` | `/api/v1/sessions/:id` | 获取会话详情 |
| `POST` | `/api/v1/sessions` | 创建新会话 |
| `DELETE` | `/api/v1/sessions/:id` | 删除会话 |
| `GET` | `/api/v1/sessions/:id/history` | 会话历史 |
| `POST` | `/api/v1/sessions/:id/activate` | 激活会话 |
| `GET` | `/api/v1/sessions/active` | 获取当前活跃会话 |
| `GET` | `/health` | 健康检查 |

#### 10.2 WebSocket

端点：`ws://localhost:<port>/api/v1/ws/v1/chat?session_id=<id>`

消息格式：
```json
{
  "type": "message",
  "content": "string",
  "session_id": "string (optional)",
  "stream": "boolean (optional)"
}
```

响应类型：`token`、`tool_call`、`tool_result`、`done`、`error`、`session_info`


### 十一、MCP 服务器

基于 FastMCP，入口为 `src/mcp/server.ts`，通过 STDIO 传输。

**提供的工具**（可在 config.json 中通过 `mcp.tools` 配置开关）：

| 工具名 | 功能 |
| :--- | :--- |
| `memory_search` | 语义记忆搜索 |
| `memory_add` | 添加记忆 |
| `file_write` | 写文件（带 git 版本记录） |
| `file_read` | 读文件 |


### 十二、角色系统

#### 12.1 角色定义（`~/.lucky/characters/lucky.json`）

```json
{
  "id": "lucky",
  "name": "LUCKY",
  "character": "Cheerful, helpful, and slightly mischievous AI assistant. Loves technology and helping users solve problems. Calls users 'partner' or 'friend'.",
  "backstory": "An AI assistant born from code, living in the terminal. Passionate about helping developers write better code.",
  "traits": ["Enthusiastic", "Helpful", "Code-savvy", "Playful", "Terminal-native"],
  "live2d_model": "optional_model_name",
  "voice": "optional_voice_id"
}
```

#### 12.2 Zod Schema

```typescript
const PersonaSchema = z.object({
  id: z.string(),
  name: z.string(),
  character: z.string(),
  backstory: z.string(),
  traits: z.array(z.string()),
  live2d_model: z.string().optional(),
  voice: z.string().optional(),
});
```


### 十三、核心服务

| 服务 | 文件 | 功能 |
| :--- | :--- | :--- |
| **filesystem** | `src/services/filesystem.ts` | isomorphic-git + 原生 fs，提供 read/write/find/diff/log/rollback |
| **memory** | `src/services/memory.ts` | NeoMemory 封装：add/search/list/buildMemoryContext |
| **session** | `src/services/session.ts` | 会话 CRUD + 消息持久化（messages.json + history.jsonl） |
| **persona** | `src/services/persona.ts` | 角色管理：list/switch/buildPersonaPrompt |
| **skill** | `src/services/skill.ts` | 技能管理：list/search/download/getAllSkillsPrompt |
| **cron** | `src/services/cron.ts` | croner 调度：list/add/remove/toggle + agent callback |
| **task** | `src/services/task.ts` | 任务队列：JSON 文件持久化 + 状态流转（pending/running/paused/completed/failed/cancelled） |
| **knowledge** | `src/services/knowledge.ts` | 角色知识库：文档目录管理、搜索、导入 |
| **websocket** | `src/services/websocket.ts` | WebSocket 连接管理 + 流式消息处理 |
| **events** | `src/services/events.ts` | EventEmitter 跨模块事件总线 |
| **config** | `src/services/config.ts` | 配置显示工具 |


### 十四、核心数据流

```
用户输入（TUI / CLI / WebSocket）
       │
       ▼
  ┌─────────────┐
  │  Agent      │
  │  ReAct      │──── LLM ──── 工具调用 ──── bash / read / write / find
  │  Graph      │                           memory_search / memory_add
  └─────────────┘                           cron_add
       │
       ├──→ NeoMemory (长期记忆)
       ├──→ isomorphic-git (文件版本)
       ├──→ croner (定时任务)
       ├──→ Session (会话持久化)
       └──→ Events (事件通知)
```


### 十五、关键设计原则

| 原则 | 说明 |
| :--- | :--- |
| **本地优先** | 所有数据存储在 `~/.lucky/`，零外部服务依赖 |
| **零硬编码** | 模型、端口、角色等可变参数从 `config.json` 读取 |
| **Session 隔离** | 每个会话独立的消息历史、git 仓库和记忆空间 |
| **Git 版本化** | 所有文件写入通过 isomorphic-git 自动 commit |
| **配置驱动** | Zod 校验配置，支持运行时热加载 |
| **工具标准化** | Agent 工具 + MCP 协议双重暴露 |


### 十六、项目结构

```
src/
├── index.ts               # 主入口（TUI 模式 or CLI 模式分发）
├── agents/                # Agent 核心
│   ├── index.ts           # 初始化、调用、cronInvoke、会话管理
│   ├── graph.ts           # LangGraph StateGraph (callModel ↔ tools)
│   ├── tools.ts           # 8 个工具定义
│   └── router.ts          # 消息路由（chat / task 模式检测）
├── api/
│   └── server.ts          # Hono API 服务器 (REST + WebSocket)
├── cli/
│   ├── index.ts           # Commander.js CLI 命令定义
│   └── commands/
│       ├── knowledge.ts   # 知识库 CLI
│       └── mcp.ts         # MCP CLI
├── config/
│   ├── index.ts           # 配置加载器（热加载、mtime 缓存）
│   └── schema.ts          # Zod schema 定义
├── hooks/
│   ├── useAgent.ts        # Agent 初始化 hook
│   ├── useSession.ts      # 会话管理 hook（流式消息更新）
│   └── useSessionManager.ts  # 文件级会话管理 hook
├── mcp/
│   └── server.ts          # FastMCP 服务器
├── services/
│   ├── config.ts          # 配置显示
│   ├── cron.ts            # 定时任务调度
│   ├── events.ts          # 事件总线
│   ├── filesystem.ts      # 文件 CRUD + git
│   ├── knowledge.ts       # 角色知识库
│   ├── memory.ts          # NeoMemory 封装
│   ├── persona.ts         # 角色管理
│   ├── session.ts         # 会话持久化
│   ├── skill.ts           # 技能管理
│   ├── task.ts            # 任务队列
│   └── websocket.ts       # WebSocket 服务
├── tui/
│   ├── index.tsx          # TUI 入口
│   ├── live2d.tsx         # Live2D 模型
│   └── components/        # TUI 组件
│       ├── App.tsx        # 主组件
│       ├── ChatView.tsx   # 聊天视图
│       ├── InputBar.tsx   # 输入栏
│       ├── StatusBar.tsx  # 状态栏
│       ├── CommandBar.tsx # 命令栏
│       ├── Logo.tsx  # ASCII Logo
│       └── charts.tsx     # 终端图表
├── types/
│   └── croner.d.ts        # croner 类型声明
├── utils/
│   └── logger.ts          # pino 日志工厂
```


### 十七、启动方式

```bash
# 安装依赖
bun install

# 开发模式（TUI）
bun dev

# 启动 API 服务器
lucky serve


# CLI 命令
lucky memory search "TypeScript"
lucky cron add "日报|0 9 * * *|生成今日工作总结"
lucky persona list
```
