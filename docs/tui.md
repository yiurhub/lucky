# TUI 设计

## 一、工程架构

### 1.1 设计原则

| 原则 | 做法 |
|------|------|
| **抽象** | `ChatModelAdapter` 接口隔离 UI 运行时和 Agent 调用，`useCommand()` hook 封装命令调度 |
| **封装** | 每个组件只接收 Props，不直接引用其他组件。中断数据通过 `InterruptProvider` 上下文流转 |
| **组件化** | 每个 `<MessageLine>` / `<ToolCallCard>` / `<InterruptRenderer>` 独立渲染，组合为完整页面 |
| **去硬编码** | 颜色/间距/边框全在 `design/tokens.ts` 集中定义，Persona 名称从 `getActivePersona()` 动态获取 |
| **可扩展** | 新增命令只需在 `use-command-handler.ts` 加一行 `{ pattern, handler }`；新增工具渲染逻辑在 `ToolCallCard` 加 case |
| **Lazy import** | 所有服务（memory、filesystem、skill 等）在使用时才 `await import()`，TUI 启动不加载 CLI 代码 |

### 1.2 组件树

```
startTUI(sessionId)
  └─ <App>
       ├─ <StatusBar>           sessionId · persona · sandbox · ns · model
       ├─ GlobalInterrupt       tool_approval 全局置顶（ask_user 走 ToolCallCard 内联）
       ├─ <InterruptProvider>   中断状态上下文，跨组件传递
       │    └─ ThreadPrimitive
       │         ├─ Empty        Logo + /help 等建议
       │         ├─ Messages     虚拟滚动消息列表（windowSize=10）
       │         │    └─ MessageLine  每条消息一个
       │         │         ├─ MarkdownText  用户/助手文本
       │         │         ├─ ToolCallCard  工具调用卡片
       │         │         │    ├─ InterruptRenderer  ask_user 内联交互
       │         │         │    ├─ DiffBlock          write 的 diff 输出
       │         │         │    └─ FoldResult         长文本折叠
       │         │         └─ reasoning dim box
       │         └─ InputArea     MultilineInput + 命令补全下拉
       └─ LoadingPrimitive   等待中旋转点
```

### 1.3 数据流

```
用户输入 "帮我搜索"（非 / 开头）
  → InputArea.send()
    → ComposerPrimitive → ChatModelAdapter.run()
      → invoke(text, { sessionId, streaming: true })
        → AsyncGenerator<StreamChunk>
          → TokenHandler 累积 text / reasoning / tool_start / tool_end
          → 每 80ms yield 一批 content parts
          → yield { content, status: { type: "complete" } }

遇到 interrupt →
  → setInterruptDataGlobal(data)    ← 推入 React 上下文
  → await onInterrupt(data)        ← Promise，等待用户操作
    → InterruptRenderer 渲染选项
    → 用户按键 → onResolve()       ← 解除阻塞
  → invoke("", { resume })          ← 恢复 Agent
  → 继续流式输出
```

### 1.4 设计令牌（`design/tokens.ts`）

```
颜色:
  role.user       cyan          tool.running    yellow
  role.assistant  green         tool.ok         green
  tool.error      red           tool.name       dim
  diff.add        #326135       diff.del        #782e36
  diff.text       whiteBright   reasoning       dim
  statusBar:
    sessionId     cyan          persona         yellow
    sandbox       green         model           dim
  interrupt:
    header        yellow        active          cyan
  risk: low=green medium=yellow high=red
  mute           dim           bright          whiteBright

间距:
  messageIndent  2             resultIndent   2
  sectionGap     1

边框:
  statusBar      round         input           single
  logo           round

尺寸:
  messageWindow  10             foldMax         20
  multilineMaxHeight 15         pasteThreshold  200
```

### 1.5 命令系统（17 个命令，统一 `{ pattern, handler }` 注册）

```
/persona [id]        切换 persona          /memory search <q>  搜索记忆
/persona list        列出 persona          /memory add <c>     添加记忆
/memory list         列出记忆(20条)        /file list          列出文件
/file read <path>    读取文件              /task list          列出任务
/task stats          任务统计              /skill list         列出技能
/cron list           列出定时任务          /search <kw>        全局搜索
/model               显示模型              /new                新建 session
/session <id>        切换 session          /help               帮助
/quit | /exit        退出
```

新增命令只需在 `use-command-handler.ts` 数组里加一条，不改其他任何文件。

---

## 二、组件

### 2.1 StatusBar

```
╭──────────────────────────────────────────────────────────────────╮
│ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet-20250408 │
╰──────────────────────────────────────────────────────────────────╯
  cyan       yellow   green         dim           dim
```

`round` 边框，一行。字段间 `│` 分隔。`persona`、`ns` 只在该值为真时才渲染。

### 2.2 Logo

```
  ╭─────────────────────────╮
  │   ██╗     ██╗   ██╗ ██████╗██╗  ██╗██╗   ██╗  │
  │   ██║     ██║   ██║██╔════╝██║ ██╔╝╚██╗ ██╔╝  │
  │   ██║     ██║   ██║██║     █████╔╝  ╚████╔╝   │
  │   ██║     ██║   ██║██║     ██╔═██╗   ╚██╔╝    │
  │   ███████╗╚██████╔╝╚██████╗██║  ██╗   ██║     │
  │   ╚══════╝ ╚═════╝  ╚═════╝╚═╝  ╚═╝   ╚═╝     │
  │                                                  │
  │  LUCKY AI   v0.1.0                               │
  ╰─────────────────────────╯
```
粗体青色，`round` 边框青色。LUCKY AI 白字青底，v0.1.0 dimmed。

### 2.3 MessageLine

```
  用户消息:                              助手消息:

  You                                    Lucy
  ╔══════════════════╗                   Hello! How can I help you today?
  ║ hello            ║                   With **bold** and - lists.
  ╚══════════════════╝
  cyan bold · bg="blackBright"            green bold · <MarkdownText>
  白字黑底块（实色背景，非边框）           Markdown 渲染

  reasoning 块:
    ▸ I should use bash...              ← dimmed · 缩进 2 列
```

| 角色 | 颜色 | 容器 | 渲染 |
|------|------|------|------|
| 用户 | cyan bold | `<Box bg="blackBright">` | 白字黑底实色块 |
| 助手 | green bold | `<MarkdownText>` | bold / list / code |
| 思考 | dimmed | `<Box>` | 纯文字 · indent 2 · marginBottom 1 |

### 2.4 ToolCallCard

```
  执行中:                        完成:                            错误:
  bash [running…] ls src/        bash [ok] ls src/              bash [error] npm install
  ───────────────────────          agents  cli  config...         npm ERR! EACCES...
    toolName dim                 230ms                            │
    [running…] yellow            ─────────                        └─ 红色
    args dim                     结果 dimmed
                                 耗时 dimmed（仅 meta.timing=true 的工具）

  write 带 diff:
  write [ok] src/hello.ts
    ⎿ Added 3 line(s), removed 0 line(s)
        1   +  export function hello() {     ← 绿色背景 #326135
        2   +    console.log("Hi");           ← 绿色背景
        3   +  }
```

`[running…]` 黄色、`[ok]` 绿色、`[error]` 红色。bash 显示耗时（<1000ms 显示毫秒，>=1000ms 显示秒）。write 通过 gitdiff-parser 渲染 unified diff，行号 4 位对齐。非 diff 结果超过 20 行折叠为 `│ ... (N more lines)`。

### 2.5 InterruptRenderer

```
  ask_user（内联在 ToolCallCard）               tool_approval（全局置顶，App.tsx line 37 过滤 ask_user）

  ask_user                                      ● tool_approval
  ?  Which file should I delete?                The agent wants to run 3 tool call(s). Review:
                                                 ▶ [1] bash  high
  [1] ▶ error-2026-06-10.log                         rm -rf /etc/config.d/*.json
  [2]   error-2026-06-11.log                     [2] write  medium
  [3]   error-2026-06-12.log                         Overwrites /etc/config.d/app.json
  [4]   write your own…                          [3] read_file  low
                                                     Reads /etc/config.d/backup.json
  ↑↓=navigate  1-9=select
                                                 y=approve all  n=reject all  1-9=toggle  Enter=approve selected
  ? = dim
  ▶ = 当前高亮，亮青色                             ● tool_approval = bold yellow
  1-9 直接选                                      risk: low=green  medium=yellow  high=red
  write your own… → 自定义输入模式                  1-9 toggle，[selected] 标记已勾选
```

### 2.6 InputArea

```
  ──────────────────────────────────────────────────────────────────
   ❯ _
  ──────────────────────────────────────────────────────────────────
    whiteBright · `single` dimmed · `borderLeft={false} borderRight={false}`

  正常态:                                           中断态:
  ────────────────────────────────────────          ┌──────────────────────────────────────┐
   ❯ 用户输入中...                       │          │ ❯ Waiting for your response above…   │
  ────────────────────────────────────────          └──────────────────────────────────────┘
     MultilineInput                                   静态 dimmed 文字，不可编辑
     placeholder: "Type message (Enter=send,
     Shift+Enter=newline) or / for commands..."
     最大 15 行，粘贴超 200 字符显示 [Pasted block #N]
     ↑↓ 浏览历史（最大 100 条，/ 命令不进历史）

  命令补全（输入 / 触发）:
  ────────────────────────────────────────
   ❯ /pe                                │
  ────────────────────────────────────────
    /persona list                          ← 下拉，↑↓ 选择
    /help                                  Tab 补全，Enter 提交
                                           /xyz 无匹配时不下拉
```

---

## 三、场景

### 3.1 空状态
```
╭──────────────────────────────────────────────────────────────────╮
│ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet-20250408 │
╰──────────────────────────────────────────────────────────────────╯

   ╭─────────────────────────╮
   │      LUCKY ASCII ART     │
   │      LUCKY AI  v0.1.0    │
   ╰─────────────────────────╯

   /help  /persona list  /memory list  /task list  /file list  /model  /new  /session

 ────────────────────────────────────────────────────────────────────
  ❯ _                                                              │
 ────────────────────────────────────────────────────────────────────
```
Logo 青色粗体 `round` 边框。建议行 dimmed 水平排列。

### 3.2 完整一轮 ReAct
```
╭──────────────────────────────────────────────────────────────────╮
│ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet-20250408 │
╰──────────────────────────────────────────────────────────────────╯

  Lucy                                                       ← green bold
    Let me check what's in src/ for you.

    ▸ I should use bash to list files                        ← dimmed

    bash [ok] ls src/                                         ← name dim, [ok] green
      agents  cli  config  hooks  index.ts  mcp  services  tui  utils
      230ms                                                   ← dimmed

    ▸ Now let me summarize...

    Here's what's in src/:                                    ← Markdown 渲染
    - **agents/** — AI agent logic and tools
    - **cli/** — command-line interface
    …

  You                                                         ← cyan bold
    what is in src/                                            ← 黑底白字块

 ────────────────────────────────────────────────────────────────────
  ❯ _                                                              │
 ────────────────────────────────────────────────────────────────────
```

### 3.3 写文件 diff
```
╭──────────────────────────────────────────────────────────────────╮
│ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet-20250408 │
╰──────────────────────────────────────────────────────────────────╯

  Lucy

    write [ok] src/hello.ts
      ⎿ Added 3 line(s), removed 0 line(s)                  ← dimmed
          1   +  export function hello() {                   ← green bg #326135
          2   +    console.log("Hello, world!");             ← green bg
          3   +  }

    ▸ The file has been created.

  You
    write a new file

 ────────────────────────────────────────────────────────────────────
  ❯ _                                                              │
 ────────────────────────────────────────────────────────────────────
```

### 3.4 tool_approval 勾选
```
  ● tool_approval                                              ← bold yellow

  The agent wants to run 3 tool call(s). Review:              ← dimmed

  ▶ [1] bash  high  [selected]                                ← ▶ 高亮
      rm -rf /etc/config.d/*.json
    [2] write  medium  [selected]                             ← [selected] 绿色
      Overwrites /etc/config.d/app.json
    [3] read_file  low                                        ← low=green
      Reads /etc/config.d/backup.json                         ← reason dimmed

  y=approve all  n=reject all  1-9=toggle  Enter=approve selected
```

### 3.5 ask_user 选项 + 自定义输入
```
    ask_user
    ?  Which log file should I delete?                        ← ? dimmed

    [1] ▶ error-2026-06-10.log                                ← ▶ cyan
    [2]   error-2026-06-11.log                                ← idle white
    [3]   error-2026-06-12.log
    [4]   write your own…

    ↑↓=navigate  1-9=select                                   ← dimmed help

    ──────────── 切换到自定义输入 ────────────

    [1]   error-2026-06-10.log
    [2]   error-2026-06-11.log
    [3]   error-2026-06-12.log
    [4] ▶ access-2026-06-10.log_                              ← 闪烁光标

    Enter=submit  ↑/Esc=back                                   ← dimmed help
```

### 3.6 命令补全
```
╭──────────────────────────────────────────────────────────────────╮
│ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet-20250408 │
╰──────────────────────────────────────────────────────────────────╯

 ────────────────────────────────────────────────────────────────────
  ❯ /pe                                                            │
 ────────────────────────────────────────────────────────────────────
   /persona list                            ← cyan inverse（激活）
   /persona                                 ← dimmed（未激活）
   /help
```
`/` 触发模糊匹配，`↑↓` 移动，`Tab` 补全，`Enter` 提交，会同时触发送出和关闭下拉。无匹配时不下拉。

---

## 四、扩展指南

| 场景 | 改哪里 | 不改别处 |
|------|--------|----------|
| 新增命令 | `use-command-handler.ts` 加 `{ pattern, handler }` | — |
| 新增工具渲染 | `ToolCallCard.tsx` 加 meta 判断分支 | — |
| 调整颜色 | `design/tokens.ts` 改对应 token | — |
| 调整间距 | `design/tokens.ts` 改 spacing | — |
| 新增 persona | `~/.lucky/characters/<id>/persona.json` | — |
| 新增工具（Agent 端） | `agents/tools.ts` 加 `@ToolMeta` 装饰的工具函数 | — |
| 修改 StatusBar | `StatusBar.tsx` | — |
| 修改 Logo | `logo.tsx` | — |
