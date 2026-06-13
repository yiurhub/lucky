# TUI 界面设计

## 空状态（新 session，无消息）

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet-20250408 ║
╚══════════════════════════════════════════════════════════════════╝

  ╭──────────────────────────────────────╮
  │                                      │
  │        ██╗     ██╗   ██╗             │
  │        ██║     ██║   ██║             │
  │        ██║     ██║   ██║             │
  │        ██║     ██║   ██║             │
  │        ███████╗╚██████╔╝             │
  │        ╚══════╝ ╚═════╝              │
  │                                      │
  │        LUCKY AI                      │
  │        v0.1.0                        │
  │                                      │
  ╰──────────────────────────────────────╯

  /help  /persona list  /memory list  /task list  /file list  /model  /new  /session

┌──────────────────────────────────────────────────────────────────┐
│ ❯ _                                                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## 正常对话（一轮消息后）

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet-20250408 ║
╚══════════════════════════════════════════════════════════════════╝

You
  hello

Lucy
  Hello! How can I help you today?

┌──────────────────────────────────────────────────────────────────┐
│ ❯ _                                                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## ReAct 完整轮次

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet-20250408 ║
╚══════════════════════════════════════════════════════════════════╝

You
  what is in src/

Lucy
  Let me check the contents of src/ for you.

  ▸ I should use bash to list the files in src/

  bash [ok] ls src/
    agents  cli  config  hooks  index.ts  mcp  services  tui  utils

  ▸ Now let me summarize — the project has agents, CLI commands,
    config, hooks, MCP server, services, TUI components, and utils.

  The src/ directory contains the following top-level items:

  - **agents/** — AI agent logic and tool definitions
  - **cli/** — command-line interface commands
  - **config/** — configuration management
  - **hooks/** — shared React hooks
  - **index.ts** — main entry point
  - **mcp/** — Model Context Protocol server
  - **services/** — backend services (filesystem, memory, etc.)
  - **tui/** — terminal UI components
  - **utils/** — shared utilities

┌──────────────────────────────────────────────────────────────────┐
│ ❯ _                                                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## 多个工具调用（含运行中 + 完成 + 错误）

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:abc123 │ Lucy │ ● sandbox │ ns:project │ claude-sonnet       ║
╚══════════════════════════════════════════════════════════════════╝

You
  read and check src/index.ts

Lucy
  I'll read the file and then check for TypeScript errors.

  bash [ok] cat src/index.ts
    import { startTUI } from './tui/index.js';
    import { startServer } from './api/server.js';

    const mode = process.argv[2] || 'tui';
    if (mode === 'tui') startTUI();
    else startServer();
    1.2s

  ▸ The file has a clean entry point. Now let me type-check it.

  bash [running…] npx tsc --noEmit

┌──────────────────────────────────────────────────────────────────┐
│ ❯ _                                                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## 工具完成（所有结果展开）

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:abc123 │ Lucy │ ● sandbox │ ns:project │ claude-sonnet       ║
╚══════════════════════════════════════════════════════════════════╝

You
  write a new file

Lucy

  write [ok] src/hello.ts
    ⎿ Added 3 line
      1   +  export function hello() {
      2   +    console.log("Hello, world!");
      3   +  }

  ▸ The file has been created with a simple hello function.

┌──────────────────────────────────────────────────────────────────┐
│ ❯ _                                                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## 长输出折叠

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet           ║
╚══════════════════════════════════════════════════════════════════╝

Lucy

  bash [ok] cat src/tui/DESIGN.md
    # TUI 设计文档
    ## 1. 完整界面
    ╔══════════════════╗


    ▸ I should look at src/ for the entry point.

    │ ... (312 more lines)

  The design document is quite comprehensive with 300+ lines.

┌──────────────────────────────────────────────────────────────────┐
│ ❯ _                                                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## ask_user 交互

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet           ║
╚══════════════════════════════════════════════════════════════════╝

You
  delete old logs

Lucy
  I found several log files. Which one should I delete?

  ▸ There are 3 log files from different dates. I need to confirm
    which one to remove before proceeding.

  ask_user

  ?  Which log file should I delete?

  [1] ▶ error-2026-06-10.log
  [2] error-2026-06-11.log
  [3] error-2026-06-12.log
  [4] write your own...

  ↑↓=navigate  1-9=select

┌──────────────────────────────────────────────────────────────────┐
│ ❯ Waiting for your response above…                               │
└──────────────────────────────────────────────────────────────────┘
```

---

## ask_user 自定义输入

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet           ║
╚══════════════════════════════════════════════════════════════════╝

  ask_user

  ?  Which file should I delete?

  [1] error-2026-06-10.log
  [2] error-2026-06-11.log
  [3] error-2026-06-12.log
  [4] ▶ access-2026-06-10.log_

  Enter=submit  ↑/Esc=back

┌──────────────────────────────────────────────────────────────────┐
│ ❯ Waiting for your response above…                               │
└──────────────────────────────────────────────────────────────────┘
```

---

## ask_user 完成后

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet           ║
╚══════════════════════════════════════════════════════════════════╝

You
  delete old logs

Lucy
  ▸ There are 3 log files from different dates.

  ask_user [ok]  Which log file should I delete?
    error-2026-06-10.log

  bash [ok] rm logs/error-2026-06-10.log
    580ms

  Deleted logs/error-2026-06-10.log successfully.

┌──────────────────────────────────────────────────────────────────┐
│ ❯ _                                                              │
└──────────────────────────────────────────────────────────────────┘
```

---

## tool_approval 中断

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet           ║
╚══════════════════════════════════════════════════════════════════╝

You
  update all config files

Lucy
  ● tool_approval

  The agent wants to run 3 tool calls. Review:

  [1] ▶ bash  high
      rm -rf /etc/config.d/*.json

  [2] write  medium
      Overwrites /etc/config.d/app.json

  [3] read_file  low
      Reads /etc/config.d/backup.json

  y=approve all  n=reject all  1-9=toggle  Enter=approve selected

┌──────────────────────────────────────────────────────────────────┐
│ ❯ Waiting for your response above…                               │
└──────────────────────────────────────────────────────────────────┘
```

---

## tool_approval 单项切换

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet           ║
╚══════════════════════════════════════════════════════════════════╝

  ● tool_approval

  The agent wants to run 3 tool calls. Review:

  [1] ▶ bash  high  [selected]
      rm -rf /etc/config.d/*.json

  [2] write  medium  [selected]
      Overwrites /etc/config.d/app.json

  [3] read_file  low
      Reads /etc/config.d/backup.json

  y=approve all  n=reject all  1-9=toggle  Enter=approve selected

┌──────────────────────────────────────────────────────────────────┐
│ ❯ Waiting for your response above…                               │
└──────────────────────────────────────────────────────────────────┘
```

---

## 命令补全

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet           ║
╚══════════════════════════════════════════════════════════════════╝

You
  /help  /persona list  /memory list  /task list  /file list

┌──────────────────────────────────────────────────────────────────┐
│ ❯ /pe                                                            │
└──────────────────────────────────────────────────────────────────┘
  /persona list
```

---

## 空命令（无匹配）

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet           ║
╚══════════════════════════════════════════════════════════════════╝

┌──────────────────────────────────────────────────────────────────┐
│ ❯ /xyz                                                           │
└──────────────────────────────────────────────────────────────────┘

```

---

## 多轮对话 + 错误工具

```
╔══════════════════════════════════════════════════════════════════╗
║ sid:main │ Lucy │ ● sandbox │ ns:lucky │ claude-sonnet           ║
╚══════════════════════════════════════════════════════════════════╝

You
  install the dependencies

Lucy
  I'll check what package manager you're using and install deps.

  bash [ok] ls package-lock.json yarn.lock pnpm-lock.yaml
    package-lock.json
    230ms

  ▸ You're using npm. Let me install.

  bash [running…] npm install

Lucy
  bash [error] npm install
    npm ERR! code EACCES
    npm ERR! syscall open
    npm ERR! path /root/.npm/_cacache/tmp/…

  ▸ The install failed with a permission error. You may need to
    run with appropriate permissions or fix the npm cache.

  memory_add [ok] User uses npm, had EACCES error during install

┌──────────────────────────────────────────────────────────────────┐
│ ❯ _                                                              │
└──────────────────────────────────────────────────────────────────┘
```
