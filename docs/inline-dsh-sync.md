# 内联 dsh 同步机制说明

Agents 窗口内联 deepseek-harness（下称 dsh）宿主的架构、升级路径与边界。上游源码只读参考仓：`~/WebstormProjects/deepseek-harness`。

## 架构（文字版）

```
┌─ lucky-live2d (Electron) ─────────────────────────────────────────────┐
│  agents 窗口 = renderer/ui/window/agents-shell.tsx                     │
│    ├─ Titlebar（Lucky 标准标题栏，title 固定 "Lucky Agents"）           │
│    └─ <iframe src="http://127.0.0.1:<dsh-port>">                       │
│         └─ dsh web 页（__DSH_BOOT__ 模块表 + cordis client 插件树）     │
│  src/main/agents-dsh.ts                                                │
│    ├─ 就绪轮询 GET <lucky-api>/api/v1/dsh/info → {ready, port}          │
│    └─ 主题 token 采样桥：每 2s 从 iframe 各 frame 采样                   │
│        --dsw-alias-* 计算值 → 变更才广播 dsh:theme-tokens 到全部窗口     │
│  主进程 pin：page-title-updated preventDefault + setTitle              │
└──────────────────────────────┬────────────────────────────────────────┘
                               │ HTTP
┌─ lucky 后端 (Node, :14521) ──▼────────────────────────────────────────┐
│  src/dsh/host.ts — startDshHost()（模块级缓存，幂等）                    │
│    1. healProfilesModuleFallback（扁平 symlink 闭包）                   │
│    2. initProfile + ensureProfileBundles（profile manifest 追加 bundle）│
│    3. loadProfile("lucky")                                             │
│    4. boot(): bundle patches → profile patch → $DSH_HOME patch         │
│       cmdline 注入 ["--port","0"] → OS 分配动态端口                     │
│  组成层（$DSH_HOME/profiles/lucky/package.json 的 bundles）             │
│    @deepseek-ai/dsh-base      （模型/工具/会话/沙箱/审批/设置）           │
│    @deepseek-ai/dsh-web-app   （浏览器 roster + HTTP/SSE 网关）          │
│    @lucky/dsh-bundle          （lucky 行覆盖 + lucky 插件插入）           │
│  /api/v1/dsh/info ← 同步状态 {ready, port, version}                     │
└────────────────────────────────────────────────────────────────────────┘
```

关键机制：

- **浏览器 roster**：dsh-web-app 的 `modules` 行是 dual-face 包——node 半扫 Loader 里带 `dsh.client` 声明的包，把每个 client bundle 编进 `window.__DSH_BOOT__` 模块表并挂 `/plugins/<id>/client.js`；browser 半按表加载。`@lucky/dsh-client-brand` 因 package.json 带 `dsh.client` 声明自动入表，无需手工登记。
- **品牌替换**：`plugins/lucky-brand` 占 `sidebar.brand.mark` / `sidebar.brand.name` / `conversation.hero.brand.mark` 三个 single slot（与上游 ui-brand-official 完全同集）。single slot 同 priority 二次注册会 throw（ui-slots SlotCore），靠注册顺序 shadowing 时低 priority 者胜——见「已知限制」。
- **AgentFactory 替换**：lucky-bundle 禁用 base 层 `agent-loop` 行，插入 `@lucky/dsh-loop` 作为默认 factory；web 新建 session 经 api-gateway → factory → lucky QueryEngine。
- **主题传播**：dsh 社区主题插件改的是 dsh 页面 body 上的 CSS 变量；采样桥把计算值搬到 Lucky 其余窗口的 body 上。仅桥 alias 层 token，不桥静态色板。

## 升级路径

1. 改 `package.json` 中 `@deepseek-ai/dsh*` 依赖版本（caret 线 `^0.1.1-rc.2` 内只需 `yarn/npm install` 刷新 lockfile）。
2. `npm install`（predev/postinstall 会重建 `plugins/*/lib` 与 `dist`）。
3. 重启 lucky 后端（或 Electron 全量重启）——host.ts 幂等启动新版本宿主。

禁止项（用户裁决）：**不用 git submodule，不 fork dsh 页面源码到本地**。上游更新一律走依赖 bump。

## 版本偏差处理规则

- 依赖声明用 caret 线（如 `^0.1.1-rc.2`），同 minor 内的 rc/patch 升级由 lockfile 决定；跨 minor 升级需显式 bump 并跑全量冒烟。
- `src/dsh/host.ts` 读 `@deepseek-ai/dsh-base/package.json` 的 version 字段暴露给 `/api/v1/dsh/info`——升级后先看这个值确认生效。
- rc 升级注意：dsh 处于 0.x rc 阶段，patch 行为可能变（尤其 web-app patch 的 agent-plane 禁用清单和 preset 语义）；升级后必须核对：
  - `/api/v1/dsh/info` ready；
  - 首页 HTML 含 `__DSH_BOOT__` 且 roster 含全部 ui-* 行；
  - `/plugins/@lucky/dsh-client-brand/client.js` 可拉取；
  - `session.create` 不报 preset 错误（见已知限制 #1）。

## 品牌替换边界

- **只动 icon + title 两处**：sidebar 品牌块（icon + "Lucky" 词标）与新会话 hero 的 brand mark。窗口标题由主进程 pin 为 "Lucky Agents"。
- 其余一切 dsh UI 面（布局、文案、图标、设置页、DeepSeek 相关字样）**一律不动**；不做 iframe 注入补丁 JS（token 采样桥除外）。
- 上游 brand 面 = ui-brand-official 占的同一组三个 slot，无遗漏；`DSH_CLIENT_TITLE` 是构建期变量不属于运行时 slot，由窗口 title pin 覆盖。

## 已知限制

1. **shipped agent presets 的 composeProfile 对齐（已修，2026-08-23）**：web-app patch 插入的 `agent-presets` 行默认 `default: standard` 且 `roots: []`；官方 CLI 启动器的 `composeProfile()` 会额外注入 `SHIPPED_PRESET_ROOT`（`@deepseek-ai/dsh/config/agent-presets/`，trust=system）。lucky 的 `host.ts` 现复刻同一 overlay（bab63ae 引入；初版 `../node_modules` 相对路径少一级、指向不存在的 `src/node_modules`，同日修正为 `../../node_modules`）。冒烟实测：roster 返回 standard/code/minimal/cordis 四个 system preset，`session.create` 成功并记录 `agentPreset: "standard"`。升级 dsh 后若该包内 preset 目录结构变化，需同步核对此路径。
2. **brand 双占竞争**：安装版 dist 把 ui-brand-official 的 `DSH_CLIENT_BUILD_PROFILE !== 'official'` 守卫编译期消掉了（bundler 内联 env），官方品牌插件在本部署无条件注册三个 slot，与 lucky-brand 在同 priority 竞争 single slot——后注册者 throw（其 slots.inject 失败被 queueMicrotask 抛出，页面不白屏但控制台报错，实际渲染取决于谁先到）。当前观察 Lucky 品牌可显示（lucky-brand 在 roster 尾部、immediately:true），但这是顺序巧合不是契约。稳妥做法：给 lucky-brand 的三个 register 显式 `priority: -1`（shadowing 语义：最低 priority 渲染），或接受上游未来恢复守卫后的自然失效。
3. **serve 进程偶发原生崩溃**：Node 断言 `RemoveEnvironmentCleanupHook (env) != nullptr`（sqlite/v8 析构序问题），LUCKY_BACKEND_READY 后数十秒可复现；与 dsh 无关，属 lucky 自身 sqlite 关停路径，待 A3/A9 排查。
4. **Team / Workflow 的 Web 面**：Agent Teams 是 experimental 私有包（`packages/experimental/agent-team`），无任何 bundle patch 挂载，README 明言 "No Web controls"——agents 窗口不会有 Team 页面，属上游缺失非 lucky 配置问题。Workflow 有完整链路（tool-workflow + ui-workflow-run），但工具行在 web 层被禁、由 standard preset 重新提供——preset 修复后此链路已通。
