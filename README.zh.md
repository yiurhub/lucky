# Lucky

[English](README.md) | 中文

本地运行的 AI agent，窗口是一个 Live2D 角色。

应用本体是 `apps/web` —— 宠物窗口、设置控制台、ask/approval 弹窗，一次 vite 构建覆盖 `packages/client/*` —— 而 `apps/desktop` 是它外面的 Electron 外壳：自己没有 UI、不开端口，只做 OS 层那一半，并把构建产物交给自己的窗口。二者都通过 HTTP 与 `apps/cli`（包名 `lucky`，dsh `apps/cli` 的形状）通信，后者是启动器与本机后端，持有 agent、工具目录、模型 provider、知识库、记忆笔记、技能、TTS 与消息网关。Lucky 是**provider 层**：客户端只说一套方法调用 RPC（`POST /api/<namespace>/<method>`，dsh 的 Typert wire 信封）以及剩余的静态/媒体/webhook/health 路由与 `/ws` WebSocket，每个处理器都委派给 `@lucky/agent-contract` 服务或 lucky 自己的包。agent 运行时是 `deepseek-harness`（`dsh`）—— 该契约背后的默认实现；Lucky 是 dsh 的扩展，不是另一套 agent 框架：它只在 dsh 自己的 seam 上追加支持插件，不持有 loop、不持有模型调用路径、不提供 OpenAPI REST API，也没有自己的 profile 层。

## 环境要求

- Windows 优先：后端多处以此为假设（控制台代码页、模型解压用的 Git Bash、CRLF 安全的编辑）
- Node `^24.22.3 || >=26.13.1`
- pnpm

## 插件开发文档

插件开发指南在设置窗口的 **插件开发** 页（插件上方）原生渲染。内容源是 `docs/` 下的 markdown 与 `docs/site.json`；`pnpm build:docs` 把它打成 web 应用的静态 manifest，与应用同源提供，不启动独立文档服务。

## 快速开始

```bash
pnpm install
pnpm dev     # 后端 :14521 + Live2D 客户端
```

首次运行会生成完整的 `~/.lucky/config.json` 与默认 persona。此时还没有配置模型 —— 在设置控制台里（或按会话）选择 provider 与模型。

## 目录结构

```
apps/cli/       CLI + 后端：启动器入口（src/bin.ts → lib/bin.js）及其 tsconfig（包名 "lucky"）
apps/web/       web 应用（包名 "@lucky/web"），由后端提供
apps/desktop/   web 应用外面的 Live2D Electron 外壳（包名 "lucky-live2d"）
packages/       每一项能力，按 dsh 的形状组织为 packages/<domain>/<name>
                （agent core session settings permissions memory persona skill mcp
                  providers tts stt gateway usage live2d registry util boot api client dsh）
plugins/        lucky-* dsh 插件包（@lucky/*），由 scripts/build-plugins.mjs 构建
scripts/        build-plugins.mjs
```

任何东西都不跨树按路径引用 —— 没有父级相对 `../../` 导入：包按名字经 `exports` 映射（含子路径）导入，两棵树共用的契约放在包里，而不是放在指向另一棵树源码的别名里。

## 命令

```bash
pnpm dev             # 后端 + 桌面端（并发）
pnpm serve           # 仅后端
pnpm web             # web head：构建 apps/web，在 127.0.0.1:5173 提供应用与其 API，并打开浏览器
pnpm desktop         # 先完整构建各 lib 与 apps/web，再在运行外壳的同时监听两者
pnpm typecheck       # 静态门禁之一
pnpm lint            # 之二（根目录单一 .oxlintrc.json）
pnpm check           # typecheck + lint + 版本检查
pnpm check:versions  # 发布清单版本 + 默认 dsh agent 版本同步检查
pnpm release:lucky <major|minor|patch|x.y.z>  # 统一提升 lucky 版本（根、packages、apps、plugins；--dry-run 只预览）
pnpm release:dsh-agent <x.y.z>                # 更新默认 dsh agent 版本行及其所有镜像 pin（--dry-run 只预览）
pnpm release:verify  # 版本基线 + 默认 dsh agent 同步 + 发布顺序
pnpm build           # CLI 构建（tsc + tsdown → apps/cli/lib）+ 插件 lib + web dist + 桌面端外壳
pnpm build:plugins   # 仅插件与共享包的 lib
pnpm package:desktop:win:x64   # 构建 + stage 运行时目录 + Windows 安装包
pnpm test                      # vitest run（packages/*/*/tests、plugins/*/tests、apps/*/tests、scripts/**/*.spec.ts）
```

`pnpm release:lucky` 沿用 dsh 的发布族设计（`scripts/release/`）：根 `package.json`、`packages/*/*/package.json`、`apps/*/package.json`、`plugins/*/package.json` 共享同一个版本，以 `lucky-v<version>` 标签发布。lucky 的默认 dsh agent 版本只在 `pnpm-workspace.yaml` 的 `catalog:` 中以 `@deepseek-ai/dsh` 声明一次；所有 `@deepseek-ai/dsh*` catalog 项、清单里的字面 pin 与插件的 dsh peer pin 都必须与之相等，`pnpm check:versions` 与 `pnpm release:verify` 都会强制校验。`pnpm release:dsh-agent <x.y.z>` 会把该行连同所有镜像 pin 一起更新并刷新 `pnpm-lock.yaml`（需要访问 registry）；两条 bump 命令都会提交改动并打印打标签/发布步骤。

运行中的开发会话按 dsh 的方式自更新。`vite build --watch` 重写后端所提供的那份文档，后端的 stat 轮询随之宣告重建，于是每个窗口都重载到新 bundle。dsh 自己的 `hmr` 行 —— 由 bundle 补丁指向 `plugins/` 与 `packages/` —— 在监听构建重写出插件 lib 后，把它们重新载入运行中的 host，因此那里的改动无需重启即可生效。后端**进程**本身的代码两者都不是：改动 `apps/cli` 或 `packages/api` 仍需重启。

## `lucky` 命令

`lucky` 同时充当 `dsh` 命令头：`lucky serve` 运行后端，`lucky web` 运行同一个后端并挂载 web 应用，`lucky desktop` 运行工作区的 Electron 开发启动器，其它任何调用（`plugin`、`--profile`、`--patch`、`--dump-config`）都会在应用 Lucky 的组合补丁的前提下启动底层 dsh profile。那份补丁（`plugins/lucky-bundle/cordis.patch.yml`）就是 Lucky 的 dsh 界面地图 —— 工具聚合、权限、persona、知识、记忆、技能、MCP、网关与会话导航桥。

## 配置

Lucky 自己的用户可见状态在 `~/.lucky/`：`config.json` 管模型、provider、TTS 与会话的 persona 绑定；`permissions.json` 管审批规则；此外还有知识库、记忆笔记、技能与 agents。外部 MCP server 与 dsh 的 provider/会话状态位于 `$DSH_HOME` 下的 dsh profile 与存储域。

## 文档

- `CLAUDE.md` —— 工作契约：monorepo 布局、dsh 优先法则、约定、磁盘布局。
- 每个包的源码旁都有一对 README（`README.md` + `README.zh.md`），描述其对外界面、实现地图、限制与开发笔记。
- dsh 树（`deepseek-harness`）是实现标准 —— 其中 `docs/development.md`、`docs/architecture.md` 与 `AGENTS.md` 是动手前的必读。
- 客户端接口面是 provider 层的方法 RPC（`POST /api/<namespace>/<method>`；命名空间与方法声明在 `@lucky/agent-contract/remote.js`）。没有 OpenAPI 文档。
