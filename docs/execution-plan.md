# Lucky × dsh 执行计划

> 依据：`docs/requirements.md`（需求唯一标准）+ 四个仓库的实地探查（dsh 源码、lucky 现状、lucky-live2d、cc-switch）。
> 探查结论与需求冲突处，以「决策点」列出，需协调者确认后执行。

> **⚠ 2026-09-05 架构收敛（用户指令，覆盖本文档中 loop 切换相关设计）**：
> lucky loop 移除，**只用 dsh 原生 loop**；权限 mode **只用 dsh 三个原生 preset**（lucky 规则 allow/deny 保留为前置门控插件）；审批路由**写死**（dsh 会话=内联卡，live2d 会话=OS 弹窗，无配置项）；skill/mcp/tools/memory/knowledge/effort/llm/scheduler/gateway/persona 全部作为 **dsh 原生插件的额外支持**保留；session/filesystem 已 dsh 原生。`dsh.loopDefault` / `dsh.permissionPreset` / 审批表面配置键全部删除。

> **⚠ 2026-09-05 仓库合并（用户指令）**：lucky + lucky-live2d 合并为**一个 monorepo**，结构参照 dsh（pnpm workspaces）：
> `apps/server`（原后端）+ `apps/desktop`（原 live2d Electron 端）+ `plugins/*`；根 package.json 一条命令并起 serve + 桌面端。
> **前置：架构收敛波（R1/R2/R4）落地后执行**，避免与进行中的源码编辑冲突。合并要点：workspace 协议替换 link:、每 app 独立 tsconfig/deps、`@/*` 别名随 app 迁移、build-plugins/tsconfig.plugins 路径更新、CLAUDE.md 重写、lucky-live2d 旧仓归档。

## 一、现状快照（探查结论）

### dsh 本体（`~/WebstormProjects/deepseek-harness`，npm 包 @deepseek-ai/dsh@0.1.1-rc.2）

- **一切皆插件**：vendored Cordis 插件树。插件 = `apply(ctx)` + `inject`，注册均为可逆 effect。没有 market 商店；插件安装 = profile 目录内 pnpm 安装 + `dsh.profile.bundles` 清单 + `cordis.patch.yml` patch 层。
- **Profile**：`$DSH_HOME/profiles/<name>/`（package.json + cordis.patch.yml + cordis.yml）。`web` 是默认 profile。官方 boot 路径 = `@deepseek-ai/dsh/lib/profile-boot-*.js` 的 `runProfile`（lucky 已改用，见下）。
- **Loop**：`ctx.agentLoop` 是插件，默认 `ReactLoopAgent`（`packages/core/agent-loop`）。会话事件走 append-only JSONL 日志（`session-persistence-jsonl`，另有 sqlite）；前端经 HTTP JSON-RPC `/api` + WebSocket downlink 消费。
- **"Deep diving..." 是前端派生标签**：`ChatView.tsx` 按 turn `status === 'open'` 渲染，硬编码英文，不是服务端事件 —— 前端零改动的保证条件是 lucky-loop 产出相同的 turn/step 会话事件。
- **Session**：`session.jsonl[.zstd]`，首行 header（id/createdAt/cwd/parentSession/agentPreset…），`SessionEventMap` 声明合并扩展；标题 = 日志内 `session/title` 事件；按 cwd 分组；模型绑定 = 每次请求 EpochHeader 配置。
- **Filesystem**：`ctx.fs` seam + fs-local 提供者 + 策略。**dsh 没有 file-history / 备份 / diff 回滚系统**（lucky 独有，见决策 D1）。
- **Providers**：`ctx.llm.registerConfigurableProviders`；默认 `llm-deepseek` 插件，route `deepseek-official`，`DEEPSEEK_API_KEY` env，默认 contextWindow **1_000_000**、maxTokens **256_000**，Bearer + attribution headers。
- **Cron/Task**：dsh 的 schedule 是**会话内提醒**（after/at/every，落在会话日志上），不是系统 cron；jobs = `ctx.jobs` 后台工作。
- **Permissions**：不是三种固定模式 —— 是 `SandboxMode`（read-only / workspace-write / danger-full-access）× `ApprovalPolicy` 的 **presets 配置表**（`permission-presets` 插件，默认两个 preset，custom 是派生态）。`/permission` 斜杠命令是 web 客户端的唯一写入口。
- **Slash commands**：`ctx.commands.register({name, description, input, handler})`，解析正则 `/^\/([a-z][a-z0-9_-]*)/`，补全走 input hint。
- **Gateway**：dsh 的 gateway = **Typert 类型化 RPC 代码生成网关**（`ctx.typertGateway`），不是网络网关。
- **样式**：确认 CSS Modules + `--dsw-*` token（`packages/client/ui-theme`），禁 Tailwind；i18n = `packages/client/locale`（en/zh 字典）。
- **CLI**：commander，只解析自己的 flags（web / plugin / --profile / --patch / --dump-config），其余原样交给 profile 内 app 插件。
- **无 .prettierrc.json**（oxlint + editorconfig）；root 包是 private，分发形态 = 约 150 个公开 npm 包 + dsh CLI。

### lucky 现状（feat/dsh-integration 分支）

已做完：P1.1（dsh 日志 = 对话 SSOT）、P1.2（dsh fs seam）、compaction 桥、twin 状态镜像、migrate-sessions CLI、dsh KV、read 模型、approval/ask 路由（`src/dsh/interaction.ts`）、12 个 `plugins/lucky-*` 插件 + `lucky-bundle` 补丁层。
仍未做（计划主体）：lucky QueryEngine 是默认 loop 且用自有注册表（tools 只做只读投影）；session.json/checkpoints.db 遗留双写；CLI 各子命令直连 lucky 服务；cron/task/memory/knowledge/skill/mcp 均为桥接而非 dsh 所有权；live2d 前端 19.3k 行全局 CSS。

### 本次会话已完成的修复（host 重构）

- `src/dsh/host.ts` 弃用自研 lucky profile 层，改为官方 `runProfile({profile:'web', patchFiles:[lucky-bundle 补丁], args:['--port','0']})`；lucky rows 以官方 `--patch` overlay 挂载；`healProfilesModuleFallback` 补 lucky 闭包。
- 已删除磁盘上的 `~/.dsh/profiles/lucky`；`lucky plugin` 默认 profile 改 `web`。
- 补齐 6 个缺失直依赖（schemastery / dsh-credentials / dsh-user-questions / dsh-user-approval / dsh-session-persistence / dsh-session-query）；`plugins/lucky-brand/index.js` 补官方空 apply 节点入口。
- **boot 冒烟验证进行中**（subagent 处理 pnpm 混合 layout 残留断链）。

## 二、关键现实修正（需求与 dsh 实况的偏差）

| # | 需求表述 | dsh 实况 | 计划处理 |
|---|---------|---------|---------|
| R1 | 内联 dsh Agents 窗口 | dsh web UI 经 iframe 已 100% 复用（`agents-shell.tsx`），上游同步 = 升 npm 依赖 | **保持 iframe 方案**，不重写。Agent 1 只做品牌验证 + 死代码清理 |
| R2 | "三种权限模式可被替换" | presets 配置表（sandbox × approval），非固定三模式 | lucky 权限插件 = 向 presets 表注入 preset + 跟随 loop 绑定（决策 D5） |
| R3 | Filesystem 与 dsh 完全相同 | dsh 无 file-history | seam 对齐（已完成）+ file-history 降级为 lucky 工具插件（决策 D1） |
| R4 | Cron/Task 插件与 dsh 一致 | dsh schedule = 会话内提醒 | lucky croner 改为 dsh schedule 的提供者（决策 D2） |
| R5 | Deep diving 由 lucky-loop 输出 | 前端按 turn status 派生 | lucky-loop 产出同构 turn/step 事件即可，无需专门输出 |
| R6 | Gateway 可视化页 | dsh gateway = Typert RPC | 页面数据来自 lucky gateway 插件（`~/.lucky/gateway.json`），样式 dsh token |
| R7 | 每个 MCP 连接独立 `plugin-mcp-*` | dsh 侧 = mcp-client + tool-mcp 插件 | lucky MCP 池迁到 `ctx.mcp` seam；per-server 以 dsh 插件注册（决策 D3） |
| R8 | 每个 Skill 独立 `plugin-skill-*` | dsh 侧 = dsh-skill + dsh-skill-filesystem | skills hub 迁到 `ctx.skills`；per-skill 注册 |
| R9 | CLI 完全一致 | dsh CLI = 3 个模式 + 内层参数 | `lucky` 复用 dsh 命令模块；lucky 自有子命令保留为 lucky 扩展（决策 D4） |

## 三、决策点（已确认 ✅）

- **D1 Filesystem 去留** → **彻底移除**：file-history/快照/回滚全删，Filesystem 与 dsh 完全一致。A4 删除 `src/services/filesystem/`、`~/.lucky/file-history`、rewind/diff 相关路由。
- **D2 Session 遗留数据** → **全量迁移后直接移除**（不冻结）：migrate-sessions 迁移后删除 `~/.lucky/sessions/*`，dsh jsonl 为唯一存储。
- **D3 MCP/Skill 粒度**：per-server / per-skill 独立包（按需求原文），动态注册为后备。
- **D4 CLI 边界** → **全部插件化**：`lucky` 只做 dsh 命令头（web/plugin/dump-config + 内层参数）；serve/task/skill/cron/mcp/persona/config 等全部转为 dsh app 插件（经 dsh-cmdline 提供参数）。
- **D5 Loop 形态** → **B：重写为 dsh 扩展层**：抛弃 QueryEngine，lucky-loop 实现为 dsh AgentLoop 上的扩展层（waterfall 钩子 + 会话事件），删除 `src/agents/` LangChain 管线、checkpoint/usage 私有存储。
- **D6 Cron/Task**：lucky croner 作为 `ctx.schedule` 的外部唤醒提供者。默认执行。

## 四、分阶段计划（25 Agent 映射）

### Phase 0 — 地基（本会话内完成）

| 步骤 | 内容 | 状态 |
|------|------|------|
| 0.1 | host.ts 官方 web-profile boot | ✅ 已完成 |
| 0.2 | 依赖补齐 + boot 冒烟通过 | 🔄 subagent 执行中 |
| 0.3 | D1–D5 决策确认 | ⏳ 待协调者 |
| 0.4 | 建立功能对照清单（需求 22.9） | Phase 1 并行 |

### Phase 1 — 平行铺开（可同时启动：A1/A2/A3/A4/A5/A6/A7/A8/A9/A10/A11/A13/A17/A21/A24）

| Agent | 任务（按实况收窄后） | 关键文件 |
|-------|---------------------|---------|
| **A1** 内联 Agents 窗口 | iframe 方案保持；验证 npm 升级即同步；品牌 = `plugins/lucky-brand`（sidebar.brand 槽位，已完成）；删除 `renderer/ui/trajectory/` 死代码 | `agents-shell.tsx`、`src/main/agents-dsh.ts` |
| **A2** loop 插件化（D5=B） | lucky-loop 重写为 dsh AgentLoop 扩展层（waterfall 钩子 + 同构 turn/step 事件）；删除 QueryEngine/LangChain/checkpoint/usage 私有存储；visual 切换 + 权限跟随 | `src/dsh/loop.ts`、`src/agents/`（删） |
| **A3** Session 对齐（D2） | 遗留 session.json/checkpoints.db 全量迁 dsh jsonl 后**直接删除** `~/.lucky/sessions/*`；侧边栏 cwd 分组、标题、模型绑定（EpochHeader）走 dsh 读模型 | `src/dsh/read.ts`、`src/services/session/`（删） |
| **A4** Filesystem 对齐（D1） | `ctx.fs` 唯一写路径（P1.2 已就位）；**彻底删除** file-history/快照/rewind/diff 及对应路由 | `src/dsh/fs.ts`、`src/services/filesystem/`（删） |
| **A5** 权限/memory/effort/知识库/cron/task/gateway 插件化 | 桥接插件转为所有权插件（存储+逻辑在 dsh 侧）；权限 presets 注入；gateway 插件提供可视化数据 | `plugins/lucky-permissions`、`plugins/lucky-scheduler` 等 |
| **A6** Tools 插件化 | 14 个工具逐个 `@lucky/dsh-tool-*`（对齐 dsh tool 插件形态）；QueryEngine 只读 ctx.tools | `plugins/lucky-tools/`、`src/agents/core/tool-registry.ts` |
| **A7** MCP 插件化 | 按 D3；MCP 池迁 `ctx.mcp` seam；token 目录迁移 | `plugins/lucky-mcp/`、`src/services/mcp/` |
| **A8** Skill 插件化 | skills hub 迁 `ctx.skills`（对齐 dsh-skill-filesystem 模式） | `plugins/lucky-skill/`、`src/services/skills/` |
| **A9** Providers | cc-switch 4+2 表单已齐（`provider-add-modal.tsx`）；补 dsh 默认值（contextWindow 1M / maxTokens 256k）；默认 deepseek-official 与 dsh 同 route；`ctx.llm.registerConfigurableProviders` | `plugins/lucky-llm/`、`src/services/providers/` |
| **A10** CLI 兼容（D4=B） | `lucky` = dsh 命令头（args/plugin/dump-config，plugin.ts 已通）；serve/task/skill/cron/mcp/persona/config 全部转为 dsh app 插件，删除 `src/cli/commands/` 自有实现 | `src/cli/`（删）、`plugins/` |
| **A11** Slash commands | `ctx.commands` 共用注册表；lucky 自有命令（compact 等）注册为 ctx.commands 插件；QueryEngine 解析走同表 | `src/dsh/compaction.ts`、`plugins/` |
| **A13** 控制台重构 | 11 个 panel 全局 CSS → CSS Modules；侧边栏悬浮 icon（dsh sidebar）；Loop 切换下拉 + 权限选择下拉；providers 页审核 | `renderer/ui/settings/`、`style-console*.css` |
| **A17** 样式体系 | token 层已完成；清理自定义 CSS，组件级 CSS Modules | `renderer/dsh-theme.css`、`components/primitives/` |
| **A21** 插件安装兼容 | ✅ 已完成（plugin.ts 转发 dsh runPlugin，默认 web） | — |
| **A24** 架构清理 | ESLint/Prettier 两仓已存在；CI 检查、死代码（trajectory、重复 components）、注释规范 | — |

### Phase 2 — 依赖链（前置完成即启动）

| Agent | 任务 | 前置 |
|-------|------|------|
| **A12** 审批/ask 后端插件 | 默认 OS 弹窗（ask/approval 窗口已存在）+ 配置切换 dsh 内联卡片；路由已按发起方归属 | A1 |
| **A14** Gateway 可视化页 | 控制台新增页面，dsh token，数据来自 A5 gateway 插件 | A5 |
| **A15** 统一窗口样式 | 四类窗口（控制台/agents/ask/approval）复用 dsh 窗口样式；ask/approval 标题栏仅关闭按钮 | A1、A12、A13、A14 |
| **A16** ACP 验证 | dsh-subagent-acp 行已在 bundle；逐项验证 13 节清单（上下文重载/删除/timer/思考时长） | A1 |
| **A20** 窗口同步 | pet→agents 经 dsh 会话事件同步；`send_message` 定向显示；审批归属防重复 | A1、A12 |

### Phase 3 — 验证与优化

| Agent | 任务 | 前置 |
|-------|------|------|
| **A22** dsh 前端零改动验证 | loop 切换前后截图对比：输入框上下文图标、Deep diving、消息渲染、审批/ask、会话管理、slash 交互 | A1、A2 |
| **A23** 互通能力验证 | loop/session/filesystem/slash/provider 双向矩阵；权限切换；功能 1:1 对照清单逐项打勾 | A2–A11 |
| **A18** 后端性能 | P95<100ms；首字节<200ms；50 并发会话；SQLite<20ms | A2–A9 |
| **A19** 前端性能 + 语音 | 60fps；热键<100ms；`app.tsx` DOM 监听改 main globalShortcut 评估；动画 dsh token | 前端主体 |

### Phase 4 — 收尾

| Agent | 任务 |
|-------|------|
| **A25** 集成走查验收 | 需求 20 节 24 项逐项验收 + 22 节交付物清单归档 |

## 五、验收对照（需求 20 节 → 落点）

1. Agents 100% 一致 + 上游同步 → A1（iframe + npm 升级）
2. dsh 前端零改动 → A22 截图对比报告
3. lucky-loop 输出格式一致 → A2 + A23
4. Session 完全一致 → A3 + A23
5. Filesystem 完全一致 → A4（D1 后）
6. 权限插件化 → A5 + A23
7. Tools/MCP/Skill 独立插件 → A6/A7/A8
8. Providers（4+2、默认值、deepseek 默认）→ A9
9. CLI 兼容 → A10
10. Slash 互通 → A11 + A23
11. 审批/ask 默认弹窗 + 内联切换 → A12
12. 控制台重构 + 悬浮 icon → A13
13. Gateway 页面 → A14
14. Loop 可视化切换 + 1:1 对等 → A2/A13 + A23
15. `lucky plugin` 兼容 → A21 ✅
16. 窗口样式统一 → A15
17. 样式体系无 Tailwind/自定义 → A17
18. ACP 四项验证 → A16
19. 性能 + 语音热键 → A18/A19
20. 窗口同步 → A20
21–23. 架构/注释/风格配置 → A24
24. 构建无警告 → A25

## 六、风险表

| 风险 | 等级 | 缓解 |
|------|------|------|
| 大规模删除（QueryEngine/file-history/session 遗留/CLI 子命令）中途回退 | 高 | 每个删除域单独 MR；删前对照清单全绿；git 历史可回滚；migrate-sessions 幂等 |
| 遗留 session 数据迁移丢数据 | 高 | migrate-sessions 幂等 + 迁移前快照 + 回滚预案（D2） |
| pnpm 混合 layout 复发（hoisted/isolated 冲突） | 中 | 0.2 修复后写入 CLAUDE.md 注意事项；CI 加 boot 冒烟 |
| dsh 0.1.x 无兼容承诺，升级破坏 | 中 | 锁 0.1.1-rc.2；升级走 A1 同步流程 + A22 回归 |
| 前端 CSS Modules 转换回归（19.3k 行） | 中 | 逐 panel 转换，每次截图对比；保留 token 层不动 |
| 默认 deepseek provider 被覆盖 | 低 | A9 验收含开箱对比；config 迁移不写 providers |
| 两窗口审批/ask 重复弹出 | 中 | A20 以会话来源标识路由（interaction.ts 已单向） |

## 七、执行约定

- 每 Agent 开工前读 dsh 对应模块源码 + `docs/development.md` / `docs/architecture.md` / `docs/web-styling.md` / `AGENTS.md`。
- 完成后交 MR + 自测报告 + 验收对照表；协调者审查后合并。
- 共用文件（`src/dsh/*`、`plugins/lucky-bundle/cordis.patch.yml`、`renderer/style-console*.css`）变更需在 MR 描述中标明，避免 A1–A13 并行冲突。
- 干活委托 subagent 执行，主会话只做协调与验收。
