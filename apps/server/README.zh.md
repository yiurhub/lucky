# Lucky Server

[English](README.md) | 中文

`apps/server` 是后端应用 —— 包名 `lucky`，除 `src/index.ts` 里的运行模式入口之外不含任何东西。它自身不持有逻辑：启动参数来自 `@lucky/boot-cli/args.js`，它启动的每个服务都通过 `@lucky/*` 包解析，入口只决定这个进程成为哪一种界面。这个包名的作用超出工作区：`appPackageJson()`（`@lucky/util-core/app-paths`）正是从进程入口向上 walk、按名字找到它，而这个路径就是 dsh profile 解析 lucky bundle 与插件所用的安装锚点 —— 名叫 `lucky` 的那一个包，在工作区里是 `apps/server/package.json`，在安装包里是被 stage 出来的 `node_modules/lucky/package.json`。

## 入口模式

`process.argv` 决定这两种界面中的哪一种。

| 调用 | 启动什么 |
|---|---|
| 无参数，或 `serve` | 先 `initCoreServices()`（`@lucky/bootstrap`），再 `serve()`（`@lucky/api-server`）—— `http://127.0.0.1:14521` 上的 provider 层 HTTP API（`POST /api/:namespace/:method` 方法 RPC 加剩余的静态/媒体/webhook/health 路由与 `/ws` WebSocket；没有 OpenAPI）加内嵌的 dsh web host（用它自己的默认端口） |
| `web` | 同一个后端，除配置端口外**另绑** web 应用的端口（`5173`），应用文档挂在 `/` |
| 其它任何参数（`plugin`、`--profile`、`<profile>`、`--patch`、`--dump-config` 等） | dsh 命令头（`@lucky/boot-cli/head.js` → dsh 适配器的 `runCli` 调用）—— `lucky` 取代 `dsh` 二进制，不启动任何 lucky 服务，进程归组合出来的 profile 树所有 |

`--dangerously-skip-permissions` 与 `--permission-mode <default|plan|acceptEdits|bypassPermissions>` 对两种模式都生效；`parseLaunchArgs()` 把这一对参数映射到 dsh 的 `DSH_PERMISSION_MODE` 预设并在判断前摘掉，剩下参数才抵达对应界面。dsh 命令头就是 dsh 自己的 CLI 启动器（`@deepseek-ai/dsh/lib/bin.js` 的 `runCli`），传入以本包清单为安装锚点解析出的应用自有 profile；`lucky -V`/`--version` 输出版本包的版本，帮助与解析诊断则是 dsh 的。启动器自身参数之后的内部参数会进入 `ctx.cmdlineArgs`，由该 profile 的应用插件自行解析。

## 开发

`pnpm serve` 在本目录执行 `node --import tsx src/index.ts serve` —— 请以这种方式（或在本目录内）启动，绝不要在仓库根直接跑裸 node：tsx 是按 **cwd** 解析 tsconfig `paths` 的。`pnpm --filter lucky dev` 多一个 `--watch`；`pnpm --filter lucky test` 跑 vitest 套件（`packages/*/*/tests`、`plugins/*/tests`、`apps/*/tests`）。

三个 tsconfig，三种职责：`tsconfig.json` 是类型检查程序，`tsconfig.build.json` 为构建补上 `outDir`/`rootDir`，`tsconfig.plugins.json` 是更宽的程序、额外覆盖 `plugins/*/src` —— 它保证每个插件对后端模块的使用是真的成立。这里的 `pnpm build` 依次执行 `tsc -p tsconfig.build.json` 与 `tsc-alias -p tsconfig.build.json`，因此产出的 `dist/` 不含任何 `@*` 说明符，打包后的后端能在裸 node 上启动。

## 打包

这个应用自身不参与打包。安装包由（根目录的）`pnpm package:desktop:win:x64` 驱动，`apps/desktop/scripts/prepare-package.ts` 把本包的生产闭包 stage 进 `backend/node_modules/`，并让它在 `backend/node_modules/lucky/{package.json,dist}` 只有这一个位置：spawn 入口、profile 自愈锚点、各插件对 `lucky/dist/*` 的裸导入都指向这一个路径（`exports` 映射 `./dist/*`）。`bin.lucky` 指向 `dist/index.js`，所以用户执行的 `lucky` 就是这个分派器。

## 已知限制

- 与整棵树一样是 Windows 优先：控制台代码页、Live2D 模型解压所需的 Git Bash 查找、CRLF 安全的行编辑都以此为前提。
- `serve` 无条件绑定 `14521`，而 `~/.lucky` 只有一个位置，因此同机第二个后端会与第一个争抢端口、配置文件与网关引擎。

## Dev Note

`src/index.ts` 刻意只做入口。在这里加入入口专属的初始化，是这个应用唯一不能接受的一类改动 —— 共享的启动流程住在 `initCoreServices()` 里，分派器与 `serve()` 都调用它，所以新服务属于 `@lucky/bootstrap`，而不是这个文件里的一个分支。
