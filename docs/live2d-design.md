# Live2D 桌面宠物设计文档

## 一、项目定位

**lucky-live2d** 是一个**独立的桌面宠物 Electron 应用**，与 lucky 后端项目**平级部署**、完全解耦。它通过 HTTP 消费 lucky 暴露的两个端点：

- `POST /api/v1/chat`（既有，SSE 流式对话）
- `POST /api/v1/tts`（合成语音，返回 `audio/mpeg`）

lucky-live2d **不**直接调用后端任何模块、不读后端任何文件、不知道后端代码结构。它仅按 HTTP 协议与后端通信。

## 二、目标

- 提供一个**无边框、背景全透明**的桌面悬浮窗，显示 Live2D 角色
- 角色可与用户对话（流式文本 + TTS 语音 + 口型同步）
- 角色可拖动、可点击交互
- 提供右键菜单、设置面板等桌面宠物常见 UI 行为

---

## 三、架构总览

### 3.1 双项目关系

lucky-live2d 是**独立**的桌面宠物 Electron 应用，与 lucky 后端项目**平级部署**、完全解耦。

```
WebstormProjects/
├── lucky/                          ← 后端项目（既有，独立维护）
│   ├── src/api/...
│   ├── src/services/...
│   └── ...
│
└── lucky-live2d/                   ← 本设计文档描述的项目
    ├── package.json
    ├── src/main/...
    ├── src/preload/...
    └── renderer/...
```

两项目**完全解耦**：
- 各自独立的 `package.json`、`node_modules`、构建系统、部署流程
- 唯一的耦合点：lucky-live2d 通过 HTTP 协议与后端通信（默认 `http://localhost:14521`）
- lucky 后端不知道 lucky-live2d 的存在
- 不读不写外部文件系统的其他位置（仅 `~/.lucky/` 范围内）

### 3.2 通信通道（4 条）

```
┌──────────────────────────────────────────────────────────────┐
│ 通道 1：lucky-live2d Renderer → lucky 后端（HTTP/SSE）       │
│   ├── POST   /api/v1/chat                对话流式（既有）      │
│   └── POST   /api/v1/tts                 合成语音 → audio/mpeg│
│                                                              │
│ 通道 2：lucky-live2d Renderer → Main（IPC，preload 桥接）    │
│   ├── lucky.settings.get / update       本地配置读写         │
│   ├── lucky.personas.list / current     persona 文件读       │
│   ├── lucky.window.setAlwaysOnTop ...   窗口控制              │
│   └── lucky.events.on(channel, cb)      订阅 watcher 推送     │
│                                                              │
│ 通道 3：lucky-live2d Renderer ← live2d:// 协议（零网络资源）  │
│   └── live2d://<id>/<file>  →  ~/.lucky/live2d/<id>/<file>   │
│                                                              │
│ 通道 4：lucky-live2d Main ↔ ~/.lucky/live2d-config.json      │
│   └── 本地 UI 配置（sessionId、apiBaseUrl）                  │
└──────────────────────────────────────────────────────────────┘
```

### 3.3 lucky-live2d 内部模块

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

每个模块：
- 构造函数接收 `EventBus` 实例
- 通过 `bus.on('event', handler)` 订阅，`bus.emit('event', data)` 发布
- 不直接引用其他模块，完全解耦

### 3.4 事件总线设计

| 事件名称 | 发出者 | 接收者 |
|---------|--------|--------|
| `dialogue:user-message` | (用户输入) | Live2DView, DialogueManager |
| `dialogue:ai-message-start` | ChatClient | Live2DView, DialogueManager, TTSClient |
| `dialogue:ai-message` | ChatClient | DialogueManager, TTSClient |
| `dialogue:stream-token` | ChatClient | BubbleRenderer |
| `dialogue:ai-message-end` | ChatClient | Live2DView, DialogueManager |
| `dialogue:error` | ChatClient | Live2DView, DialogueManager |
| `motion:state-change` | Live2DView | BubbleRenderer, TTSClient |
| `motion:idle` | MotionPlayer | Live2DView |
| `motion:listening` | Live2DView | (内部) |
| `motion:thinking` | Live2DView | (内部) |
| `motion:speaking` | Live2DView | LipSync |
| `motion:happy` | Live2DView | (内部) |
| `motion:sorry` | Live2DView | BubbleRenderer |
| `tts:audio-ready` | TTSClient | AudioPlayback, LipSync |
| `tts:speech-start` | AudioPlayback | MotionPlayer |
| `tts:speech-end` | AudioPlayback | MotionPlayer |
| `model:switch` | PanelManager | Live2DView |
| `input:toggle` | (双击) | InputBox |
| `input:submit` | InputBox | ChatClient |
| `interaction:tap-head` | (点击头) | MotionPlayer |
| `interaction:tap-body` | (点击身体) | MotionPlayer |
| `interaction:tap-foot` | (点击脚) | MotionPlayer |
| `interaction:drag-start` | (拖拽) | MotionPlayer + IPC |
| `interaction:drag-end` | (拖拽释放) | MotionPlayer |
| `interaction:idle-timeout` | (空闲计时器) | MotionPlayer |
| `config:update` | SettingsPanel | ConfigService (IPC) |

---

## 四、UI 设计

### 4.1 核心概念：桌面精灵

Live2D 窗口是一个**背景完全透明、无边框**的悬浮层。用户看到的是角色 + 对话气泡浮在桌面上，没有"窗口"的感觉。

### 4.2 窗口设定

```
窗口尺寸：       根据角色大小自适应（默认 400 × 600）
窗口类型：       无边框、背景全透明、所有工作区可见、鼠标穿透非角色区域
置顶：           始终置顶（可切换）
默认位置：       屏幕右下角
```

### 4.3 视觉效果（桌面全貌）

```
╔══════════════════════════════════════════════════════════════════╗
║                    桌面（1920 × 1080）                            ║
║                                                                  ║
║    ╔════════════════════════════════════╗                         ║
║    ║  VS Code / 浏览器 / 其他应用        ║                         ║
║    ║                                    ║                         ║
║    ║                                    ║                         ║
║    ╚════════════════════════════════════╝                         ║
║                                                                  ║
║                                                                  ║
║                   ┌──────────────────────┐                       ║
║                   │                      │                       ║
║                   │       Live2D         │  ← 透明悬浮窗         ║
║                   │       角色           │     只看到角色         ║
║                   │                      │     没有窗口边框       ║
║                   │                      │     没有标题栏         ║
║                   │                      │                       ║
║                   └──────────┬───────────┘                       ║
║                              │                                  ║
║      .─────────────────.     │    .─────────────────.          ║
║     (  需要我帮你        )   │   (  帮我搜一下        )         ║
║     (  做什么吗？       )    │   (  新闻...          )          ║
║      `─────────┬───────'    │    `────────┬────────'          ║
║                │            │             │                    ║
║            AI 气泡          │         用户气泡                  ║
║            (左侧)           │         (右侧)                   ║
║                             │                                  ║
╚══════════════════════════════════════════════════════════════════╝

   ↑ 桌面全貌：角色浮在工作窗口之上，气泡在角色两侧
   背景完全透明，角色之外的区域鼠标点击穿透到下层
```

关键设计原则：
- **窗口 = 角色 + 气泡**：默认干净视图，只看到角色。面板和输入框按需出现
- **对话气泡贴着角色**：出现在角色头顶/旁边，有小三角指向角色
- **控制面板右键弹出**：竖列图标菜单，右键角色时出现在角色右侧
- **字符毫秒级淡入淡出**：消息来→气泡弹出→播放 TTS→几秒后自动消失

### 4.4 对话气泡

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

### 4.5 控制面板（右键弹出）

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
| 角色 ▸ | 列出现有角色，点击 → 重新加载模型 + 切换 voice |
| ⚙ 设置... | 弹出设置面板 |
| 🎤 TTS 开关 | 即时切换 TTS 开/关，绿色圆点表示当前状态 |
| 🔊 音量 | 展开音量滑块子面板 |
| 📌 置顶 | 切换窗口置顶，☑ 表示已置顶 |
| 👤 退出 Live2D | 关闭 Live2D 窗口 |

### 4.6 设置面板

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
```

含 sessionId（带"扫描 `~/.lucky/sessions/`"按钮）和 apiBaseUrl 编辑项。

### 4.7 交互动作

#### 交互的自然感

角色不是按钮，是一个有脾气的小家伙。同样的事件在不同时机触发，反应会有微妙差异：

| 你做了什么 | 角色的感觉 |
|-----------|-----------|
| 用户输入消息 | 角色像被戳了一下——先愣 0.3s，然后转过来歪头看你，再低头想 |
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

#### 用户的自然流程

```
你输入了 "帮我搜索新闻" ──→ 角色感知到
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

#### 情绪流（不是状态机，是情绪）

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
- 说完了不会立刻变回扑克脸，会保留 1-2s 的余韵微笑，再慢慢回到日常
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

### 4.8 输入框

双击角色后，在角色脚下展开输入框，可直接键入文字通过 chat 接口发送。Enter 发送，Esc 或点击其他地方关闭。

#### 整体布局（输入框展开态）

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

#### 收起态

空闲时不显示输入框，只显示角色 + 面板。双击后在上方展开。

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

#### 输入框动画

```
展开: 从角色脚下「冒」出来——带弹性回弹，像弹簧玩具浮上来
收起: 「缩」回角色脚下，文字先淡，框再收
发送: 文字轻轻消散 → placeholder 闪两下 "发送中..." → 软软缩回 → 角色开始思考
```

### 4.9 窗口行为

```
窗口尺寸随角色大小自适应（不设固定 width/height）
默认窗口位置：屏幕右下角（x: right-420, y: bottom-620）
置顶：默认开启，z-order 在所有普通窗口之上
透明穿透：角色透明区域鼠标事件穿透到下层窗口
```

---

## 五、技术选型

| 层 | 选型 | 理由 |
|----|------|------|
| 桌面容器 | **Electron 32 LTS** | 无边框透明窗口成熟；TS 生态统一；chromium 内置 Web Audio API |
| 构建脚手架 | **electron-vite** | Vite 7 + 三入口（main/preload/renderer）开箱即用 |
| 语言 | **TypeScript 5.6** | 强类型 |
| Live2D 渲染 | **pixi.js v7 + pixi-live2d-display 0.4** + vendored `live2dcubismcore.min.js` | 高阶 API（motion / lip sync / 命中检测开箱即用） |
| UI 框架 | **React 18.3.1 + TypeScript + @vitejs/plugin-react** | 与 `lucky-live2d` 实际实现一致；TSX 单文件组件；React 生态（hook / context）成熟 |
| 样式 | 原生 CSS + CSS variables | 5 个组件不值得开 PostCSS |
| 文件监听 | **chokidar 4** | 跨平台一致，原子写检测 |
| SSE 客户端 | **@microsoft/fetch-event-source** | 原生 EventSource 只支持 GET；chat 接口用 POST+SSE |
| IPC 校验 | **zod 3.25** | 入参/出参校验 |
| 打包分发 | **electron-builder** | NSIS/dmg/AppImage 三平台产物成熟 |

## 六、目录结构

```
lucky-live2d/                              独立项目根目录
├── package.json
├── tsconfig.json
├── tsconfig.node.json
├── electron.vite.config.ts
├── electron-builder.yml
├── README.md
├── .gitignore
│
├── src/                                   # Electron Main + Preload
│   ├── main/
│   │   ├── index.ts                       入口：parseSettings、createWindow、挂 IPC
│   │   ├── settings.ts                    ~/.lucky/live2d-config.json 读写
│   │   ├── lucky-paths.ts                 跨平台 ~/.lucky 路径
│   │   ├── window-options.ts              窗口默认参数（硬编码）
│   │   ├── protocol.ts                    live2d:// 协议 + 路径防穿越
│   │   ├── persona-watcher.ts             chokidar 监听 + IPC 推送
│   │   ├── personas.ts                    list / current / hasModel
│   │   ├── window-control.ts              setAlwaysOnTop / setIgnoreMouseEvents / close
│   │   └── log.ts                         pino
│   │
│   └── preload/
│       └── index.ts                       contextBridge.exposeInMainWorld
│
├── renderer/                              # React 18 + Vite 5
│   ├── index.html
│   ├── main.tsx                           ReactDOM.createRoot 入口
│   ├── app.tsx                            根组件（Context Provider 组合）
│   ├── style.css
│   ├── env.d.ts                           window.lucky 类型声明
│   │
│   ├── lib/                               第三方 vendored
│   │   └── live2dcubismcore.min.js
│   │
│   ├── core/
│   │   ├── api-client.ts                  fetch + fetchEventSource 封装
│   │   ├── event-bus.ts                   内部事件
│   │   ├── stores.tsx                     React Context + useSyncExternalStore 状态
│   │   └── types.ts                       共享类型
│   │
│   ├── live2d/
│   │   ├── stage-component.tsx            PIXI Canvas 容器组件
│   │   ├── stage.ts                       PIXI Application
│   │   ├── model-loader.ts                live2d://<id>/<id>.model3.json
│   │   ├── interactions.ts                拖拽、点击头/身/脚、长闲
│   │   └── emotions.ts                    情绪流
│   │
│   ├── chat/
│   │   ├── manager.tsx                    气泡栈
│   │   ├── bubble.tsx                     气泡（打字机）
│   │   ├── input.tsx                      胶囊输入框
│   │   └── sse-client.ts                  POST + SSE
│   │
│   ├── tts/
│   │   ├── client.ts                      POST /api/v1/tts
│   │   ├── playback.ts                    AudioContext
│   │   └── lip-sync.ts                    AnalyserNode → ParamMouthOpenY
│   │
│   ├── data/
│   │   └── voices.ts                      引擎语音元数据（下拉用）
│   │
│   └── ui/
│       ├── toolbar.tsx
│       ├── settings.tsx                   含 sessionId、apiBaseUrl 编辑
│       └── action-menu.tsx
│
└── resources/                             应用图标
    ├── icon.png
    └── icon.ico
```

## 七、共享文件系统约定

```
~/.lucky/                                  ← 共享数据目录
├── config.json                            后端配置
├── live2d-config.json                     ← lucky-live2d 拥有
├── sessions/<sid>/session.json
├── characters/<id>/persona.json
└── live2d/<id>/                           ← lucky-live2d 读（live2d:// 协议）
    ├── <id>.model3.json
    ├── textures/
    ├── motions/
    └── physics.physics3.json (可选)
```

**核心约定**：`persona.id` ↔ `live2d/<id>/` 目录名 1:1 映射，无字段映射。

---

## 八、lucky-live2d 自己的配置

存于 `~/.lucky/live2d-config.json`：

```typescript
// lucky-live2d/src/main/settings.ts
const SettingsSchema = z.object({
  sessionId:  z.string().default("main"),                       // 当前 session（启动后可在 UI 改）
  apiBaseUrl: z.string().default("http://localhost:14521"),     // 后端 HTTP 地址
}).default({});
```

UI 相关的窗口/交互默认值（位置、缩放、置顶、clickThrough 等）**在代码里硬编码合理值**，不暴露为配置。

| 项 | 默认值 |
|----|--------|
| 窗口尺寸 | 400 × 600 |
| 透明 | true |
| 无边框 | true（`frame: false`） |
| 置顶 | true |
| 鼠标穿透 | true（非角色区） |
| 默认位置 | 屏幕右下角（offset 20px） |
| Bubble 最大数 | 3（同时显示） |
| TTS 自动播放 | true |
| 语速 | 1.0 |
| 音量 | 0.8 |

---

## 九、HTTP 契约（lucky-live2d 作为客户端视角）

### 9.1 `POST /api/v1/chat`

```typescript
// 请求
{ sessionId: string, message: string, stream?: boolean, tools?: any[] }
// sessionId 由 lucky-live2d 的 settings 提供，前端代码无需另设常量

// 响应（SSE）
data: {"token": "你"}
data: {"token": "好"}
data: [DONE]
```

### 9.2 `POST /api/v1/tts`

```typescript
// 请求
{ text: string, voice: string, engine?: string, speed?: number, volume?: number, pitch?: number }

// 响应：audio/mpeg 二进制流
```

### 9.3 错误处理

| HTTP 状态 | 含义 | 客户端行为 |
|----------|------|----------|
| 400 | 入参校验失败 | 弹 toast 提示，停止对话 |
| 500 | 后端异常 | 弹 toast 提示，重试按钮 |
| SSE 中断 | 网络/服务异常 | 自动重连（fetch-event-source 内建） |

---

## 十、IPC 契约（preload 暴露的 `window.lucky`）

```typescript
declare global {
  interface Window {
    lucky: {
      settings: {
        get(): Promise<{ sessionId: string; apiBaseUrl: string }>;
        update(patch: { sessionId?: string; apiBaseUrl?: string }): Promise<{ sessionId: string; apiBaseUrl: string }>;
      };
      personas: {
        list(): Promise<Persona[]>;
        current(): Promise<Persona>;
        hasModel(id: string): Promise<boolean>;
      };
      window: {
        setAlwaysOnTop(on: boolean): Promise<void>;
        setIgnoreMouseEvents(ignore: boolean, forward?: boolean): Promise<void>;
        close(): Promise<void>;
      };
      events: {
        on(channel: string, cb: (p: unknown) => void): () => void;
      };
    };
  }
}
```

事件 channel（3 个）：
- `personas:list-changed` — 角色增删
- `personas:detail-changed` — 角色详情变化
- `session:persona-changed` — 当前 session 绑定的 persona 变了

---

## 十一、典型场景与触发链

| 场景 | 触发链（lucky-live2d 视角） |
|------|----------------------------|
| **lucky-live2d 启动** | `loadSettings()` 读 `~/.lucky/live2d-config.json` → `createWindow` → 启 watcher 看 `~/.lucky/sessions/<sessionId>/session.json` → renderer 调 `personas.current` → 加载 `live2d://<id>/<id>.model3.json` |
| **用户在设置面板改 sessionId** | 调 `lucky.settings.update({sessionId:"catgirl"})` → main `rebindSession()` → 旧 watcher 关闭 → 新 watcher 看 catgirl session 文件 → 推 `session:persona-changed` → renderer 重新拉 persona → 切模型 |
| **用户编辑 `~/.lucky/characters/<id>/persona.json`** | chokidar 监到 → 推 `personas:detail-changed` → renderer 重新拉当前 persona |
| **AI 流式回复** | `streamChat` 流式 token → `bubble` 打字机 → 完整后 `tts(text, persona.voice)` → `playback` 播放 → `lip-sync` 驱动 `ParamMouthOpenY` |
| **用户戳角色身体** | 命中检测 → `motion:tap-body` 事件 → `MotionPlayer` 触发随机动作 |
| **用户拖动角色** | 鼠标事件 → 调 IPC `window:drag` → Main 调 `BrowserWindow.setPosition` |
| **用户启动后端后立即打开 lucky-live2d** | 后端 HTTP 服务已运行；lucky-live2d 直接调用 `/api/v1/chat` 和 `/api/v1/tts` |

---

## 十二、实施阶段

| Phase | 工作 | 验证 |
|-------|------|------|
| **P1** 项目骨架 | `electron-vite` init + tsconfig + package.json + transparent 窗口 | `npm run dev` 启动看到透明窗口 |
| **P2** `live2d://` 协议 + 模型加载 | `protocol.ts` + `model-loader.ts` + 加载占位模型 | 角色渲染出来 |
| **P3** Chat 接入 | `api-client` + `sse-client` + `bubble` + `input` | 输入消息 → 流式 token 渲染 |
| **P4** TTS + 口型 | `client` + `playback` + `lip-sync` + 自动播放 | 回复有语音、嘴跟动 |
| **P5** 持久化交互 | `persona-watcher` + 右键菜单 + 拖拽 + 长闲 | 编辑 persona.json 角色实时变 |
| **P6** 设置面板 | sessionId / apiBaseUrl 编辑 | 改完生效，窗口不重启 |
| **P7** UI 抛光 | 气泡动画、情绪 blend、键盘快捷键 | 设计细节落地 |
| **P8** 打包 | electron-builder 三平台产物 | 安装包可分发 |

---

## 十三、关键权衡

| 决策 | 选择 | 理由 |
|------|------|------|
| 项目划分 | 独立 Electron 应用，与 lucky 平级 | 部署/构建/分发独立；互不污染 |
| 配置存储 | `~/.lucky/live2d-config.json`，与后端 `config.json` 同目录 | 用户只记一个根目录 |
| sessionId 概念 | UI 配置项；用户启动时确定，UI 可改 | 桌面宠物"它代表哪个 session"是客户端自己的事 |
| Chat 端点 | 复用既有 `/api/v1/chat` | 消费既有能力，不造轮子 |
| TTS 端点 | 消费 `/api/v1/tts` | API key 留后端；前端只发文本和语音参数 |
| Live2D 渲染 | pixi.js + pixi-live2d-display | 高阶 API，lip sync / 命中检测开箱即用 |
| UI 框架 | React 18 + TSX | 与 `lucky-live2d` 实际实现保持一致；React 生态对 IPC 桥 / 异步订阅更直观 |
| Chat 协议 | SSE（POST + EventSource patch） | 长文本流式 + 自动重连 |
| 文件监听 | chokidar on `~/.lucky/characters/` 和 `sessions/<id>/` | 改 persona.json / 切 session 角色自动变 |
| 气泡位置算法 | 用户右侧固定 / AI 左侧右侧交替 + 角色位置自适应 | 避免遮挡；视觉对齐 |
| 情绪模型 | 连续光谱（blend），非状态机 | 角色不机械；行为自然 |
| 窗口透明 + 鼠标穿透 | 角色区域 clickable，其它区域 forward=true | 桌面感不破坏用户工作 |

---

## 十四、风险与缓解

| 风险 | 缓解 |
|------|------|
| **Cubism Core 许可** | 验证 Live2D 商业许可范围；个人/小规模项目免费 |
| **Electron 包体积**（~120MB） | electron-builder 配置精简；可选 headless 安装 |
| **Live2D 模型缺失** | `hasModel(id)` 检查；缺失则在气泡里显示"未找到模型"提示，不崩溃 |
| **SSE 长连接断开** | `@microsoft/fetch-event-source` 内建重连；renderer 状态机处理重连 |
| **lucky-live2d 不知道后端端口变了** | `apiBaseUrl` 改后通过 `settings.update` 推 renderer；下次 fetch 自动用新地址 |
| **多 lucky-live2d 实例** | 各自独立 sessionId；互相不感知 |
| **气泡数量爆炸** | 硬上限 3 条；超出触发"飘走"动画消失 |
| **右键菜单在角色边缘** | 命中区域 + 容错 padding 8px；菜单弹出后用 setIgnoreMouseEvents(false) 接管 |

---

## 十五、第三方资产许可

| 资产 | 来源 | 许可 |
|------|------|------|
| `live2dcubismcore.min.js` | Live2D 官方 SDK | 收入 < 1000 万日元/年免费；商用需 Pro License |
| 示例模型 | Cubism 官方示例 | 个人/研究用免费，商用受限 |
| `pixi-live2d-display` | MIT |  |
| `@microsoft/fetch-event-source` | MIT |  |
| `chokidar` | MIT |  |
