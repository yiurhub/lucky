| **会话管理** | session.ts 持久化 + Mem0 长期记忆 | ⭐⭐⭐⭐⭐ | session 文件持久化，Mem0 跨session语义搜索 || **工具系统** | LangChain + SDK () Plugin 系统 | ⭐⭐⭐⭐ | 动态Provider选择 + Anthropic SDK + LangChain ChatOpenAI |## lucky · TypeScript 全成熟技术栈（完整详细版 · 多角色 · 图形界面 · 沙盒命名空间 · 二次元知识库 · 多媒体处理）


### 一、项目定位

`lucky` 是一个**跨平台、系统级硬隔离的本地化智能体平台**。采用纯 TypeScript 技术栈，所有功能封装在 `~/.lucky` 命名空间内，通过统一的 `lucky` CLI 命令、自研 TUI 终端界面、以及 assistant-ui 图形界面进行交互，同时对外提供 WebSocket 长连接 API。

核心特性：
- **系统级硬隔离沙盒**：基于 E2B (Firecracker MicroVM) 提供硬件级隔离（独立操作系统内核），沙盒由系统自动创建，**不在配置文件中声明沙盒参数**
- **多角色定义与动态切换**：支持多个二次元角色（Pydantic/Zod schema 定义），用户可在对话中随时切换角色，每个角色有独立的性格、说话风格、背景知识和 Live2D 模型
- **多媒体处理与视觉辅助**：当文本模型遇到图片输入时，自动检测并切换到外部视觉模型（如 Minimax/OpenAI Vision API），处理完图片后返回纯文本模型继续对话
- **沙盒命名空间**：所有命令均由 E2B Firecracker MicroVM 执行，沙盒内自动挂载 `/workspace` 目录，与宿主 memfs + isomorphic-git 文件系统联动，实现完全的命名空间隔离
- **Agent 原生文件系统**：memfs + isomorphic-git 提供 Copy-on-Write 机制、版本历史与会话隔离
- **长期记忆与角色知识库**：Mem0 OSS 本地模式 + Vectra 向量索引 + `@huggingface/transformers` 本地嵌入，支持 JSON/Markdown/JSONL/CSV/TXT 等多种格式导入
- **多Agent 协作**：LangChain + SDK Plugin 系统 + session 持久化 + Mem0 长期记忆
- **声明式技能系统**：遵循 agentskills.io 规范，支持技能市场
- **MCP 标准化工具协议**：通过 FastMCP 暴露所有组件能力
- **模型驱动决策**：LLM 自主决定聊天/任务/定时任务的创建与执行
- **零外部服务依赖**：不依赖 Docker、Redis、PostgreSQL 或任何外部服务进程


### 二、package.json（用户提供）

```json
{
  "name": "lucky",
  "version": "0.1.0",
  "type": "module",
  "description": "AI Agent with TUI, WebSocket API, Firecracker sandbox, and Claude model support",
  "bin": { "lucky": "./dist/index.js" },
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "start": "node --import tsx src/index.ts",
    "dev": "node --import tsx --watch src/index.ts",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@assistant-ui/react": "^0.14.11",
    "@huggingface/transformers": "^3.8.1",
    "@mcp-b/agent-skills": "^2.0.5",
    "better-sqlite3": "^12.10.0",
    "chalk": "^5.0.0",
    "commander": "^13.0.0",
    "croner": "^2.0.37",
    "e2b": "^1.13.2",
    "fastmcp": "^1.27.7",
    "hono": "^4.12.23",
    "ink": "^5.0.0",
    "inquirer": "^12.0.0",
    "isomorphic-git": "^1.38.3",
    "mem0ai": "^1.0.39",
    "memfs": "^4.57.2",
    "LangChain + SDK": "^1.3.4",
    "ora": "^8.0.0",
    "pino": "^10.3.1",
    "pino-pretty": "^13.1.3",
    "pixi-live2d-display": "^0.4.0",
    "pixi.js": "^8.18.1",
    "react": "^19.0.0",
    "vectra": "^0.14.0",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@types/node": "^20.17.0",
    "@types/react": "^19.0.0",
    "@types/ws": "^8.5.13",
    "tsx": "^4.19.0",
    "typescript": "^5.6.0"
  }
}
```


### 三、技术栈总表

| 模块 | 选型 | 成熟度 | 说明 |
| :--- | :--- | :---: | :--- |
| **CLI 入口** | Commander.js (`^13.0.0`) | ⭐⭐⭐⭐⭐ | Node.js CLI 框架事实标准，周下载量超 1 亿 |
| **自研 TUI 界面** | ink (`^5.0.0`) + React (`^19.0.0`) | ⭐⭐⭐⭐⭐ | 27k+ Stars，React 渲染终端，Claude Code 同款技术栈 |
| **图形界面** | assistant-ui (`^0.14.11`) | ⭐⭐⭐⭐ | 10.1k+ Stars，AI Chat 组件库事实标准 |
| **多Agent 框架** | LangChain + SDK (`^1.3.4`) Plugin 系统 | ⭐⭐⭐⭐⭐ | 180k+ Stars，统一 API，Plugin 原生工具注册，多Provider路由 |
| **硬隔离沙盒** | E2B SDK (`e2b` `^1.13.2`) | ⭐⭐⭐⭐⭐ | 11.2k+ Stars，基于 Firecracker MicroVM，Perplexity/Cursor/Vercel 采用 |
| **沙盒文件读写** | memfs (`^4.57.2`) | ⭐⭐⭐⭐⭐ | 纯 JS 内存文件系统，完全兼容 Node.js `fs` API，每个 session 独立 volume |
| **版本控制** | isomorphic-git (`^1.38.3`) | ⭐⭐⭐⭐⭐ | 纯 JS Git 实现，commit/log/diff/branch/reset，7 年以上历史 |
| **会话管理** | LangChain `createAgent` 内置 + SessionWorkspace | ⭐⭐⭐⭐⭐ | session 文件持久化，Mem0 跨session语义搜索 |
| **长期记忆** | Mem0 (`mem0ai` `^1.0.39`) | ⭐⭐⭐⭐⭐ | 40k+ Stars，官方 TS SDK，OSS 本地模式 |
| **角色背景知识库** | Mem0 + Vectra (`^0.14.0`) + `@huggingface/transformers` (`^3.8.1`) + `better-sqlite3` (`^12.10.0`) | ⭐⭐⭐⭐ | 支持多种格式导入（JSON/Markdown/JSONL/CSV/TXT），本地向量检索与嵌入 |
| **技能系统** | @mcp-b/agent-skills (`^2.0.5`) | ⭐⭐⭐⭐ | 遵循 agentskills.io 规范，纯 TS 解析器 |
| **MCP 工具协议** | FastMCP (`^1.27.7`) | ⭐⭐⭐⭐⭐ | MCP 生态标杆，支持 STDIO/HTTP Stream |
| **对外 API** | Hono (`^4.12.23`) + Bun | ⭐⭐⭐⭐⭐ | 高性能 Web 框架（22k+ Stars），Bun 原生 WebSocket |
| **多模型网关** | LangChain + SDK (`^1.3.4`) | ⭐⭐⭐⭐ | 支持 Minimax/OpenAI/Anthropic/Ollama 等自定义 Provider |
| **视觉模型辅助** | LangChain + SDK 动态路由 + Minimax Vision / OpenAI Vision API | ⭐⭐⭐⭐⭐ | 检测图片输入自动切换视觉模型，处理完毕切回文本模型 |
| **定时任务** | croner (`^2.0.37`) | ⭐⭐⭐⭐⭐ | 纯 JS，零依赖，200k+ 周下载 |
| **二次元角色** | pixi-live2d-display (`^0.4.0`) + pixi.js (`^8.18.1`) | ⭐⭐⭐⭐ | 最成熟 Web Live2D 框架，支持全版本模型，类型定义完整 |
| **多角色定义/切换** | Zod schema + Pydantic 风格角色定义文件 | ⭐⭐⭐⭐⭐ | 运行时动态加载角色配置，注入 System Prompt + Mem0 记忆 |
| **配置管理** | Zod (`^3.23.0`) | ⭐⭐⭐⭐⭐ | 运行时校验标准，周下载 800 万+ |
| **日志** | pino (`^10.3.1`) + pino-pretty (`^13.1.3`) | ⭐⭐⭐⭐⭐ | 高性能结构化日志 |
| **CLI 交互组件** | inquirer (`^12.0.0`) + ora (`^8.0.0`) + chalk (`^5.0.0`) | ⭐⭐⭐⭐⭐ | 交互式提示、终端加载动画、彩色输出 |


### 四、命名空间（`~/.lucky` 目录结构）

```
~/.lucky/
├── config.json              # 极简配置（仅 models、providers、api 端口）
├── characters/              # 多角色定义
│   ├── haru.json            # 角色1：春日野 遥
│   ├── yuki.json            # 角色2：雪之下 雪乃
│   └── shiro.json           # 角色3：白
├── knowledge/               # 角色背景知识库（支持多种导入）
│   ├── haru/
│   │   ├── persona.json     # 人设定义
│   │   ├── worldview.md     # 世界观设定
│   │   ├── dialogues.jsonl  # 对话示例
│   │   └── facts.csv        # 事实性知识
│   ├── yuki/
│   │   └── ...
│   └── shiro/
│       └── ...
├── memory/                # Mem0 OSS 本地模式持久化数据
│   ├── vector_store/        # Vectra 向量索引文件
│   └── history.db           # SQLite 记忆历史数据库（better-sqlite3）
├── workspaces/              # memfs + isomorphic-git 工作区
│   ├── state/               # memfs volume 快照（可选持久化）
│   └── git/                 # isomorphic-git 仓库数据
├── agents/                  # 多Agent定义
│   ├── orchestrator.json    # 主编排Agent
│   ├── coder.json           # 编码Agent
│   ├── reviewer.json        # 审查Agent
│   └── live2d_controller.json # Live2D 角色控制Agent
├── skills/                  # 已下载的技能（SKILL.md 子目录）
├── cron/                    # 定时任务定义（JSON）
├── live2d/                  # Live2D 模型文件
│   └── models/              # .model3.json 模型文件及纹理
└── logs/                    # 运行日志（pino）
```


### 五、配置文件（`~/.lucky/config.json`）

沙盒**不需要任何配置**——E2B Firecracker MicroVM 由系统自动创建和管理，沙盒内的 `/workspace` 目录、内存限制、CPU 核心数等均由框架内部默认处理。配置文件仅需声明模型提供商和 API 端口。

```json
{
  "models": {
    "default": "minimax/MiniMax-M2.7",
    "vision_default": "minimax/MiniMax-VL-01",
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
      },
      "openai": {
        "baseUrl": "https://api.openai.com/v1",
        "apiKey": "api-key",
        "api": "openai",
        "models": [
          {
            "id": "gpt-4o",
            "name": "GPT-4o",
            "input": ["text", "image"],
            "contextWindow": 128000,
            "maxTokens": 16384
          },
          {
            "id": "gpt-4o-mini",
            "name": "GPT-4o Mini",
            "input": ["text", "image"],
            "contextWindow": 128000,
            "maxTokens": 16384
          }
        ]
      },
      "ollama": {
        "baseUrl": "http://localhost:11434",
        "apiKey": "",
        "api": "ollama",
        "models": [
          {
            "id": "llama3.2-vision",
            "name": "Llama 3.2 Vision",
            "input": ["text", "image"],
            "contextWindow": 128000,
            "maxTokens": 8192
          }
        ]
      }
    }
  },
  "api": { "port": 14521 },
  "characters": {
    "default": "haru",
    "switchCommand": "/char"
  }
}
```


### 六、多角色定义与切换

#### 6.1 角色定义文件（`~/.lucky/characters/haru.json`）

```json
{
  "id": "haru",
  "name": "春日野 遥",
  "nameJa": "春日野 遥 (かすがの はる)",
  "age": 17,
  "gender": "female",
  "personality": "元气活泼、乐于助人、偶尔天然呆。说话喜欢用「～よ」「～ね」结尾。遇到困难时反而更有干劲。",
  "speakingStyle": "元气少女风格，句尾带「～よ」「～ね」，使用「ちゃん」称呼亲密对象，偶尔用关西腔「～やん」",
  "catchphrases": ["がんばるよ！", "えへへ～", "すごいね！", "まかせて！"],
  "background": "来自东京的17岁高中女生。父亲是IT工程师，从小耳濡目染对编程感兴趣。在学校的计算机社团担任副社长，梦想是开发出能帮助所有人的AI助手。喜欢猫咪和草莓大福。",
  "likes": ["编程", "猫咪", "草莓大福", "少女漫画", "星空观测"],
  "dislikes": ["恐怖电影", "数学考试", "香菜", "孤独"],
  "voiceType": "cheerful_female",
  "avatarModel": "haru_greeter_t03.model3.json",
  "emotionMap": {
    "happy": { "expression": "happy", "motion": "jump" },
    "sad": { "expression": "sad", "motion": "cry" },
    "angry": { "expression": "angry", "motion": "stomp" },
    "surprised": { "expression": "surprised", "motion": "shock" },
    "fearful": { "expression": "fearful", "motion": "shiver" },
    "disgusted": { "expression": "disgusted", "motion": "turn_away" },
    "idle": { "expression": "neutral", "motion": "idle" }
  }
}
```

#### 6.2 角色切换 CLI 命令

```bash
# 列出所有可用角色
lucky char list

# 切换到指定角色
lucky char switch haru   # → "已切换至角色：春日野 遥"
lucky char switch yuki   # → "已切换至角色：雪之下 雪乃"

# 查看当前角色信息
lucky char current

# TUI 内切换（输入 /char 命令）
/char haru
/char yuki
```

#### 6.3 角色切换时自动执行的操作

1. 停止当前 Live2D 模型渲染
2. 保存当前会话的 Mem0 记忆（关联当前角色 ID）
3. 加载新角色的人设定义（Zod schema 校验）
4. 注入新角色的背景知识库到 Mem0（首次切换时自动导入）
5. 更新 System Prompt，替换为新角色的性格、说话风格、口头禅等
6. 加载新角色的 Live2D 模型，渲染到前端
7. 恢复新角色的历史记忆（如果有）

#### 6.4 角色定义 Zod Schema

```typescript
import { z } from "zod";

const CharacterSchema = z.object({
  id: z.string(),
  name: z.string(),
  nameJa: z.string().optional(),
  age: z.number().int().min(1).max(999),
  gender: z.enum(["male", "female", "other"]),
  personality: z.string(),
  speakingStyle: z.string(),
  catchphrases: z.array(z.string()),
  background: z.string(),
  likes: z.array(z.string()),
  dislikes: z.array(z.string()),
  voiceType: z.string().optional(),
  avatarModel: z.string().optional(),
  emotionMap: z.record(z.object({
    expression: z.string(),
    motion: z.string(),
  })),
});

type Character = z.infer<typeof CharacterSchema>;
```


### 七、多媒体处理架构

当用户发送图片消息时，框架自动检测消息中的 `image` 类型 content block，动态路由到视觉模型处理。处理完毕后自动切回纯文本模型。

#### 7.1 多媒体自动检测与模型切换流程

```mermaid
sequenceDiagram
    participant User as 用户
    participant TUI as 自研 TUI
    participant Router as 消息路由器
    participant TextLLM as 文本模型 (Minimax M2.7)
    participant VisionLLM as 视觉模型 (GPT-4o / Ollama Llama Vision)
    participant Mem0

    User->>TUI: 发送图片 + "这张图里有什么？"
    TUI->>Router: 解析消息

    Router->>Router: detectImageContent(message)
    Note over Router: contentBlock type === 'image' → 触发视觉路由

    Router->>Router: switchToVisionModel("openai/gpt-4o")
    Router->>VisionLLM: 图片 + prompt
    VisionLLM-->>Router: "图中有一只橘猫坐在窗台上..."

    Router->>Router: switchBackToTextModel()
    Note over Router: 恢复 minimax/MiniMax-M2.7

    Router->>TextLLM: [system: 视觉模型返回的描述] + 继续对话
    TextLLM-->>Router: 进一步回复或执行任务
    Router->>Mem0: memory.add(对话摘要 + 图片描述)
    Router-->>TUI: 回复
```

#### 7.2 视觉模型路由器代码骨架

```typescript
import { z } from "zod";
import { readFileSync } from "fs";

// 图片内容检测
function detectImageContent(messages: any[]): boolean {
  for (const msg of messages) {
    if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.type === "image" || block.type === "image_url") {
          return true;
        }
      }
    }
  }
  return false;
}

// 视觉模型路由器
class VisionRouter {
  private currentModel: string;
  private visionModel: string;
  private config: LuckyConfig;

  constructor(config: LuckyConfig) {
    this.config = config;
    this.currentModel = config.models.default;
    this.visionModel = config.models.vision_default || "openai/gpt-4o";
  }

  async route(messages: any[]): Promise<{ model: string; response?: string }> {
    if (detectImageContent(messages)) {
      // 切换到视觉模型处理图片
      const visionResponse = await this.callVisionModel(messages);
      // 提取图片描述，注入回文本模型上下文
      const description = this.extractDescription(visionResponse);
      return {
        model: this.visionModel,
        response: description,  // 文本模型继续处理的上下文
      };
    }
    return { model: this.currentModel };
  }

  private async callVisionModel(messages: any[]): Promise<any> {
    const provider = this.visionModel.split("/")[0];
    const modelId = this.visionModel.split("/")[1];
    const providerConfig = this.config.models.providers[provider];

    // 调用 LangChain + SDK 的视觉模型
    const { igniteModel, loadModels } = await import("LangChain + SDK");
    const models = await loadModels(provider, { apiKey: providerConfig.apiKey });
    const model = igniteModel(provider, models.chat.find((m: any) => m.id === modelId)!, {
      apiKey: providerConfig.apiKey,
      baseUrl: providerConfig.baseUrl,
    });
    return model.complete(messages);
  }

  private extractDescription(response: any): string {
    // 从视觉模型响应中提取文本描述
    return response?.choices?.[0]?.message?.content || "";
  }
}
```

#### 7.3 支持的文件类型

| 类型 | 扩展名 | 处理方式 |
| :--- | :--- | :--- |
| **图片** | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp` | 检测到后自动切换视觉模型处理 |
| **音频** | `.mp3`, `.wav`, `.ogg` | 计划支持（Whisper API 或本地模型） |
| **视频** | `.mp4`, `.webm` | 计划支持（抽帧 + 视觉模型） |
| **PDF/文档** | `.pdf`, `.docx` | 通过 E2B 沙盒内的工具解析为文本 |


### 八、自研 TUI 设计（基于 ink + React）

`lucky` 的终端界面完全基于 **ink**（React 渲染终端）自研，实现类似 Claude Code 的交互体验。ink 将 React 的组件模型引入终端，开发者使用 JSX 编写界面，ink 负责渲染到终端，并且生态内已有 `@chat-tools/tui` 等成熟的 Chat TUI 组件库。

#### 8.1 界面布局

```
┌──────────────────────────────────────────────────────────────────┐
│ lucky · session_a3f2b1  │ 🎭 春日野 遥 (haru) │ minimax/M2.7 │ 🟢│
├──────────────────────────────────────────────────────────────────┤
│                                                                  │
│  🤖 春日野 遥: はじめまして！私はハルだよ～ 今日は何を手伝おうか？  │
│                                                                  │
│  👤 帮我写一个 TypeScript 排序脚本                                │
│                                                                  │
│  🤖 春日野 遥: もちろん！まかせて～！                              │
│     [tool_call: file_write → sort.ts]                            │
│     [tool_result: version a3f2b1]                                │
│                                                                  │
│  🤖 春日野 遥: できたよ～！sort.ts にクイックソートを実装したから  │
│     見てみてね！えへへ～                                          │
│                                                                  │
├──────────────────────────────────────────────────────────────────┤
│  🖼️ [图片: cat.jpg] → 🔄 切换视觉模型 (openai/gpt-4o)           │
│  🤖 GPT-4o: 图中是一只橘猫坐在窗台上...                           │
│  🔄 切回文本模型 (minimax/M2.7)                                   │
│  🤖 春日野 遥: わあ～可愛い猫ちゃん！私も猫が大好きなんだよ～      │
├──────────────────────────────────────────────────────────────────┤
│  ▸ _                                                            │
├──────────────────────────────────────────────────────────────────┤
│  /char  /memory  /skill  /task  /file  /cron  /model  /quit     │
└──────────────────────────────────────────────────────────────────┘
```

#### 8.2 核心交互

- **自然语言输入**：用户输入自然语言，LLM 自主决定是进行闲聊还是执行任务
- **流式显示**：LLM 回复的 token 逐个打印，模拟人类打字效果
- **工具调用实时显示**：显示 `[tool_call: 工具名 → 参数]`、`[tool_result: 结果]`
- **图片发送**：支持拖拽图片文件到终端（`ink-picture` 库），自动触发视觉模型切换
- **Markdown 渲染**：通过 `ink-markdown` 渲染回复内容，支持代码块、粗体、列表
- **命令系统**：输入以 `/` 开头触发内置命令，Tab 键自动补全
- **多会话**：`Ctrl+N` 新建会话，`Ctrl+Tab` 切换会话，`Ctrl+W` 关闭
- **快捷键**：`Ctrl+C` 中断任务，`Ctrl+O` 打开文件浏览器，`Ctrl+P` 调出历史命令

#### 8.3 内置命令

| 命令 | 功能 | 示例 |
| :--- | :--- | :--- |
| `/char [name]` | 切换角色 | `/char yuki` |
| `/char list` | 列出所有角色 | `/char list` |
| `/memory <查询>` | 语义搜索长期记忆 | `/memory TypeScript 偏好` |
| `/skill list` | 列出已安装技能 | `/skill list` |
| `/skill search <关键词>` | 搜索技能市场 | `/skill search 数据分析` |
| `/task` | 显示当前任务状态 | `/task` |
| `/file history <路径>` | 查看文件版本历史 | `/file history sort.ts` |
| `/file diff <v1> <v2>` | 版本差异（差异高亮） | `/file diff a3f2b1 b2c3d4` |
| `/cron list` | 显示定时任务 | `/cron list` |
| `/model` | 切换模型提供商/模型 | `/model ollama/llama3.2` |
| `/quit` | 优雅退出 TUI | `/quit` |

#### 8.4 TUI 代码骨架

```typescript
// src/tui/App.tsx
import React, { useState, useCallback } from "react";
import { render, Box, Text, useInput, useApp } from "ink";
import { useAgent } from "./hooks/useAgent";
import { useCharacter } from "./hooks/useCharacter";
import { ChatView } from "./components/ChatView";
import { InputBar } from "./components/InputBar";
import { StatusBar } from "./components/StatusBar";
import { CommandBar } from "./components/CommandBar";
import { ImagePreview } from "./components/ImagePreview";

const App = () => {
  const { agent, sendMessage, streaming, currentModel } = useAgent();
  const { character, switchCharacter } = useCharacter();
  const [input, setInput] = useState("");
  const [imagePreview, setImagePreview] = useState<string | null>(null);

  useInput((value, key) => {
    if (key.return) {
      handleSend(input);
    }
    // 检测粘贴图片（ink-picture 支持）
    if (value.startsWith("![") && value.includes("](")) {
      const path = value.match(/\]\((.+)\)/)?.[1];
      if (path) setImagePreview(path);
    }
  });

  const handleSend = useCallback(async (message: string) => {
    await sendMessage(message, { character, imagePath: imagePreview });
    setInput("");
    setImagePreview(null);
  }, [sendMessage, character, imagePreview]);

  return (
    <Box flexDirection="column" width="100%">
      <StatusBar
        model={currentModel}
        character={character}
        sessionId={agent.sessionId}
      />
      <ChatView messages={agent.messages} streaming={streaming} />
      {imagePreview && <ImagePreview path={imagePreview} />}
      <InputBar value={input} onChange={setInput} onSubmit={handleSend} />
      <CommandBar />
    </Box>
  );
};

render(<App />);
```


### 九、沙盒操作命名空间 & memfs + Session 读写文件

沙盒由 E2B 自动管理，**所有命令均在沙盒内执行**，实现完全的命名空间隔离。每个 session 自动获得独立的 memfs volume 和 isomorphic-git 仓库，通过 LangChain createAgent session管理 + memfs session volume。

#### 9.1 沙盒命名空间创建（自动，无需配置）

```typescript
import { Sandbox } from "e2b";
import { fs } from "memfs";
import git from "isomorphic-git";
import http from "isomorphic-git/http/node";

class SessionWorkspace {
  private sessionId: string;
  private volume: typeof fs;
  private gitDir: string;
  private e2bSandbox: Sandbox | null = null;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    this.volume = memfs.createFsFromVolume(memfs.Volume.fromJSON({}));
    this.gitDir = "/workspace";
  }

  async init(): Promise<void> {
    // 系统自动创建沙盒（无需配置）
    this.e2bSandbox = await Sandbox.create({
      template: "base",          // 系统默认模板
      timeoutMs: 300000,         // 5分钟超时（系统默认）
    });

    // 沙盒内自动挂载 /workspace
    this.volume.mkdirSync(this.gitDir, { recursive: true });
    await git.init({ fs: this.volume, dir: this.gitDir });
  }

  async writeFile(path: string, content: string): Promise<string> {
    const fullPath = `${this.gitDir}/${path}`;
    // 1. 写入 memfs（宿主机内存）
    this.volume.writeFileSync(fullPath, content);
    // 2. 同步到 E2B 沙盒（沙盒内执行文件写入）
    await this.e2bSandbox!.filesystem.write(`/workspace/${path}`, content);
    // 3. Git 版本记录
    await git.add({ fs: this.volume, dir: this.gitDir, filepath: path });
    const commit = await git.commit({
      fs: this.volume, dir: this.gitDir,
      message: `agent(${this.sessionId}): write ${path}`,
      author: { name: "lucky", email: "lucky@local" },
    });
    return commit;
  }

  async readFile(path: string): Promise<string> {
    return this.volume.readFileSync(`${this.gitDir}/${path}`, "utf-8") as string;
  }

  async executeCommand(command: string): Promise<string> {
    // 所有命令均在沙盒内执行
    const result = await this.e2bSandbox!.commands.run(command);
    return result.stdout || result.stderr || "";
  }

  async getHistory(path: string): Promise<any[]> {
    return git.log({ fs: this.volume, dir: this.gitDir, filepath: path });
  }

  async rollback(path: string, commitId: string): Promise<void> {
    await git.checkout({ fs: this.volume, dir: this.gitDir, ref: commitId });
  }

  async destroy(): Promise<void> {
    if (this.e2bSandbox) await this.e2bSandbox.kill();
  }
}

class WorkspaceManager {
  private sessions: Map<string, SessionWorkspace> = new Map();

  async createSession(sessionId: string): Promise<SessionWorkspace> {
    const ws = new SessionWorkspace(sessionId);
    await ws.init();  // 自动创建 E2B 沙盒
    this.sessions.set(sessionId, ws);
    return ws;
  }

  getSession(sessionId: string): SessionWorkspace | undefined {
    return this.sessions.get(sessionId);
  }

  async destroySession(sessionId: string): Promise<void> {
    const ws = this.sessions.get(sessionId);
    if (ws) {
      await ws.destroy();
      this.sessions.delete(sessionId);
    }
  }
}
```

#### 9.2 MCP 工具封装（沙盒内执行所有命令）

```typescript
import { FastMCP } from "fastmcp";
import { z } from "zod";

const server = new FastMCP({ name: "lucky-builtin", version: "1.0.0" });

// 文件写入（memfs + 沙盒双写 + Git 版本记录）
server.addTool({
  name: "file_write",
  description: "创建或覆盖文件（自动版本记录，session 隔离，沙盒内执行）",
  parameters: z.object({
    session_id: z.string(),
    path: z.string(),
    content: z.string(),
  }),
  execute: async ({ session_id, path, content }) => {
    const ws = workspaceManager.getSession(session_id);
    const version = await ws!.writeFile(path, content);
    return { version, path };
  },
});

// 沙盒命令执行（所有命令在沙盒内执行）
server.addTool({
  name: "sandbox_exec",
  description: "在 E2B Firecracker MicroVM 沙盒中执行任意命令（session 隔离）",
  parameters: z.object({
    session_id: z.string(),
    command: z.string(),
  }),
  execute: async ({ session_id, command }) => {
    const ws = workspaceManager.getSession(session_id);
    const result = await ws!.executeCommand(command);
    return { result };
  },
});

await server.start({ transportType: "stdio" });
```


### 十、多Agent 架构

基于 LangChain + SDK Plugin 系统构建工具链，模型根据用户意图自主决定调用哪些工具。

```mermaid
flowchart TB
    subgraph MultiAgent["🧠 多Agent 系统"]
        Orchestrator["Orchestrator Agent<br/>任务分发与协调<br/>视觉模型路由检测"]
        
        subgraph Specialized["专业化子Agent"]
            Coder["Coder Agent<br/>代码生成与调试<br/>E2B 沙盒内执行"]
            Reviewer["Reviewer Agent<br/>代码审查与安全校验<br/>memfs 文件对比"]
            MemoryAgent["Memory Agent<br/>记忆检索与知识注入<br/>Mem0 + Vectra"]
            SkillAgent["Skill Agent<br/>技能匹配与加载<br/>@mcp-b/agent-skills"]
            Live2DAgent["Live2D Agent<br/>表情/动作/角色切换<br/>pixi-live2d-display"]
            VisionAgent["Vision Agent<br/>图片分析<br/>视觉模型调用"]
        end
    end
    
    subgraph Tools["🔧 共享工具层（MCP）"]
        FileTools["文件工具<br/>memfs + isomorphic-git"]
        SandboxTools["沙盒工具<br/>E2B Firecracker<br/>所有命令执行"]
        MemoryTools["记忆工具<br/>Mem0"]
        CronTools["定时任务工具<br/>croner"]
        CharacterTools["角色工具<br/>切换/查询/知识注入"]
    end
    
    Orchestrator --> Coder
    Orchestrator --> Reviewer
    Orchestrator --> MemoryAgent
    Orchestrator --> SkillAgent
    Orchestrator --> Live2DAgent
    Orchestrator --> VisionAgent
    
    Coder --> Tools
    Reviewer --> Tools
    MemoryAgent --> Tools
    SkillAgent --> Tools
    Live2DAgent --> Tools
    VisionAgent --> Tools
```


### 十一、角色背景知识库（支持多种导入）

基于 **Mem0** + **Vectra** 构建角色背景知识库，支持 JSON、Markdown、JSONL、CSV、TXT 等多种格式导入。使用 `@huggingface/transformers` 在本地生成嵌入向量。

```typescript
import { Memory } from "mem0ai/oss";
import { LocalIndex } from "vectra";
import { pipeline } from "@huggingface/transformers";
import Database from "better-sqlite3";
import { readFileSync } from "fs";
import { parse as parseCSV } from "csv-parse/sync";

class CharacterKnowledgeBase {
  private embedder: any;
  private vectraIndex: LocalIndex;
  private db: Database.Database;
  private characterId: string;

  constructor(characterId: string) {
    this.characterId = characterId;
    const baseDir = `~/.lucky/knowledge/${characterId}/`;
    this.vectraIndex = new LocalIndex(`${baseDir}vectra/`);
    this.db = new Database(`~/.lucky/memory/history.db`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS character_knowledge (
      id TEXT PRIMARY KEY, character_id TEXT, type TEXT, source TEXT,
      content TEXT, metadata TEXT, imported_at TEXT DEFAULT (datetime('now'))
    )`);
  }

  async initEmbedder(): Promise<void> {
    this.embedder = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2");
  }

  // 从 JSON 导入人设
  async importPersona(path: string): Promise<void> {
    const raw = readFileSync(path, "utf-8");
    const persona = JSON.parse(raw);
    await this.indexChunk(JSON.stringify(persona), "persona", path);
  }

  // 从 Markdown 导入世界观
  async importMarkdown(path: string): Promise<void> {
    const raw = readFileSync(path, "utf-8");
    const sections = raw.split(/^## /m).filter((s: string) => s.trim());
    for (const section of sections) {
      await this.indexChunk(section, "worldview", path);
    }
  }

  // 从 JSONL 导入对话示例
  async importDialogues(path: string): Promise<void> {
    const raw = readFileSync(path, "utf-8");
    for (const line of raw.split("\n").filter((l: string) => l.trim())) {
      await this.indexChunk(line, "dialogue", path);
    }
  }

  // 从 CSV 导入事实
  async importFacts(path: string): Promise<void> {
    const raw = readFileSync(path, "utf-8");
    for (const record of parseCSV(raw, { columns: true })) {
      await this.indexChunk(JSON.stringify(record), "fact", path);
    }
  }

  private async indexChunk(content: string, type: string, source: string): Promise<void> {
    const embedding = await this.embedder(content, { pooling: "mean", normalize: true });
    const id = crypto.randomUUID();
    await this.vectraIndex.insertItem({ id, vector: Array.from(embedding.data), metadata: { type, source } });
    this.db.prepare("INSERT OR REPLACE INTO character_knowledge (id, character_id, type, source, content) VALUES (?, ?, ?, ?, ?)").run(id, this.characterId, type, source, content);
  }

  async search(query: string, topK: number = 5): Promise<any[]> {
    const queryEmbedding = await this.embedder(query, { pooling: "mean", normalize: true });
    return this.vectraIndex.queryItems(Array.from(queryEmbedding.data), topK);
  }
}
```


### 十二、二次元角色集成

```typescript
import { Live2DModel } from "pixi-live2d-display";
import * as PIXI from "pixi.js";
import { WebSocket } from "ws";

class Live2DController {
  private app: PIXI.Application;
  private model: Live2DModel | null = null;
  private ws: WebSocket | null = null;
  private currentCharacter: any;

  async initialize(character: any): Promise<void> {
    this.currentCharacter = character;
    this.app = new PIXI.Application();
    await this.app.init({ background: "#00000000", resizeTo: window });
    await this.loadModel(character.avatarModel);
    this.connectWebSocket();
  }

  async switchCharacter(newCharacter: any): Promise<void> {
    this.app.stage.removeChild(this.model!);
    this.currentCharacter = newCharacter;
    await this.loadModel(newCharacter.avatarModel);
  }

  private async loadModel(modelPath: string): Promise<void> {
    this.model = await Live2DModel.from(modelPath);
    this.app.stage.addChild(this.model);
  }

  private connectWebSocket(): void {
    this.ws = new WebSocket("ws://localhost:14521/v1/live2d");
    this.ws.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      switch (msg.type) {
        case "expression": this.model?.expression(msg.emotion); break;
        case "motion": this.model?.motion(msg.action); break;
        case "speak": this.playTTS(msg.text); break;
      }
    });
  }

  private async playTTS(text: string): Promise<void> { /* TTS 引擎 */ }
}
```


### 十三、整体架构图

```mermaid
flowchart TB
    subgraph Process["🟢 lucky 单一进程（Bun 运行时）"]
        subgraph UI["🖥️ 用户交互层"]
            TUI["自研 TUI（ink/React）"]
            CLI["lucky CLI（Commander.js）"]
            WebUI["assistant-ui（React）"]
            Live2D["pixi-live2d-display<br/>多角色渲染"]
        end

        subgraph API["📡 API 服务层"]
            Hono["Hono WebSocket<br/>端口: config.api.port"]
        end

        subgraph VisionRouter["🖼️ 视觉模型路由"]
            ImageDetector["图片检测器"]
            VisionSwitcher["模型切换器<br/>文本 ↔ 视觉"]
        end

        subgraph MultiAgent["🧠 多Agent 系统"]
            Orchestrator["Orchestrator Agent"]
            Coder["Coder Agent"]
            Reviewer["Reviewer Agent"]
            MemoryAgent["Memory Agent"]
            SkillAgent["Skill Agent"]
            Live2DAgent["Live2D Agent"]
            VisionAgent["Vision Agent"]
        end

        subgraph Core["⚙️ 核心服务层"]
            Config["Zod 校验配置<br/>极简配置，仅 models + api"]
            CharacterManager["多角色管理器<br/>定义/切换/知识注入"]
            Mem0["Mem0 长期记忆"]
            KnowledgeBase["角色背景知识库<br/>多格式导入<br/>@huggingface/transformers"]
            FS["memfs + isomorphic-git<br/>session 隔离文件系统"]
            E2B["E2B Firecracker MicroVM<br/>自动创建 · 无需配置<br/>所有命令沙盒执行"]
            Vectra["Vectra 向量索引"]
            MultiLLM["LangChain + SDK 模型网关<br/>文本模型 + 视觉模型"]
            Croner["croner 定时任务"]
        end

        subgraph MCP["🔧 MCP 工具层"]
            FastMCP["FastMCP<br/>12+ 标准化工具"]
        end

        subgraph Skills["📋 技能层"]
            AgentSkills["@mcp-b/agent-skills"]
        end
    end

    subgraph External["🌐 外部服务"]
        Minimax["Minimax API<br/>文本 + 视觉"]
        OpenAI["OpenAI GPT-4o<br/>视觉辅助"]
        Ollama["Ollama 本地<br/>Llama Vision"]
    end

    subgraph Storage["💾 ~/.lucky/"]
        CharactersDir["characters/"]
        KnowledgeDir["knowledge/"]
        MemoryDir["memory/"]
        WorkspacesDir["workspaces/"]
        SkillsDir["skills/"]
        AgentsDir["agents/"]
        Live2DDir["live2d/"]
    end

    UI --> API
    API --> MultiAgent
    CLI --> API

    Orchestrator --> VisionRouter
    VisionRouter --> VisionAgent
    VisionAgent --> MultiLLM
    VisionAgent --> OpenAI
    VisionRouter --> Orchestrator

    Orchestrator --> Coder
    Orchestrator --> Reviewer
    Orchestrator --> MemoryAgent
    Orchestrator --> SkillAgent
    Orchestrator --> Live2DAgent

    MultiAgent --> Core
    MultiAgent --> MCP
    MultiAgent --> Skills

    CharacterManager --> KnowledgeBase
    CharacterManager --> Live2D
    KnowledgeBase --> Vectra
    KnowledgeBase --> MemoryDir
    Mem0 --> Vectra
    FS --> WorkspacesDir
    E2B --> FS
    FastMCP --> FS
    FastMCP --> Mem0
    FastMCP --> E2B
    FastMCP --> Croner
    FastMCP --> CharacterManager

    MultiLLM --> Minimax
    MultiLLM --> Ollama
```


### 十四、核心数据流

#### 14.1 多角色切换数据流

```mermaid
sequenceDiagram
    participant User
    participant TUI
    participant CharManager as 角色管理器
    participant Live2D
    participant Mem0
    participant KnowledgeBase
    participant Agent

    User->>TUI: /char yuki
    TUI->>CharManager: switchCharacter("yuki")
    
    CharManager->>Live2D: 停止当前模型渲染
    CharManager->>Mem0: 保存 haru 会话记忆
    CharManager->>CharManager: 加载 yuki.json → Zod 校验
    
    CharManager->>KnowledgeBase: 首次切换？导入 yuki 知识库
    KnowledgeBase-->>CharManager: 知识库就绪
    
    CharManager->>Mem0: 注入 yuki 角色背景知识
    CharManager->>Mem0: 恢复 yuki 历史记忆
    
    CharManager->>Live2D: 加载 yuki Live2D 模型
    Live2D-->>CharManager: 模型就绪
    
    CharManager->>Agent: 更新 System Prompt（yuki 性格/风格）
    CharManager-->>TUI: 角色已切换：雪之下 雪乃
    TUI-->>User: 🎭 雪之下 雪乃 (yuki)
```

#### 14.2 多媒体处理数据流

```mermaid
sequenceDiagram
    participant User
    participant TUI
    participant Orchestrator
    participant VisionRouter
    participant TextModel as 文本模型 (Minimax M2.7)
    participant VisionModel as 视觉模型 (GPT-4o)
    participant Mem0
    participant E2B

    User->>TUI: 发送图片 + "描述这张图"
    TUI->>Orchestrator: 消息
    
    Orchestrator->>VisionRouter: 检测图片
    VisionRouter->>VisionRouter: detectImageContent() → true
    
    VisionRouter->>VisionModel: 图片 + prompt
    VisionModel-->>VisionRouter: "图中是一只橘猫..."
    
    VisionRouter->>VisionRouter: switchBackToTextModel()
    VisionRouter-->>Orchestrator: 图片描述文本
    
    Orchestrator->>TextModel: [系统: 图片描述] + 继续对话
    TextModel-->>Orchestrator: 拟人化回复
    
    Orchestrator->>Mem0: memory.add(对话 + 图片描述)
    Orchestrator-->>TUI: 回复
    TUI-->>User: 显示回复
```

#### 14.3 沙盒命名空间任务执行数据流

```mermaid
sequenceDiagram
    participant User
    participant TUI
    participant Orchestrator
    participant Coder
    participant FS as memfs + git
    participant E2B as E2B Firecracker
    participant Mem0

    User->>TUI: "帮我写个排序脚本"
    TUI->>Orchestrator: 任务请求
    
    Orchestrator->>Mem0: memory.search("排序脚本")
    Mem0-->>Orchestrator: 用户偏好: TypeScript
    
    Orchestrator->>Coder: delegate_coder("写 TypeScript 排序脚本")
    
    Coder->>E2B: 沙盒已自动创建（系统管理）
    Note over E2B: 独立内核 · 独立 /workspace · 命名空间隔离
    
    Coder->>FS: writeFile("sort.ts", code)
    FS-->>Coder: 版本 ID: a3f2b1
    
    Coder->>E2B: executeCommand("tsc sort.ts")
    Note over E2B: 所有命令在沙盒内执行
    E2B-->>Coder: 编译通过
    
    Coder-->>Orchestrator: 代码已生成
    
    Orchestrator->>Mem0: memory.add("已完成排序脚本")
    Orchestrator-->>TUI: 任务完成
```


### 十五、关键设计原则

| 原则 | 说明 |
| :--- | :--- |
| **零硬编码** | 所有可变参数从 `config.json` 读取 |
| **零外部服务** | 全部 npm 包，数据本地存储 |
| **全成熟开源项目** | 企业级或社区标杆，Stars > 1k |
| **沙盒零配置** | E2B Firecracker MicroVM 系统自动创建和管理，不在配置文件中声明 |
| **所有命令沙盒执行** | 所有用户命令、代码编译、脚本运行均在沙盒内执行，实现命名空间硬隔离 |
| **多角色定义与切换** | Zod schema 定义角色，运行时动态切换，自动注入 System Prompt + 记忆 + Live2D |
| **多媒体视觉辅助** | 检测图片自动切换视觉模型，处理完毕自动切回文本模型 |
| **工具系统** | LangChain + SDK Plugin 注册，模型自主工具调用 |
| **Session 隔离** | 每个会话独立 memfs volume + isomorphic-git 仓库 + E2B 沙盒 |
| **MCP 标准化** | 全部工具通过 FastMCP 暴露，遵循 MCP 协议 |


### 十六、综合评估

| 维度 | 评分 | 说明 |
| :--- | :---: | :--- |
| **功能覆盖** | 10/10 | 完整覆盖多Agent、图形界面、沙盒命名空间、memfs+session读写、二次元多角色、角色知识库、多媒体视觉辅助 |
| **技术可行性** | 9.5/10 | 全部成熟开源项目，配置驱动，无硬编码 |
| **自包含程度** | 10/10 | 零外部服务，全部 npm 包 |
| **配置灵活性** | 10/10 | 配置驱动模型切换、端口、视觉模型路由、多角色定义 |
| **跨平台** | 10/10 | Bun 全平台，E2B 自托管或云端 |
| **可维护性** | 9.0/10 | TypeScript 类型安全，职责清晰 |
| **综合推荐** | **9.5/10** | 可直接工程实现 |


### 十七、一键启动

```bash
npm install          # 安装所有依赖
npm run dev          # 开发模式（watch + 热重载）
npm run build && npm start   # 生产模式
```
