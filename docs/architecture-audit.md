# A24 架构清理审计报告（Phase 1 · 只审计不修改）

> 快照日期：2026-09-05（并行 agent 正在改动两仓；live2d 侧 A1 已删除 trajectory，A4/A5 后端删除域进行中）
> 范围：`lucky`（后端，feat/dsh-integration）与 `lucky-live2d`（前端）两仓。
> 依据：`docs/requirements.md` §16（代码风格）/ §18（架构清理）；本报告只输出审计，删除/修复留给 Phase 4（A25 集成走查前集中整理）。

---

## 1. ESLint / Prettier 配置审计（对照需求 §16）

### 1.1 已达标项

- 两仓根目录均存在 `.prettierrc.json` 与 `.eslintrc.js`，均已纳入版本控制（§16.1 前半达标）。
- 两仓 `.prettierrc.json` 内容完全一致，13 项取值与 §16.2 清单**逐项完全一致**（printWidth 120 / tabWidth 2 / useTabs false / semi true / singleQuote true / quoteProps as-needed / jsxSingleQuote false / trailingComma es5 / bracketSpacing true / bracketSameLine false / arrowParens always / endOfLine lf / embeddedLanguageFormatting auto）。
- `.prettierignore` 两仓均覆盖 node_modules、构建产物、lockfile；backend 另含 `plugins/*/lib`（§16.2 末尾忽略清单达标）。
- backend 已挂：`eslint:recommended`(js) + `@typescript-eslint/recommended` + `prettier` + `import-x/recommended` + `promise` + `sonarjs` + `eslint-comments`（§16.3 后端/公共集齐）。
- 注释规则 backend：`spaced-comment` + `comments/require-description`（§16.3 达标，全仓只 1 处 eslint-disable 且有说明）。
- 两仓均有 lint / lint:fix / format / format:check 脚本；live2d 另有 `check`（lint + format:check）。

### 1.2 缺口与差异（按严重度排序）

| # | 缺口 | 位置 | 证据 / 影响 |
|---|------|------|-------------|
| G1 | **backend `npm run lint` 直接崩溃，不可用** | lucky `.eslintrc.js` settings 段 | `EslintPluginImportResolveError: node with invalid interface loaded as resolver`，崩于 `src/services/bootstrap/cache.ts:4`（规则 `import-x/namespace`）。原因：settings 写的是 `import/resolver`（eslint-import-resolver-typescript 的 key），而 `eslint-plugin-import-x` 读取 `import-x/resolver` 命名空间——resolver 未被识别为合法 legacy resolver。修复：改 key 为 `'import-x/resolver'`，或直接删 settings 让 `importX.flatConfigs.recommended` 走默认 ESM resolver |
| G2 | **无 CI**：两仓均无 `.github/`（无 workflow 调 lint/format/typecheck） | 两仓根 | §16.1「通过 CI 强制检查」、§16.5「CI 强制检查」未达标。验收项 23 的「检查通过」目前无强制载体 |
| G3 | **无 husky / lint-staged** | 两仓 | §16.3「推荐 lint-staged + husky」未做；§16.5「提交前运行 check」无钩子保障（可接受人工，需在 Phase 4 决策：加 or 明确不做） |
| G4 | **backend 无 `check` 脚本**（live2d 有） | lucky package.json scripts | §16.3 要求 lint/format/check 三脚本。加一行 `"check": "npm run lint && npm run format:check && npm run typecheck"` |
| G5 | **live2d lint/format 只覆盖 `renderer/`**，electron 主进程 `src/`（main/preload/shared）完全不在 lint/format 范围内 | live2d package.json | `lint: "eslint … renderer"`、`format: "prettier \"renderer/**/*.{ts,tsx}\""`。main 进程 455 行 `index.ts` 等无任何静态检查。§16.1「前端项目根目录」应为全仓 |
| G6 | **live2d 缺公共规则集**：无 `import-x`、`promise`、`sonarjs`、`@eslint-community/eslint-comments`（backend 全有） | live2d `.eslintrc.js` | §16.3 公共 `plugin:import/recommended`、`plugin:promise/recommended`、`plugin:sonarjs/recommended` 及 `comments/require-description` 在 live2d 缺席。后果见 §3：11 处裸 `eslint-disable` 无说明逃逸 |
| G7 | **`css-modules/no-unused-class` 两仓均未启用**（§16.3 样式规则）；「禁用 Tailwind」无规则 | 两仓 `.eslintrc.js` | 当前两仓确实零 Tailwind（无违规存量），但 A17 前端 CSS Modules 化后无 unused-class 检查。建议 A17 落地时补 `eslint-plugin-css-modules` |
| G8 | **`.eslintrc.js` 实为 flat config**（`export default` + `import.meta.dirname`），文件名不合 ESLint v9 自动发现约定 | 两仓 | v9 自动发现只认 `eslint.config.*`；当前靠 scripts 里显式 `--config .eslintrc.js` 兜底，**编辑器/IDE 集成无法自动加载该配置**（WebStorm/VS Code 不会 lint）。建议改名 `eslint.config.mjs` 并删掉 scripts 里的 `--config` 参数。live2d 该文件还带尾部悬空逗号 `},);`（66-69 行区域），改名时一并修 |
| G9 | **lint 输出不 gate**：backend 把 sonarjs 全部降 warn，live2d 343 个 warn——两仓 lint 脚本均无 `--max-warnings 0` | 两仓 package.json | §16.3「代码质量规则」实际以 warn 存在，`npm run lint` 恒 exit 0，无法在 CI 拦截增量违规。sonarjs 降 warn 符合 §16.4「旧代码限时消除」过渡策略，但需一个数量上限（如 `--max-warnings 500` 并随清理下调）才有收敛压力 |
| G10 | vue 系规则 N/A（§16.3 模板为通用清单） | — | 两仓为 React/纯 TS，`vue-eslint-parser`/`vue3-recommended` 不适用，不算缺口；报告留档以免验收误判 |

### 1.3 现状量化（2026-09-05 快照）

- backend：`npm run lint` **崩溃不可用**（G1）；`format:check` **265 文件**不合 prettier（含全部 `plugins/*/src/index.ts` 等；近期插件化提交未过 format）。
- live2d：`npm run lint` 通过但 378 problems = **35 error + 343 warning**；`format:check` **201 文件**不合。
  - error 分布：`no-unused-vars` 29、`curly` 3、`react/no-danger` 1、`no-empty-object-type` 1、`no-useless-escape` 1。
  - warn 大头：`naming-convention` 215（见 §5）、`react-refresh/only-export-components` 49、`exhaustive-deps` 37、`no-console` 21、`no-explicit-any` 20。
- 即：§16 交付态（验收项 23）目前两仓**均不通过**，且差距主要在「从未整体跑过一次 format」的存量，而非规则冲突。

---

## 2. 目录结构与重复代码审计

### 2.1 lucky-live2d：9 组「legacy re-export shim」双目录（核心结构债）

迁移中途状态：组件本体已搬去新目录，旧路径留 2 行 `export * from` shim，约 **40+ 调用点仍走旧路径**。Phase 4 动作为：统一 `@renderer/*` 导入指向 canonical 路径 → 删除整个 shim 目录/文件 → 收紧 tsconfig paths（可选）。

| shim（旧路径） | canonical（新路径） | 仍走 shim 的调用点数 | 备注 |
|---|---|---|---|
| `ui/components/*`（11 组件 + form-modal/） | `components/*` | ~40（含 settings 全家、app.tsx、chat/input.tsx、pages/window/*） | canonical 文件自身也在 import shim（`components/action-panel.tsx:4` → `ui/components/icon`），迁移只做了一半 |
| `ui/generative-ui/**`（含 components/ 4 卡） | `chat/generative-ui/**` | main.tsx（其余经 ui 层间接） | 两棵完整 generative-ui 树，diff 仅 1 行差异（shim vs 本体），gu.css 只在 shim 侧 |
| `ui/primitives/index.ts` | `components/primitives/`（24 文件） | 10 | shim 单文件全量转发 |
| `ui/window/*`（4 文件） | `pages/window/*` | 6 | 例外：`ui/window/agents-shell.tsx`（A1 资产）在 ui 侧、pages 侧无对应——目录归属需在 A1 完成后收口 |
| `ui/flyout/flyout.tsx` | `pages/flyout/flyout.tsx` | 1 | |
| `ui/hooks/use-save-action.ts` | `hooks/use-save-action.ts` | 2 | |
| `ui/animations/index.ts` | `utils/animations/` | 4 | |
| `core/event-bus.ts` | `runtime/event-bus.ts` | 3 | 方向与其余相反（core 是 shim、runtime 是本体） |
| `core/event-handlers.ts` | `runtime/event-handlers.ts` | 2 | 同上 |

连带结构观察：

- `ui/` 目录现为「shim 壳」：48 个 shim 文件 + 唯一真身 `ui/settings/`（A13 重构对象）+ `ui/{diff,markdown,theme}.ts` 少量独有。A13/A15 之后 `ui/` 应只留 settings。
- `renderer/pages/` 与 `renderer/ui/`、`renderer/chat/` 与 `renderer/ui/` 的边界语义混乱（chat 是「live2d 气泡会话」子系统却被 generative-ui 从 ui 侧 shim）；`renderer/chat/` vs `renderer/components/` vs `renderer/core/` vs `renderer/runtime/` 四个顶层域无目录说明文档，归属靠 shim 头注释里的 "Moved to" 才可读。
- `ui/settings/{tasks,tools,tts,sessions}/` 下各有独立 `shared.ts`（4 个同名文件，跨 feature 语义不同的"共享"名）。
- 深层级：`ui/settings/general/` 5 面板 + `ui/settings/` 平铺 15 面板双轨并存（general-panel.tsx vs general/*.tsx），A13 重构范围。

### 2.2 lucky-live2d：双份重型第三方库（打包体积债）

| 域 | 并存 | 实测引用 |
|---|---|---|
| 代码编辑器 | `monaco-editor` + `@monaco-editor/react`（**0 引用**） vs `@uiw/react-codemirror`（2 引用）+ codemirror 系（3 引用） | monaco 全家可删，codemirror 保留 |
| 图表 | `echarts` + `echarts-for-react`（6 引用） vs `recharts`（6 引用） | 两套都在用（echarts: 窗口 diff/usage；recharts: 会话统计）——不是重复而是缺收敛决策；体积敏感时二选一 |
| Markdown/代码高亮 | `markdown-it`（4）+ `react-syntax-highlighter`（1）+ `highlight.js`（3） | 至少 markdown-it 与 react-syntax-highlighter 栈有重叠，待 A13/控制台重构收敛 |
| 全局 CSS | 18,293 行 `*.css`（无 CSS Modules 者占绝大多数） | A13/A17 已领走，本报告不展开 |

### 2.3 lucky 后端：目录重复（多数随 A2–A10 计划删除自消解，此处列交叉点防漏）

- **压缩（compact）实现 4 份并存**：`src/agents/coordinator/compact.ts`（277 行）、`src/agents/graph/compact.ts`（658）、`src/agents/query/compact.ts`（309）、`src/agents/core/compact-ptl.ts`（70）——同一「上下文压缩」概念在 agent 层四个目录各自实现，加上新桥 `src/dsh/compaction.ts`（234）。全部属 A2（src/agents 删除域）与既有 compaction 桥，A2 验收时应确认只留 dsh 侧一份。
- **文件快照/回滚双体系**：`src/services/filesystem/message-history.ts`（CC fileHistory，461 行）+ `src/services/checkpoints/checkpoint-manager.ts`（Hermes 式 shadow-git 全树快照，941 行）——两个独立系统做「agent 改文件前的备份」同一件事，且都写 `~/.lucky/` 下不同目录。A4（D1 删 file-history）与 A5 域交叉，需确认 checkpoint-manager 的删除归 A4 还是 A5，避免双删/漏删。
- **checkpoint 读路径三处**：`src/agents/checkpoint/`（8 文件）+ `src/services/session/messages.ts:53/79`（直接 SQL 读 checkpoints.db）+ 路由层——A2/A3 删除域。
- `src/agents/core/registry.ts`（agent 注册表）、`src/agents/core/tool-registry.ts`（langchain 工具）、`src/services/registries.ts`（skills/MCP 安装源）——**名字像重复、实则三个不同职责**，不列入重复；仅提示命名易混淆，A2 后剩两个时建议改名区分。
- `plugins/lucky-*`（12 个）与 `src/services/*` 的桥接/所有权双写是 D 系列决策的执行态（A5/A6 域），非本报告新增发现。

### 2.4 结论

前端真正的存量重复是 **shim 双目录体系（9 组 + 40+ 悬空调用点）与重型库并存**；后端结构性重复绝大多数落在 A2–A10 已计划删除域内，无需额外 Phase 4 动作，只需在 A2/A4 验收清单中补 2.3 的两个交叉点。

---

## 3. 注释规范审计

### 3.1 总体结论（好消息）

- 两仓**垃圾/废话注释存量极低**：全仓扫描 `// this is / just / simply / basically / note that` 叙事式注释 **0 命中**；TODO/FIXME/HACK 合计每仓 0–1 处；无 `ts-ignore`/`ts-nocheck`；无 `// =====` 装饰横幅（backend 2 处、live2d 0）。
- backend 的 `spaced-comment` + `require-description` 生效明显，新写代码（`src/dsh/*`）注释质量高：抽查 `read.ts`/`events.ts`/`fs.ts`/`loop.ts` **所有导出函数均有 JSDoc**。
- 原因可溯：backend `.eslintrc.js:53-55` 的注释规则是真 error；§18.5 的规范实际已内化为约定。

### 3.2 缺口与代表样例（不修）

| # | 问题 | 样例 | 建议 |
|---|------|------|------|
| C1 | **live2d 公共 API 普遍无 JSDoc**（且无规则强制） | `renderer/chat/generative-ui/components/action-card.tsx` 等 4 卡组件、`ui/settings/*` 全部面板组件——函数式组件零文档 | G6 补 `eslint-comments` 后加 `require-description`；或对导出函数组件启用 `explicit-function-return-type`+doc 检查。需求 §18.5 要求公共 API 有 JSDoc，live2d 基本全缺 |
| C2 | **live2d 11 处裸 `eslint-disable` 无说明** | `renderer/components/toast.tsx:62`（`// eslint-disable-next-line react-hooks/exhaustive-deps` 无理由）、`persona-create-modal.tsx:754/1101` ×2、`mcp-add.tsx:172`、`bubble-overlay.tsx:262`（有理由，达标）等 | 装 `@eslint-community/eslint-plugin-eslint-comments`，`require-description` error（backend 同款规则），11 处逐一补理由或删 |
| C3 | **backend 3 个公共入口无 JSDoc**（其余已达标） | `src/api/server.ts:25` `serve()`——整个 HTTP 服务入口无文档；`src/config/index.ts:49` `ensureLuckyDir()`、`:256` `getApiPort()` | 补 2–3 行机制说明（serve 的启动顺序/端口来源） |
| C4 | **迁移噪声注释**：9 组 shim 头 `// Legacy re-export shim. Moved to X.` 约 40+ 处 | `renderer/ui/components/*.tsx` 全量 | 随 §2.1 shim 删除消失，无需单独清理 |
| C5 | **backend console.log 132 处与 no-console 规则冲突**（规则 allow 仅 warn/error） | 分布集中在 `src/cli/commands/*`（约 12 文件）——CLI 子命令输出即产品功能，被 `no-console` warn 全部标黄 | 两条路选一：no-console 增加 `allow:['warn','error','log']`（CLI 场景下 log 合法），或按目录 scope（cli 关、其余开）。A10 后 CLI 面积变化，建议 A10 后定 |
| C6 | 规则漏网区域 | live2d electron `src/`（main/preload）无任何注释规则（G5） | 随 G5 覆盖 |

---

## 4. 死代码清单（A1–A21 清单之外的新增项）

| # | 位置 | 证据 | 处置 |
|---|------|------|------|
| D1 | **live2d 12 个零引用 dependencies**：`monaco-editor`、`@monaco-editor/react`、`mermaid`、`katex`、`react-markdown`、`react-collapsed`、`streamdown`、`swr`、`eventemitter3`、`@sentry/electron`、`@floating-ui/react`、`@dnd-kit/core|sortable|utilities` | 全仓（renderer+src，含 css/html 入口）grep 0 命中 | 从 `dependencies` 删除；`@tanstack/react-query`（2 引用）与 swr 二选一后删另一个。12 个包均为 **dependencies 非 devDependencies**——当前 electron 打包会全部带进产物 |
| D2 | **backend 零引用依赖 2 个**：`@langchain/langgraph`、`@agentclientprotocol/sdk` | src + plugins/*/src grep 0 命中（LangGraph 运行时已 purge、自研 ACP 已移除，包没跟着删） | 从 `dependencies` 删除（确认无动态 require：两包在 node_modules 下无其它引用方） |
| D3 | live2d `renderer/ui/window/agents-shell.tsx` 单飞（pages 侧无对应） | §2.1 表 | A1 收口时决定唯一归属，删除另一侧 iframe 壳（若 iframe 资产在 ui 侧则把 pages/window 收编） |
| D4 | live2d `renderer/core/` 内 2 个 shim（`event-bus.ts`/`event-handlers.ts`） | §2.1 表末两行 | 随 §2.1 处理 |
| D5 | backend `scripts/lucky.mjs`/`src/index.ts` 与 CLI 新头（A10 进行中）的旧入口 | A10 域 | 仅提示 A10 验收含「旧入口文件删除」，不重复列 |
| D6 | `renderer/icons/extracted/`（110 个原始 png/svg 素材） | 仅 `icon-picker.tsx`/`provider-icon.tsx` 引用 | 非死代码，但 110 个素材若 icon-picker 只枚举其中一部分则其余为死资源；建议 A13 providers 页审计时核对 picker 枚举与磁盘文件差集 |

明确**不属于**本清单（他 agent 已列，避免重复认领）：A1 `renderer/ui/trajectory/`（已删）；A2 `src/agents/` 全目录 + checkpoints/usage 私有存储；A3 `src/services/session/` 遗留 + checkpoints.db；A4 `src/services/filesystem/` + file-history；A10 `src/cli/commands/`；A13 11 panel 全局 CSS。

---

## 5. 变量/组件命名不统一清单

| # | 问题 | 证据 | 建议 |
|---|------|------|------|
| N1 | **命名规则与 React 组件冲突（live2d 215 条 warn 的根因）** | `.eslintrc.js` 只有 `variableLike: camelCase/UPPER_CASE`，无 function/React 组件 selector → 每个 `function App()`、`ActionCard`、`BubbleImpl` 全被 warn（`app.tsx:30`、`chat/bubble.tsx:97`、`generative-ui/index.tsx:20`） | 规则误配非代码错：加 `{ selector:'function', format:['PascalCase','camelCase'] }` 或 `{ selector:'variableLike', filter: { regex:'^[A-Z]' … } }`（React 组件大写变量）。修完 215 条 warn 应几乎清零——这是 lint 噪音最大来源，G9 的 max-warnings 门槛必须先解决它 |
| N2 | **组件文件名大小写混排（同目录并存）** | `renderer/components/`：`CompactionProgress.tsx`（Pascal）vs `action-panel.tsx`/`icon-picker.tsx`（kebab）vs `toast.tsx`/`icon.tsx`（小写单词）；`renderer/chat/` 同态 | 统一 kebab-case 文件名（live2d 主流）+ 或统一 Pascal 并加 `eslint-plugin-react-refresh` 之外的文件名规则（`unicorn/filename-case` 类）；至少让 eslint 对 PascalCase 函数组件停 warn 后，命名差异肉眼可见再逐目录收敛（Phase 4，纯机械迁移） |
| N3 | **组件函数名与文件名不对应** | kebab 文件 `action-panel.tsx` 导出 `ActionPanel`、`bubble.tsx` 导出 `ThinkRow`+`BubbleImpl`+`Bubble` 3 个组件同住一文件（`chat/bubble.tsx:97/193/355`）；`components/icon.tsx` 与 `ui/components/icon.tsx` 同名双导出（shim 期） | 大文件拆组件 + 文件名=主导出名（A13/重构期处理，勿单独做） |
| N4 | **`ui/` 与 `components/`、`chat/` 顶层语义重叠**导致同一组件可经 3 条路径导入 | `Icon` 同时可从 `components/icon`、`ui/components/icon`（shim）、可能的历史路径解析 | §2.1 收口后加 tsconfig `paths` 仅留 canonical，杜绝别名发散 |
| N5 | **voice 域变量命名撞全局** | `renderer/voice/pcm-worklet.ts:18` `AudioWorkletProcessor`（声明全局类名）warn | 属 N1 规则误配的典型：对 `declare global` 类需 `leadingUnderscore`/`format:['PascalCase']` 豁免（global 内引用） |
| N6 | **backend `sid`/`sessionId`/`threadId` 三词混用** | `src/dsh/read.ts:44` 等新代码参数用 `sid`；`src/services/session/messages.ts` 用 `threadId`（checkpoint 语境残留）；API 层 `sessionId` | A3 后只留 dsh 的 `sessionId` 语义，`sid` 若保留为局部缩写需全仓一致（当前新老混用） |
| N7 | **同名不同类型**：live2d 4 个 `shared.ts`（settings/tasks|tools|tts|sessions）、backend `compact.ts` ×4（§2.3） | 见上 | 目录内私有文件易混淆，改名如 `shared.ts` → `cron-shared.ts` 等或在文档标注 |

---

## 6. 汇总建议（Phase 4 执行顺序建议）

1. **P4-1（1 小时级）**：G1 修 resolver key → backend lint 复活；G4 补 backend `check`；两仓 scripts 去 `--config` 并改名 `eslint.config.mjs`（G8）。
2. **P4-2（半天级）**：N1 规则补 React 组件白名单 → live2d warn 从 343 直落 ~130；加 G6 插件（import/promise/sonarjs/comments）→ C2 11 处裸 disable 暴露。
3. **P4-3（机械迁移）**：两仓整体 `format:check` 归零（backend 265 + live2d 201 文件）；D1/D2 删 14 个零引用依赖；补 C3 三处 JSDoc。
4. **P4-4（收口）**：§2.1 的 9 组 shim 重指向 + 删除（live2d 单 MR）；§2.2 前端双重型库收敛决策。
5. **P4-5（基建）**：G2 CI workflow（lint + format:check + typecheck + boot 冒烟，可先任一仓 MVP）；G3 husky/lint-staged 或明确豁免；G9 `--max-warnings` 门槛随 N1 落地后启用。
6. A2/A4 验收清单补注：§2.3 两个交叉点（4 份 compact 只留 1；checkpoint-manager 与 file-history 双快照体系归属确认）。

依赖关系：P4-1/P4-2 无依赖可立即做；P4-4 需等 A13 对 settings 目录的重构稳定（避免同一批文件两次迁移）；P4-5 的 CI 需等后端 lint 修复后才有意义。
