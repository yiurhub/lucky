# Live2D WebView 对话 / TTS 设计文档

## 一、背景

当前 Lucky 只有 Ink/React 终端 TUI。用户需要一个可视化的 Live2D 角色交互窗口：
- 嵌入式桌面窗口，显示 Live2D 立绘模型
- 角色可与用户对话（文字 + 语音）
- 支持 TTS 语音合成（云端 MiniMax / 本地）
- 角色可拖动、可点击交互

现有可复用基础：
- `PersonaSchema.live2d_model` / `.voice` 字段已存在（`src/config/schema.ts:44-45`），但从未被读取/渲染
- Hono API 服务器已在 14521 端口运行，提供 `POST /api/v1/chat`（SSE 流式）
- 角色系统 `src/services/persona.ts` 已管理角色切换、persona prompt 注入

---

## 二、技术选型

### 嵌入式窗口：Electron

| 方案 | 体积 | 透明窗口 | 成熟度 | 结论 |
|------|------|----------|--------|------|
| **Electron** | ~120MB | 支持 | 高 | **采用** |
| Tauri | ~5MB | 支持 | 中（Rust） | 需要 Rust 工具链 |
| `webview` | ~2MB | 系统相关 | 低 | Windows 透明窗口差 |

选择 Electron 的原因：
- 项目已有 `package.json` 是 Node.js/TypeScript 生态
- 支持无边框透明窗口（`transparent: true, frame: false`）
- Chromium 内置 Web Speech API 可作本地 TTS fallback
- IPC 通信成熟（main process <-> renderer process）

### TTS：抽象层 + 多后端

```
TTSService
  ├── MiniMaxTTS    （云端，中文效果好，需要 API Key）
  ├── EdgeTTS       （微软免费，中文好，edge-tts npm 包）
  └── WebSpeechTTS  （浏览器内置，免费，本地 fallback）
```

### Live2D 渲染：Cubism SDK for Web

- 使用 Live2D Cubism 4 SDK for Web
- 核心库 `live2dcubismcore.min.js` + `live2d.min.js`
- 模型文件从 `~/.lucky/live2d/<角色名>/` 加载

---

## 三、架构总览

```
┌──────────────────────────────────────────────────┐
│                   Main Process                    │
│  src/index.ts → initServices() → 启动 TUI 或 CLI │
│                     │                            │
│  src/live2d/electron.ts ← Electron BrowserWindow │
│  ├── frameless, transparent                      │
│  ├── alwaysOnTop: true                           │
│  └── loads http://localhost:14521/live2d         │
│                     │                            │
│  src/live2d/tts.ts  ← TTS Service（后端合成）    │
│  └── MiniMax / Edge TTS → 生成 .wav → 返回前端  │
└──────────────────────┬───────────────────────────┘
                       │ IPC / HTTP
┌──────────────────────┴───────────────────────────┐
│              Renderer Process (WebView)           │
│  src/live2d/renderer/                             │
│  ├── index.html      ← 主页面                    │
│  ├── live2d-view.ts  ← Live2D 渲染引擎           │
│  ├── chat-bubble.ts  ← 对话气泡组件              │
│  ├── settings.ts     ← 设置面板                  │
│  ├── tts-client.ts   ← 前端 TTS 播放             │
│  └── style.css       ← 样式                      │
│                                                   │
│  （桌面任意位置 — 透明悬浮窗）                        │
│                                                   │
│      .───────────────────.                        │
│     (  你好！有什么我    )     ← 对话气泡           │
│     (  可以帮你的吗？   )       （有消息时弹出）     │
│      `───────┬─────────'                          │
│              │ ← 小三角指向角色                     │
│         ┌────┴────┐                               │
│         │  Live2D │         ← 角色                 │
│         │  角色    │         （默认唯一可见实体）    │
│         │          │         右键 → 弹出控制菜单    │
│         └────┬────┘         双击 → 弹出输入框      │
│              │                                    │
│   ┌──────────┴──────────┐                         │
│   │ 输入消息...      │ ✕ │  ← 输入框（双击后出现） │
│   └─────────────────────┘                         │
│  背景完全透明 · 鼠标非角色区域可穿透               │
└──────────────────────────────────────────────────┘

通信方式：
  TUI/CLI ←→ Agent (LangGraph)     = 进程内调用
  WebView ←→ TTS API               = HTTP (Hono route)
  WebView ←→ Chat API              = SSE (已有 POST /api/v1/chat)
  WebView ←→ Settings/Config       = HTTP (新增 API routes)
```

---

## 四、工程架构

### 4.1 设计原则

| 原则 | 要求 |
|------|------|
| **抽象** | TTS 引擎、Live2D 模型加载、对话输入都定义接口，实现可替换 |
| **封装** | 每个模块只暴露最小接口，内部实现细节不泄漏 |
| **组件化** | 前端 UI 拆为独立 Web Component / 类，可单独测试和复用 |
| **去硬编码** | 所有配置来自 `config.json` 或 `persona.json`，无魔法字符串 |
| **去重复** | 复用已有的 Hono 路由体系、session 管理、persona 服务、config 系统 |
| **可扩展** | 新增 TTS 引擎 / 模型 / 动作只需实现接口 + 注册，不改核心代码 |
| **风格统一** | 全项目 TypeScript，Zod schema 校验，async/await，onError 委托 |

### 4.2 复用现有基础设施

不重复造轮子，直接复用项目中已有的服务和模式：

```
Live2D 模块复用的现有代码
═══════════════════════════════════════════════════════════════
  复用                          来源
  ────────────────────────────  ──────────────────────────────
  Hono app + 路由挂载           src/api/server.ts
  Chat SSE 流式端点             POST /api/v1/chat（已有）
  Session 管理                   src/services/session.ts
  Persona 模型 + 切换           src/services/persona.ts
  Config 加载 + Zod 校验         src/config/index.ts + src/config/schema.ts
  Persona.live2d_model          已定义在 PersonaSchema（可选字段）
  Persona.voice                 已定义在 PersonaSchema（可选字段）
  persona.json                  存储于 ~/.lucky/characters/<id>/persona.json
  getSessionPersona() / listPersonas()  src/services/persona.ts
  DEFAULT_SESSION 常量           src/agents/state.ts
  onError 错误处理模式          src/services/memory.ts（try/catch + log.error）
  lazy import 模式               src/index.ts（动态 import）
```

### 4.3 前端组件架构

WebView 内所有 UI 以类/组件形式组织，单文件职责，通过事件总线通信：

```
EventBus
  ├── Live2DView          # 角色渲染引擎（Canvas / WebGL）
  │   ├── ModelLoader     # 模型加载（内置 / 自定义）
  │   ├── MotionPlayer    # 动作播放（idle / tap / speak）
  │   └── LipSync         # 口型同步（音频分析 → Live2D 参数）
  │
  ├── DialogueManager     # 对话逻辑
  │   ├── BubbleRenderer  # 气泡生成 / 动画 / 销毁
  │   └── InputBox        # 用户输入框（双击弹出 / Enter 发送）
  │
  ├── PanelManager        # 面板管理（右键菜单 / 设置 / 音量滑块）
  │   ├── ContextMenu     # 右键菜单（竖列）
  │   ├── SettingsPanel   # 设置浮窗
  │   └── VolumeSlider    # 音量滑块
  │
  ├── TTSClient           # TTS 客户端
  │   ├── TTSEngine       # 后端 TTS 请求 / 音频播放
  │   └── AudioPlayback   # AudioContext 播放管理
  │
  └── ChatClient          # SSE 连接管理
      └── SSEClient       # 连接 / 重连 / token 分发
```

每个组件：
- 构造函数接收 `EventBus` 实例
- 通过 `bus.on('event', handler)` 订阅，`bus.emit('event', data)` 发布
- 不直接引用其他组件，完全解耦

### 4.4 事件总线设计

```
事件名称                      发出者             接收者
───────────────────────────  ────────────────  ─────────────────
'dialogue:user-message'      TUI / InputBox     Live2DView, DialogueManager
'dialogue:ai-message-start'  ChatClient         Live2DView, DialogueManager, TTSClient
'dialogue:ai-message'        ChatClient         DialogueManager, TTSClient
'dialogue:stream-token'      ChatClient         BubbleRenderer
'dialogue:ai-message-end'    ChatClient         Live2DView, DialogueManager
'dialogue:error'             ChatClient         Live2DView, DialogueManager
'motion:state-change'        Live2DView         BubbleRenderer, TTSClient
'motion:idle'                MotionPlayer       Live2DView
'motion:listening'           Live2DView         (内部)
'motion:thinking'            Live2DView         (内部)
'motion:speaking'            Live2DView         LipSync
'motion:happy'               Live2DView         (内部)
'motion:sorry'               Live2DView         BubbleRenderer
'tts:audio-ready'            TTSClient          AudioPlayback, LipSync
'tts:speech-start'           AudioPlayback      MotionPlayer
'tts:speech-end'             AudioPlayback      MotionPlayer
'model:switch'               PanelManager       Live2DView
'input:toggle'               (双击)             InputBox
'input:submit'               InputBox           ChatClient
'interaction:tap-head'       (点击头)           MotionPlayer
'interaction:tap-body'       (点击身体)         MotionPlayer
'interaction:tap-foot'       (点击脚)           MotionPlayer
'interaction:drag-start'     (拖拽)             MotionPlayer + IPC
'interaction:drag-end'       (拖拽释放)         MotionPlayer
'interaction:idle-timeout'   (空闲计时器)       MotionPlayer
'config:update'              SettingsPanel      ConfigService (IPC)
```

### 4.5 TTS 抽象接口

```typescript
interface TTSEngine {
  readonly id: string;                        // "minimax" | "edge" | "local"
  readonly name: string;                      // 显示名
  readonly requiresApiKey: boolean;
  synthesize(text: string, voice: string, options: TTSOptions): Promise<ArrayBuffer>;
  listVoices(): Promise<TTSVoice[]>;
}

interface TTSOptions {
  speed: number;        // 0.5 - 2.0
  volume: number;       // 0 - 100
  pitch?: number;       // -20 - 20（仅部分引擎支持）
}

// 新增引擎只需实现 TTSEngine 接口 + 注册
// ttsService.register(new MiniMaxEngine(apiKey))
// ttsService.register(new EdgeEngine())
```

### 4.6 ModelLoader 抽象接口

```typescript
interface ModelLoader {
  loadModel(name: string): Promise<Live2DModel>;
  unloadModel(): void;
  listAvailableModels(): Promise<ModelInfo[]>;
}

interface Live2DModel {
  readonly name: string;
  readonly canvas: HTMLCanvasElement;
  startMotion(group: string, index: number): void;
  setParameter(id: string, value: number): void;
  destroy(): void;
}

// 内置模型从 ~/.lucky/live2d/lucky/ 加载
// 自定义模型根据 persona.live2d_model 字段动态加载
```

### 4.7 配置驱动（去硬编码）

没有一处写死的字符串。所有可变内容从配置读取：

```typescript
// ✅ 正确：从配置读取
const engineId = config.live2d.tts.engine;          // "minimax"
const voiceId = persona.voice;                      // 从 persona.json
const modelPath = persona.live2d_model ?? "lucky";  // fallback 内置

// ❌ 禁止：
// const engine = new MiniMaxEngine("hardcoded-key")
// const voice = "zh-CN-XiaoxiaoNeural"
// const model = "lucky"
```

### 4.8 错误处理统一模式

后端所有函数遵循项目现有模式，不吞异常：

```typescript
// 后端 TTS 服务
export async function synthesize(text: string, engine: string, voice: string) {
  try {
    const tts = ttsService.getEngine(engine);
    if (!tts) throw new Error(`Unknown TTS engine: ${engine}`);
    return await tts.synthesize(text, voice, { speed: 1.0, volume: 80 });
  } catch (e: any) {
    log.error("TTS synthesize failed: %s", e.message);
    throw e;  // 抛给调用方处理
  }
}
```

前端组件错误通过事件总线传播：

```typescript
// 前端
try {
  const audio = await fetchTTS(text);
  bus.emit('tts:audio-ready', audio);
} catch (e) {
  bus.emit('error', { source: 'tts', message: e.message, fallback: 'local' });
  // 自动 fallback 到 local TTS
}
```

### 4.9 Hono 路由挂载（复用现有 API server）

Live2D 模块作为 Hono sub-app 挂载到现有 API server，不另起服务器：

```typescript
// src/live2d/server.ts
export const live2dApp = new Hono();

live2dApp.get("/", serveStatic({ path: "./live2d/index.html" }));
live2dApp.get("/assets/*", serveStatic({ root: "./live2d/renderer" }));
live2dApp.get("/models/:name/:file", modelFileHandler);
live2dApp.get("/models", listModelsHandler);
live2dApp.post("/tts", ttsHandler);
live2dApp.get("/tts/voices", listVoicesHandler);

// src/api/server.ts — 主 Hono app 中挂载
app.route("/live2d", live2dApp);
```

---

## 五、文件结构（新增）

```
src/live2d/
├── electron.ts             # Electron main process（窗口管理）
├── preload.ts              # Preload script（安全暴露 IPC API）
├── tts.ts                  # TTS 服务抽象层（后端合成）
├── server.ts               # Live2D 专用 API routes（模型列表、TTS、设置）
│
├── renderer/               # WebView 前端（纯 JS/CSS/HTML）
│   ├── index.html          # 主入口 HTML
│   ├── main.ts             # 前端入口逻辑
│   ├── style.css            # 全局样式
│   │
│   ├── live2d/
│   │   ├── view.ts         # Live2D 渲染引擎（初始化、动画、拖动）
│   │   └── model-loader.ts # 模型加载器（内置模型 + 自定义模型）
│   │
│   ├── chat/
│   │   ├── bubble.ts       # 对话气泡组件
│   │   └── input.ts        # 输入框（双击弹出）
│   │
│   ├── tts/
│   │   ├── client.ts       # 前端 TTS 播放（AudioContext）
│   │   └── lip-sync.ts    # 口型同步
│   │
│   ├── ui/
│   │   ├── toolbar.ts      # 顶部工具栏（设置、切换角色、置顶）
│   │   ├── settings.ts     # 设置面板（TTS 引擎、语音）
│   │   └── action-menu.ts  # 右键菜单 / 交互动作
│   │
│   └── lib/
│       ├── live2dcubismcore.min.js  # Live2D Cubism Core
│       └── live2d.min.js           # Live2D Framework
```


---

## 六、UI 设计

### 5.1 核心概念：桌面精灵（Desktop Pet）

Live2D 窗口是一个**背景完全透明、无边框**的悬浮层。用户看到的是角色 + 对话气泡浮在桌面上，没有"窗口"的感觉。

### 5.2 窗口设定

```
窗口尺寸：       根据角色大小自适应（默认 400 × 600）
窗口类型：       无边框、背景全透明、所有工作区可见、鼠标穿透非角色区域
置顶：           始终置顶（可切换）
默认位置：       屏幕右下角
```

### 5.3 视觉效果（桌面全貌）

```
╔══════════════════════════════════════════════════════════════════╗
║                    桌面（1920 × 1080）                            ║
║                                                                  ║
║    ╔════════════════════════════════════╗                         ║
║    ║  VS Code / 浏览器 / 终端           ║                         ║
║    ║                                    ║                         ║
║    ║                                    ║                         ║
║    ╚════════════════════════════════════╝                         ║
║                                                                  ║
║                                                                  ║
║                   ┌──────────────────────┐                       ║
║                   │                      │                       ║
║                   │       Live2D         │  ← 透明悬浮窗         ║
║                   │       角色           │     只看到角色           ║
║                   │                      │     没有窗口边框         ║
║                   │                      │     没有标题栏           ║
║                   │                      │                       ║
║                   └──────────┬───────────┘                       ║
║                              │                                    ║
║      .─────────────────.     │    .─────────────────.            ║
║     (  需要我帮你        )   │   (  帮我搜一下        )           ║
║     (  做什么吗？       )    │   (  新闻...          )            ║
║      `─────────┬───────'    │    `────────┬────────'            ║
║                │            │             │                      ║
║            AI 气泡          │         用户气泡                    ║
║            (左侧)           │         (右侧)                     ║
║                             │                                    ║
╚══════════════════════════════════════════════════════════════════╝

   ↑ 桌面全貌：角色浮在工作窗口之上，气泡在角色两侧
   背景完全透明，角色之外的区域鼠标点击穿透到下层
```

关键设计原则：
- **窗口 = 角色 + 气泡**：默认干净视图，只看到角色。面板和输入框按需出现
- **对话气泡贴着角色**：出现在角色头顶/旁边，有小三角指向角色
- **控制面板右键弹出**：竖列图标菜单，右键角色时出现在角色右侧
- **字符毫秒级淡入淡出**：消息来→气泡弹出→播放 TTS→几秒后自动消失

### 5.4 对话气泡

气泡**贴着角色动态生成**，不固定位置。AI 气泡和用户气泡位置不同，角色在屏幕不同区域气泡方向也不同。

#### 气泡方向自适应

角色在屏幕左边 → 气泡全在右侧。角色在屏幕右边 → 气泡全在左侧。左右交替不影响自适应规则。

#### 多轮对话完整示例（4 轮）

```
═══════════════════════════════════════════════════════════════════════
第 1 轮
─────────────────────────────────────────────────────────────────────

    ╭──────────────╮
   │  需要我帮     │                            ╭──────────────╮
   │  你做什么吗？ │  ← AI 第1条（左侧）       │  帮我搜索    │  ← 用户第1条（右侧）
    ╰──────┬───────╯                           │  今天的新闻  │
           │                                    ╰──────┬───────╯
           │          ┌────────────┐                   │
           └──────────│   角色     │───────────────────┘
                      └────────────┘
═══════════════════════════════════════════════════════════════════════
第 2 轮
─────────────────────────────────────────────────────────────────────

    ╭──────────────╮  opacity 0.4                 ╭──────────────╮
   │  需要我帮     │                               │  帮我搜索    │  opacity 0.4
   │  你做什么吗？ │  ← 旧气泡淡出                │  今天的新闻  │
    ╰──────┬───────╯                               ╰──────┬───────╯
           │                                               │
           │          ┌────────────┐                       │
           └──────────│   角色     │───────────────────────┘
                      └──┬─────────┘
                         │
                     ╭───┴──────────╮      ╭──────────────╮
                    │  好的，我来   │      │  还有别的    │
                    │  帮你搜一下   │      │  需求吗？    │
                     ╰──────────────╯      ╰──────┬───────╯
                                                 │
                     AI 第2条（右侧！换边了）      用户第2条（右侧）

═══════════════════════════════════════════════════════════════════════
第 3 轮
─────────────────────────────────────────────────────────────────────

    ╭──────────────╮  opacity 0.25              ╭──────────────╮  opacity 0.25
   │  帮我搜索    │                               │  还有别的    │
   │  今天的新闻  │                               │  需求吗？    │
    ╰──────┬───────╯                               ╰──────┬───────╯
           │                                               │
     ╭─────┴─────────╮        ┌────────────┐               │
    │  这是 今天     │        │   角色     │───────────────┘
    │  的热点新闻    │        └────────────┘
    │  1. ...        │
    │  2. ...        │
     ╰───────────────╯
    AI 第3条（左侧！又换回来了）               （用户没说话，直接等结果）

═══════════════════════════════════════════════════════════════════════
第 4 轮
─────────────────────────────────────────────────────────────────────

    ╭──────────────╮  opacity 0.15              ╭──────────────╮  opacity 0.15
   │  还有别的    │                               │  这是 今天     │
   │  需求吗？    │                               │  的热点新闻    │
    ╰──────┬───────╯                               ╰──────┬───────╯
           │                                               │
           │          ┌────────────┐                       │
           └──────────│   角色     │───────────────────────┘
                      └────┬───────┘
                           │
           ╭───────────────┴──╮                ╭──────────────╮
          │  没问题，随时    │                │  谢谢！      │
          │  叫我            │                │              │
           ╰──────────────────╯                ╰──────┬───────╯
                                                      │
          AI 第4条（右侧！又换了）          用户第4条（右侧）
```

#### 交替规则

| 角色 | 位置规则 |
|------|----------|
| **用户** | 始终右侧，不交替 |
| **AI 第1条** | 左侧 |
| **AI 第2条** | 右侧（换边） |
| **AI 第3条** | 左侧（换回来） |
| **AI 第4条** | 右侧 |
| ... | 以此类推 |

- 旧气泡：向上偏移 40px，opacity 逐级降低（0.4 → 0.25 → 0.15 → 消失）
- 最多同时显示 3 条，超出消失
- 角色靠屏幕最左边时，所有气泡放右侧

#### 气泡样式规格

```
         .─────────────────────────────.
        (  Hello! 我来帮你处理...       )    ← 正文（14px，黑/深灰 #222）
         `──────────────┬──────────────'
                        │
                   ┌────┴────┐
                   │  角色   │
                   └─────────┘
```

| 属性 | AI 气泡 | 用户气泡 |
|------|---------|----------|
| 背景色 | `#FFFFFF`（白） | `#7C5CFC`（主题紫） |
| 文字色 | `#222222` | `#FFFFFF` |
| 圆角 | 14px | 14px |
| 小三角 | 左侧 8px 实心三角，同色背景 | 同样，同色背景 |
| 最大宽度 | 220px | 220px |
| 最大行数 | 3 行，超出省略 | 3 行，超出省略 |
| 阴影 | `0 2px 12px rgba(0,0,0,0.1)` | `0 2px 12px rgba(124,92,252,0.3)` |
| 间距 | 与角色间距 12px | 与角色间距 12px |
| padding | 10px 14px | 10px 14px |
| 字体 | 14px / 1.5 行高 | 14px / 1.5 行高 |

#### 气泡动画（自然感）

气泡的出现和消失应该像真的有人在说话，不是机械的淡入淡出：

```
出现:  从角色身边「长」出来——先露一个小角，再舒展开，带轻微的弹性回弹
       像肥皂泡从角色肩膀上浮起来，飘到该在的位置
打字:   字符跟着 TTS 的语速逐字出现，不是匀速——逗号句号的时候慢一点，
       语气快的时候快一点，让气泡呼吸起来
保持:   气泡不是呆呆地停在原地，有微弱的漂浮感（±2px 随机晃动，正弦波周期 3s）
消失:   不是淡出，是往上「飘走」——渐渐透明 + 微微上升 + 缩小到 0.9x
       像说完话呼出的白气散掉
```

#### 说话时 vs 安静时

```
在说话                             安静下来了
══════════                         ════════════

  .─────────.                      气泡没了
 (  好的我来  )                    角色回到日常
 (  帮你搜... )                    但不是「啪」一下变回扑克脸——
  `────┬────'                      说完后嘴角还挂着 2 秒微笑，
       │                           然后慢慢放松，回到那个
  ┌────┴────┐                      轻轻呼吸、偶尔眨眨眼的状态
  │  角色   │
  │ 嘴巴跟着  │                    ┌─────────┐
  │ 语音动   │                    │  角色   │
  │ 说到开心处│                    │ 安静待着 │
  │ 还会比划  │                    │ 呼吸起伏 │
  └─────────┘                    └─────────┘
```

> 说话时嘴不是匀速开合。声音高→嘴张大，声音低→微启。有停顿的地方嘴会短暂闭合。
> TTS 音频实时驱动 MouthOpenY 参数，而不是预设的动作循环。

### 5.5 控制面板（右键弹出）

默认不显示。右键角色时，在角色右侧弹出竖列操作菜单：

```
右键角色：

       ┌─────┐
       │ 角色   ▸  Lucky   │
       │ 角色    │  CatGirl  │
       │        └──────────│
       │  ⚙  设置...       │
       │  🎤  TTS 开关  ●  │  ← 绿色 = 开
       │  🔊  音量    80%  │
       │  📌  置顶     ☑   │  ← ☑ = 已置顶
       │  👤  退出 Live2D   │
       └──────────────────┘
        ↑ 竖列菜单，8px 间距
       位置：角色右侧，垂直居中
```

菜单样式：
- **位置**：角色右侧 12px，垂直居中对齐角色中心
- **排列**：竖列，每行 高度 36px
- **容器**：圆角 10px，半透明黑底 `rgba(0,0,0,0.75)` + 毛玻璃 `blur(12px)`
- **文字**：白色 14px，菜单项 hover 时背景 `rgba(255,255,255,0.1)`
- **子菜单**：角色切换展开二级菜单，hover 后向右展开
- **动画**：弹出时 scale(0.9) → scale(1) + opacity 0→1，150ms
- **关闭**：点击菜单外任意位置关闭

菜单项：

| 菜单项 | 行为 |
|--------|------|
| 角色 ▸ | `listPersonas()` 列出现有角色，点击 → `POST /live2d/switch` + `setSessionPersona(sid, pid)` |
| ⚙ 设置... | 弹出设置面板（见 5.6） |
| 🎤 TTS 开关 | 即时切换 TTS 开/关，绿色圆点表示当前状态 |
| 🔊 音量 | 展开音量滑块子面板 |
| 📌 置顶 | 切换窗口置顶，☑ 表示已置顶 |
| 👤 退出 Live2D | 关闭 Live2D 窗口 |

### 5.6 设置面板（从右键菜单「⚙ 设置...」唤出）

浮动面板，在角色右上方弹出：

```
                       ┌──────────────────────────┐
                       │  设置                     │
                       │                          │
        ┌─────┐        │  TTS 引擎                 │
        │ 角色  │        │  ○ MiniMax  ○ Edge  ○ 本地│
        │  ⚙  ──┼──────  │                          │
        │  🎤  │        │  语音                     │
        │  🔊  │        │  ┌────────────────────┐  │
        │  📌  │        │  │ 晓晓（女）     ▼   │  │
        │  👤  │        │  └────────────────────┘  │
        └─────┘        │                          │
                        │  语速  ──●───── 1.0x     │
                        │  音量  ────●─── 80%      │
                        │                          │
                        │  ☑ 置顶                  │
                        │  ☑ 显示气泡              │
                        │  ☑ 自动播放 TTS           │
                        │  ☐ 开机启动 Live2D       │
                        └──────────────────────────┘

### 5.7 交互动作

#### 交互的自然感

角色不是按钮，是一个有脾气的小家伙。同样的事件在不同时机触发，反应会有微妙差异：

| 你做了什么 | 角色的感觉 |
|-----------|-----------|
| 在 TUI 输入消息 | 角色像被戳了一下——先愣 0.3s，然后转过来歪头看你，再低头想 |
| 双击角色脚下 | 它低头看脚下冒出来的输入框，眨巴眼等着你打字 |
| AI 开始回复 | 它眼睛一亮，身体微微前倾，像要说一个好玩的八卦 |
| AI 说话中 | 嘴跟着语音一张一合，说到重点还会抬手比划一下 |
| AI 说完了 | 眼神里带着「怎么样？」的期待，过两秒才放松回日常 |
| AI 说错 / 报错 | 挠挠头，有点不好意思，红色小气泡冒出来「呃...」一秒就不见了 |
| 戳它脑袋 | 开心！跳一下，眼睛冒星星（但戳太多次它会捂头的） |
| 戳它身体 | 随机来个小动作——有时候挥手打招呼，有时候比个心，有时候转一圈 |
| 戳它脚 | 吓一跳，后退半步，然后不好意思地走回来 |
| 拖它走 | 它手垂下来，一脸「你要带我去哪」的无辜表情 |
| 松手放下来 | 轻轻弹一下站稳，好像在说「到了？」 |
| 右键它 | 菜单从右边冒出来，它歪头看你选什么 |
| 长时间不理它 | 自己找事做——打个哈欠、伸个懒腰、拨拨头发、坐在那晃腿 |

#### 用户输入到达时的自然流程

```
你在 TUI 打了 "帮我搜索新闻" ──→ 角色感知到
                                    │
                          ┌─────────┴─────────┐
                          │ 被戳了一下，转过头   │  「嗯？」
                          │ （0.3s，微惊讶）    │
                          └─────────┬─────────┘
                                    │
                          ┌─────────┴─────────┐
                          │ 歪头看你，眨两下眼  │  「让我想想...」
                          │ （0.5s，认真脸）    │
                          └─────────┬─────────┘
                                    │
                          ┌─────────┴─────────┐
                          │ 托腮、晃一晃、望天   │  「嗯……」
                          │ （等待 AI，可能几秒） │
                          └─────────┬─────────┘
                                    │  AI 返回了
                                    ▼
                          ┌─────────────────────┐
                          │ 眼睛一亮，身体前倾    │  「好的！我帮你找到了！」
                          │ 嘴跟着说话一开一合    │
                          │ 气泡在角色身边弹出    │
                          │ TTS 同步播放         │
                          └─────────┬───────────┘
                                    │  话说完了
                                    ▼
                          ┌─────────────────────┐
                          │ 微笑点头，眼神带期待   │  「怎么样？」
                          │ 2s 后慢慢放松         │
                          └─────────────────────┘
```

#### 角色的情绪流（不是状态机，是情绪）

角色不该像红绿灯一样在有限状态之间机械切换。它的行为更像连续的情绪光谱：

```
平静 ──→ 好奇 ──→ 思考 ──→ 兴致勃勃 ──→ 满足 ──→ 平静
 │                            │
 └──→ 困惑 ──→ 抱歉 ──→ 恢复 ──┘

没有严格的「当前在 X 状态」，而是：
- 每个情绪之间有平滑的渐变（0.3-0.5s blend，不是瞬间切换）
- IDLE 不是静止，是一直在做的「小动作循环」：呼吸起伏、偶尔眨眼、头发微飘
- 收到输入时角色「被打断」——小惊讶一下，再转过来倾听
- 说话时嘴巴不是机械开关，而是跟着 TTS 的抑扬顿挫——声音高的时候嘴巴张大点，
  低音的时候就微微张合
- 说完了不会立刻变回扑克脸，会保留 1-2s 的余韵微 笑，再慢慢回到日常
```

#### 每个情绪段落的具体表现

| 情绪 | 身体 | 面部 | 持续时间 | 触发 |
|------|------|------|----------|------|
| **平静** | 轻微呼吸起伏，偶尔歪头 | 眨眼频率正常，嘴角微翘 | 一直（循环小动作） | 无事发生 |
| **好奇** | 身体微微前倾，头歪向一边 | 眼睛亮一下（参数 EyeOpen 变大），眨两下 | 0.5-1s | 收到用户输入 |
| **思考** | 单手托腮或手指点下巴，左右小幅晃动 | 眼神向上看，嘴微抿 | 直到 AI 返回，超过 8s 就换动作 | AI 还没回复 |
| **兴致勃勃** | 说话时身体前倾，手偶尔比划强调 | 嘴随发音开合，眉毛上扬 | 跟随 AI 回复 + TTS | AI 开始回复 |
| **满足** | 说完后放松，点头一下，微笑 | 眼睛弯弯，嘴角上扬 | 2-3s 后渐变回平静 | AI 回复结束 |
| **困惑** | 挠头，左右看 | 眉毛皱一下 | 1-2s | AI 返回异常 / 空结果 |
| **抱歉** | 低头，双手合十或挠后脑勺 | 眼睛半闭，嘴角向下 | 1-2s 后渐变回平静 | AI 报错 |

> 关键：情绪之间不是「A 结束 → B 开始」的硬切，而是平滑 blend。
> 比如「思考 → 兴致勃勃」：角色从托腮的姿势慢慢放下手 → 身体前倾 → 开始说话，
> 整个过程 0.5s，是一段连续的动画，不是两个状态的跳变。

### 5.8 输入框

双击角色后，在角色脚下展开输入框，可直接键入文字发送到 Agent。Enter 发送，Esc 或点击其他地方关闭。

#### 整体布局（输入框展开态）

气泡在上方，角色在中间，输入框在角色脚下：

```
               .─────────────────────────.
              (  好的，已帮你找到...      )  ← AI 气泡（旧消息，淡出）
               `──────────┬──────────────'
                          │
               .─────────────────────────.
              (  今天有什么新闻？         )  ← 用户气泡（旧消息）
               `──────────┬──────────────'
                          │
                     ┌────┴────┐
                     │  角色   │
                     └────┬────┘
                          │
               ┌──────────┴──────────────┐
               │ 帮我查一下上海的天气... ✕│  ← 用户输入框
               │ ▎                        │
               └──────────────────────────┘
```

#### 用户输入框组件

```
┌──────────────────────────────────────────────────┐
│ ┌──────────────────────────────────────────────┐ │
│ │ 帮我查一下上海的天气...                  │ ✕ │ │
│ └──────────────────────────────────────────────┘ │
│   ↑ placeholder："输入消息..."        ↑ 关闭按钮  │
│   文字 #222 · 14px                    18×18px    │
└──────────────────────────────────────────────────┘
```

#### 收起态

空闲时不显示输入框，只显示角色 + 面板。双击后在上方展开。

#### 全部状态一览

```
① 空闲                            ② 双击角色
══════════                        ══════════════

  ┌────────┐                        ┌────────┐
  │  角色  │  呼吸、眨眼            │  角色  │  低头看脚下，好奇
  └────────┘                        └───┬────┘
                                        │
                               ╔════════╧══════╗
  干干净净只有角色               ║  输入消息...  ║  ← 从脚下「浮」出来
                               ╚═══════════════╝

③ 打字中                           ④ 发送
══════════                        ══════════

  ┌────────┐                        ┌────────┐
  │  角色  │  眨巴眼看你打字        │  角色  │  期待地盯着
  └───┬────┘                        └───┬────┘
      │                                 │
 ╔════╧══════════╗              ╔═══════╧═══════╗
 ║ 帮我搜新闻  │✕║              ║  发送中...    ║  ← 闪两下，缩回
 ║             ▎║              ╚═══════════════╝
 ╚══════════════╝
                                       │
                                       ▼  Agent 返回

⑤ AI 回复中                         ⑥ 回复结束
══════════════                      ══════════

  ╭──────────────╮                   ┌────────┐
 │ 好的，我来    │                   │  角色  │  微笑，轻轻点头
 │ 帮你搜一下    │  ← AI 气泡        │  满足  │  2 秒后慢慢放松
 │ 今天新闻...  │                   └────────┘
  ╰──────┬───────╯
    ┌────┴────┐                       气泡往上飘走，淡出
    │  角色  │  说话态
    │ 嘴动+手势│  身体微微前倾
    └─────────┘  TTS 播放中
```

| 属性 | 值 |
|------|-----|
| 宽度 | 280px |
| 高度 | 36px（单行），内容超出时自动扩展至最大 72px |
| 背景 | `#FFFFFF` |
| 边框 | 1px solid `#E5E5E5`，focus 时 `#7C5CFC` + 外发光 `0 0 0 3px rgba(124,92,252,0.15)` |
| 圆角 | 18px（胶囊形） |
| 阴影 | `0 2px 16px rgba(0,0,0,0.1)` |
| placeholder | "输入消息..."，颜色 `#999`，14px |
| 文字 | 14px，颜色 `#222`，光标 `#7C5CFC` |
| 关闭按钮 | `✕` 18×18px，hover 时变红 `#EF4444` |
| 位置 | 角色正下方 8px，水平居中 |
| 键盘 | Enter 发送，Esc 关闭，Shift+Enter 换行 |

#### 收起态

空闲时输入框隐藏。双击角色后在气泡上方弹出。发送消息后自动收起，等待 Agent 回复弹出气泡。

#### 输入框动画

```
展开: 从角色脚下「冒」出来——带弹性回弹，像弹簧玩具浮上来
收起: 「缩」回角色脚下，文字先淡，框再收
发送: 文字轻轻消散 → placeholder 闪两下 "发送中..." → 软软缩回 → 角色开始思考
```

### 5.9 窗口行为

```
窗口尺寸随角色大小自适应（不设固定 width/height）
默认窗口位置：屏幕右下角（x: right-420, y: bottom-620）
置顶：默认开启，z-order 在所有普通窗口之上
透明穿透：角色透明区域鼠标事件穿透到下层窗口
```

---

## 七、TTS 架构

### 6.1 抽象接口

```typescript
interface TTSEngine {
  name: string;
  synthesize(text: string, voice: string, options: TTSOptions): Promise<ArrayBuffer>;
  voices(): Promise<TTSVoice[]>;
}

interface TTSOptions {
  speed: number;    // 0.5 - 2.0
  volume: number;   // 0 - 100
  format: "wav" | "mp3";
}

interface TTSVoice {
  id: string;
  name: string;
  language: string;
  gender: "male" | "female" | "neutral";
}
```

### 6.2 后端合成流程（推荐）

```
Renderer (前端)                     Hono API                        TTS Engine
     │                                 │                                │
     │  POST /live2d/tts               │                                │
     │  { text, engine, voice }        │                                │
     │ ──────────────────────────────> │  tts.synthesize(text, voice)    │
     │                                 │ ──────────────────────────────>│
     │                                 │         ArrayBuffer            │
     │                                 │ <──────────────────────────────│
     │  audio/wav stream               │                                │
     │ <────────────────────────────── │                                │
     │                                 │                                │
     │  AudioContext播放                │                                │
```

### 6.3 引擎实现

**MiniMax TTS**（云端）
- API: `https://api.minimaxi.com/v1/t2a_v2`
- 语音：中文语音质量行业 top 级
- 需要 API Key（从 config.json 读取）

**Edge TTS**（本地 free）
- 包: `edge-tts` npm
- 语音：晓晓、云希等微软中文语音
- 无需 API Key

**Web Speech API**（浏览器本地，fallback）
-`window.speechSynthesis`
- 免费，但语音取决于操作系统

### 6.4 口型同步（Lip Sync）

TTS 音频播放时，根据音量/频率驱动 Live2D 口型参数：

```
AudioContext → AnalyserNode → RMS 音量 → 映射到 Live2D ParamMouthOpenY
  (每 50ms 采样)                      (0.0 - 1.0)
```

---

## 八、Live2D 模型系统

### 8.1 目录结构

两种文件分开存放：

```
~/.lucky/
├── characters/                   # Persona 定义（已有，由 persona.ts 管理）
│   ├── lucky/
│   │   └── persona.json          # Persona 配置（含 live2d_model、voice 字段）
│   └── <其他角色>/
│       └── persona.json
│
├── live2d/                       # Live2D 模型文件（新增，供 WebView 加载）
│   ├── lucky/                    # 内置默认模型
│   │   ├── xxx.model3.json
│   │   ├── textures/
│   │   └── motions/
│   └── <模型名>/                 # 其他角色的模型
│       └── ...
```

> Persona 在 `characters/<id>/persona.json`，模型在 `live2d/<model>/`。
> `persona.live2d_model` 字段指向 `live2d/` 下对应子目录。

### 8.2 加载逻辑

```
1. 读取 persona.live2d_model 字段（如 "lucky"）
2. 解析为目录：~/.lucky/live2d/<model_name>/
3. 目录不存在 → WebView 不渲染角色（只显示气泡）
4. 前端通过 GET /live2d/models/<name>/<file> 加载模型
5. 切换 persona 时重复步骤 1-3，卸载旧模型加载新模型
```

### 8.3 通过 Persona 切换模型

```json
// ~/.lucky/characters/lucky/persona.json
{
  "id": "lucky",
  "name": "LUCKY",
  "character": "Cheerful, pragmatic, and slightly mischievous terminal assistant...",
  "backstory": "A terminal-native assistant that lives where the work happens.",
  "traits": ["Pragmatic", "Helpful", "Efficient", "Playful"],
  "live2d_model": "lucky",         // 可选，指向 ~/.lucky/live2d/<值>/
  "voice": "zh-CN-XiaoxiaoNeural"  // 可选，TTS 语音 ID
}
```

> `voice` 字段双用途：在 `buildPersonaPrompt()` 中作为角色描述注入 LLM prompt；同时作为 TTS 语音 ID 传给 TTS 引擎。如果描述和引擎 ID 不一致，可考虑拆分为 `voice_description` + `voice_id`（后续优化）。

TUI `/persona switch <id>` 调用 `setSessionPersona(sid, pid)` → WebView 通过 `getSessionPersona(sid)` 获取当前 persona → 读取 `live2d_model` 加载模型 + 读取 `voice` 切换 TTS。

---

## 九、API 路由设计（新增到 Hono server）

```

// src/live2d/server.ts  挂载到 Hono app

GET  /live2d                           — 返回 index.html
GET  /live2d/assets/*                  — 静态资源（JS、CSS、Live2D SDK）
GET  /live2d/models/:name/:file       — 返回模型文件
GET  /live2d/models                     — 列出可用模型
POST /live2d/tts                        — { text, engine, voice } → audio/wav
GET  /live2d/tts/voices                — 列出可用语音
GET  /live2d/status                    — 当前 persona、TTS 状态
POST /live2d/switch                    — { persona: "catgirl" }  重新加载模型

```
```

---

## 十、通信流程

### 9.1 对话流程

```
TUI (终端)              Agent (LangGraph)         WebView (Live2D)
    │                        │                         │
    │  用户输入 "/search 新闻" │                         │
    │ ──────────────────────> │                         │
    │                        │                         │
    │   流式 token           │  SSE push                │
    │ <──────────────────────│ ──────────────────────> │
    │                        │     AI 回复文本           │
    │                        │                         │
    │                        │                         │  TTS合成 + 口型同步
    │                        │                         │  播放语音 + 气泡显示
    │                        │                         │
    │  [显示在 TUI]           │  [显示在 Live2D 气泡]     │
```

### 9.2 角色切换流程

```
TUI: /persona switch catgirl
    │
    ├──> setSessionPersona(sid, "catgirl")          // 持久化 session 绑定
    │
    ├──> POST /live2d/switch  { persona: "catgirl" } // 通知 WebView 切换
    │       │
    │       └──> WebView:
    │              ├── GET /live2d/status 获取新 persona 信息
    │              ├── 读取 persona.live2d_model → 加载 ~/.lucky/live2d/<model>/
    │              ├── 读取 persona.voice → 切换 TTS 语音
    │              └── 卸载旧模型 + 加载新模型（交叉渐变 500ms）
    │
    └──> Agent 切换 persona prompt（buildPersonaPrompt(), 已有逻辑）
```

### 9.3 Electron IPC 通道

```
Renderer (WebView)             Main Process
     │                               │
     │  ipc: "window:drag-start"     │
     │ ────────────────────────────> │  开始拖拽窗口
     │                               │
     │  ipc: "window:set-top"        │
     │ ────────────────────────────> │  切换置顶
     │                               │
     │  ipc: "config:update"         │
     │ ────────────────────────────> │  保存设置到 config.json
     │                               │
     │  ipc: "tts:local-speak"       │
     │ ────────────────────────────> │  Web Speech API fallback
```

---

## 十一、实现阶段

### Phase 1：基础设施（1-2 天）

- [ ] 添加 Electron 依赖到 `package.json`
- [ ] `src/live2d/electron.ts` — 创建无边框透明窗口
- [ ] `src/live2d/server.ts` — Hono 路由，静态文件 + 模型文件服务
- [ ] 将 Live2D 路由挂载到主 Hono app（`api/server.ts`）
- [ ] `src/live2d/preload.ts` — 安全 IPC 桥接
- [ ] `src/index.ts` — TUI 启动时同时启动 Live2D 窗口（`--live2d` flag 或默认）
- [ ] 内置 lucky Live2D 模型文件放入 `~/.lucky/live2d/lucky/`

### Phase 2：Live2D 渲染（1-2 天）

- [ ] `src/live2d/renderer/index.html` — 基础 HTML + Canvas
- [ ] `src/live2d/renderer/live2d/view.ts` — Live2D 初始化、渲染循环
- [ ] `src/live2d/renderer/live2d/model-loader.ts` — 模型加载/卸载/切换
- [ ] 空闲动画循环（idle motion）
- [ ] 鼠标拖动事件（通过 IPC 移动窗口）
- [ ] 点击交互（tap motion）

### Phase 3：对话气泡 + TTS（1-2 天）

- [ ] `src/live2d/renderer/chat/bubble.ts` — 对话气泡 UI（打字机效果）
- [ ] `src/live2d/tts.ts` — TTS 抽象层，MiniMax + Edge 后端合成
- [ ] `src/live2d/renderer/tts/client.ts` — 前端音频播放
- [ ] `POST /live2d/tts` — TTS 合成端点
- [ ] `src/live2d/renderer/tts/lip-sync.ts` — 口型同步
- [ ] 连接 SSE `/api/v1/chat`，收到 token 后触发 TTS + 气泡

### Phase 4：UI 完善（1 天）

- [ ] `src/live2d/renderer/ui/toolbar.ts` — 顶部工具栏
- [ ] `src/live2d/renderer/ui/settings.ts` — 设置面板
- [ ] `src/live2d/renderer/ui/action-menu.ts` — 右键菜单
- [ ] 角色切换联动（TUI 切换 → WebView 同步）

---

## 十二、配置扩展

`config.json` 新增：

```json
{
  "live2d": {
    "enabled": true,
    "defaultModel": "lucky",
    "tts": {
      "engine": "minimax",          // minimax | edge | local
      "voice": "female-voice-01",   // MiniMax 语音 ID
      "edgeVoice": "zh-CN-XiaoxiaoNeural",  // Edge TTS 语音
      "speed": 1.0,
      "volume": 0.8
    },
    "window": {
      "scale": 1.0,                   // 角色缩放倍数
      "alwaysOnTop": true,            // 全局置顶
      "transparent": true,            // 背景全透明
      "clickThrough": true,           // 非角色区域鼠标穿透
      "x": "right",                   // 默认位置: right | left | center | <number px>
      "y": "bottom"                   // 默认位置: top | bottom | center | <number px>
    },
    "ui": {
      "showBubble": true,
      "autoTTS": true,
      "showToolbar": true
    }
  }
}
```

---

## 十三、关键权衡

| 决策点 | 选择 | 理由 |
|--------|------|------|
| 嵌入式窗口方案 | Electron | 无边框透明窗口成熟，Web 技术栈统一 |
| TTS 合成位置 | 后端（Hono 代理） | 统一管理 API Key，不暴露给前端 |
| Live2D SDK 版本 | Cubism 4 for Web | 文档全，社区模型多 |
| 前端构建 | 零构建（vanilla TS） | 避免引入 Webpack/Vite 增加复杂度 |
| 默认模型 | Lucky 自定义 | 项目品牌一致性 |

---

## 十四、风险

| 风险 | 缓解 |
|------|------|
| Electron 包体积大 | 仅作为可选功能，`--live2d` flag 控制是否启动 |
| Live2D SDK 许可 | 确认免费许可覆盖范围 |
| 默认模型无素材 | 可使用 Live2D 官方示例模型作为占位 |
| MiniMax TTS API 变动 | 抽象层隔离，可随时切换引擎 |
