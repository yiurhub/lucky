# Lucky Desktop

[English](README.md) | 中文

桌面应用是一层包住 Lucky **web 应用**的 Electron 外壳。这层外壳刻意做薄、自己不持有任何 UI、也不额外开 web 端口：它在自带的 Node 上拉起 API 头（`serve`）——它连的是配置 API 端口上的后端，经 IPC 通道说 dsh 的 desktop-host 生命周期 —— 就绪与致命启动失败作为事件上报、关停 → shutdown-complete 交互、以及更新交接的任务锁 —— 把该应用的构建产物经 `lucky-app://` 协议发给每个窗口（一个外壳自己拥有的 standard + secure origin）、并拥有 OS 层那一半 —— 窗口控制（拖动、缩放、置顶、穿透）、原生对话框、离线识别器、气泡浮层，以及 dsh agents 视图。窗口**渲染**的一切都在 `apps/web` 与 `packages/client/*`，后端**做**的一切都在应用包里。

这个自定义协议就是 dsh desktop 用来替代 `file://` 的东西：一个应用自己拥有的 standard + secure origin，于是窗口的 storage 与 CSP 属于应用，而不是属于一个 `file://` 文档。`src/web-document.ts:appUrl` 是构造窗口 URL 的唯一位置 —— 默认是 `lucky-app://app/…`（除非 `ELECTRON_RENDERER_URL` 把它指向某个 vite server）—— 而那份文档就是后端所提供的那**同一份** `dist/`（随 backend closure 一起 stage，因此只有一份）。两个 origin 都用绝对 URL 访问 API，所以这里不需要任何转发。agents 窗口不是一个页面：它是一个 `WebContentsView`，导航到内嵌 dsh host 自己的 URL，并注入 dsh 的 token 样式表。宠物窗口的输入区是第二个同类 view，贴在窗口底边：它加载同一个 host URL，把 dsh 文档裁剪到它真正的 `InputBar` 卡片（含触发菜单）再按宠物卡片缩放 —— 因此 Live2D 的输入框就是 dsh 的输入框，功能完整，而不是另造一个并行输入框。

一条构建链产出外壳。`src/` 是一个扁平 TypeScript 程序，由 `tsc -b` 编译、`tsdown` 打包成 `lib/main.js`（ESM）与 `lib/preload.cjs`（CJS，因为沙箱化的 preload 即使身处 ESM 包中也是 CommonJS）。主进程把**所有第三方依赖**外部化 —— `pino`、`pino-pretty`、`sherpa-onnx-node` 是按名点出（它们的 worker 与原生绑定必须存在于产物旁边），其余则因为 staged app closure 本来就会随包发出 —— 只内联工作区包，它们是以 TypeScript 源码的形式被消费的。一旦有第三方模块进了 bundle，构建会直接失败，而不是悄悄多发一份副本。

preload 暴露的 `window.lucky` 只承载外壳才有的能力。所有数据面都走 `@lucky/client-runtime/apis/*` —— provider 层方法 RPC 走 Remote 客户端、推送帧走 `/ws` WebSocket、静态/媒体字节走媒体路由 —— 因此同一个文档在浏览器里照样跑 —— 那里根本没有这个 bridge，由 `@lucky/client-runtime/host.js` 解析一次。

## Develop

```bash
pnpm desktop                          # 从仓库根
pnpm --filter lucky-live2d start      # 跳过外壳构建，直接重启 electron
```

`scripts/dev.ts` 构建外壳（除非 `--skip-build`）、确认 Electron 要加载的两个产物都在盘上，然后启动 Electron；`pnpm desktop` 会先完整构建各 lib 与 `apps/web`，随后在外壳旁边运行两者的监听构建。这里没有开发服务器：外壳自己提供构建后的应用 —— 监听构建就地重写那棵树，后端宣告重建，窗口随之重载到新产物，而不是多出一个带着自己存储的 origin。运行中的会话会重载什么、什么仍需重启，见仓库根 README 的命令一节。 启动是窗口优先的——宠物窗口先于后端 spawn 创建，后端/插件窗口/会话恢复在窗口绘制后由后台任务推进；`src/backend.ts` 在存在已构建的 `apps/cli/lib/bin.js` 时优先使用它（`LUCKY_SERVER_SRC=1` 强制 `src` + tsx），因此在已构建的仓库旁启动可跳过 tsx 编译。宠物窗口在跟随的会话绑定到能解析到已安装 Live2D 模型的角色之前保持隐藏（由宠物文档上报；用户显式托盘隐藏仍然优先），托盘显示/隐藏行也仅在该模型存在时提供。

主进程的改动要重启 launcher：`tsc -b` + `tsdown` 写的是 `lib/`，而 Electron 拿着旧 bundle。改动 `packages/client/*` 会进入下一次 web 应用构建；只要主进程或 preload 引用了它，还得重建外壳 —— `tsdown` 会把工作区包内联进去。

聊天经 `chat.send` RPC 发起、其帧经 `/ws` WebSocket 流式送达；请求不携带工具，因为 Live2D stage 工具与其他 Lucky 工具一样注册在 `ctx.tools` 里，而**宠物窗口**执行它在流上收到的调用（`client-tool:<name>` / `client-tool-end:<name>`）。

### Runtime hot load

外壳里没有任何东西监听文件系统。persona 或 config 的改动 —— 手工、RPC 方法、或 agent 的工具调用 —— 由后端观察、在其事件总线上宣告、经 `/ws` WebSocket 转发给每个打开的窗口。这就是外壳没有 `chokidar` 依赖、以及此前的逐窗口 IPC 广播频道全部消失的原因：一个观察者、一次宣告、所有客户端。

窗口跟随哪个会话同样不是外壳状态：那是后端的 active-session 标记，因此 `sessions.bind` RPC 在同一条 bus 上宣告这次移动，每个窗口各自重读它要展示的东西。

## Package

```bash
pnpm package:desktop:win:x64          # 从仓库根
pnpm --filter lucky-live2d package    # 主机自身的目标，不跑根构建
```

`scripts/package-target.ts` 是唯一入口：它构建工作区、铺好运行时与后端闭包，然后把整棵树交给 electron-builder。打包配置不组装任何东西 —— `scripts/prepare-package.ts` 把每个资源落到 `.build/targets/<target>/` 下并校验它，`electron-builder.config.mjs` 只命名已经在那里的东西。

| `.build/targets/<target>/` 下的路径 | 它是什么 |
|---|---|
| `runtime/` | 自带的 Node（下载、按 SHASUMS 校验、自检），打包后的后端在它上面运行 |
| `backend/` | 铺好的后端：`lucky` 应用包、其生产闭包，以及组合覆盖层 |
| `app/` | Electron 应用自身的依赖闭包，打包在应用构建旁边 |
| `artifacts/` | electron-builder 的产出（unsigned 时为 `unsigned-artifacts/`） |

签名凭据不会到达构建步骤：`package-target.ts` 在剥掉它们的环境下跑构建，只有 electron-builder 那一次调用拿到镜像与系统 CA 环境 —— 那是 shell 前缀给不了的。

### 发布更新

打包与发布沿用 dsh desktop 的发版链路，环境变量与产物名称替换成 Lucky 自己的。发布设置来自 `apps/desktop/.env.<platform>`（复制 `.env.windows.example` / `.env.macos.example`，这些文件被 Git 忽略）或 shell 环境。签名构建在 electron-builder 成功后把 `<target>-release.json` 写在产物旁；上传在任何网络写入前校验完成记录、通道元数据与每个产物的哈希，把二进制传到 `lucky-desk/bin/<target>/`、通道元数据传到 `lucky-desk/feeds/<target>/`，并把不含凭据的证据记录在 `.build/upload-records/`。

```bash
LUCKY_DESKTOP_AUTO_UPDATE_ENV=test DOWNLOAD_TEST_ORIGIN=https://download.example.com   pnpm package:desktop:win:x64 -- --build-version 1.0.0-test.20261218.1
pnpm --filter lucky-live2d upload:win:x64
pnpm --filter lucky-live2d upload:latest:win:x64   # 生产固定安装包 /desktop/lucky-latest-windows-x64.exe
pnpm --filter lucky-live2d purge:latest            # 通过 EdgeOne 刷新生产固定安装包缓存
```

`--build-version`（或 `LUCKY_DESKTOP_BUILD_VERSION`）允许发布扩展自 manifest 版本的测试构建而不改 manifest；生产发布使用 manifest 版本。测试与 nightly 标识使用实际创建时的 Asia/Shanghai 日期，并按基准和日期从 1 递增序号。上传命令覆盖 `win-x64`、`mac-arm64`、`mac-x64`；生产 `--latest` 要求 stable 通道与 `DOWNLOAD_PROD_EO_ZONE_ID`（用于 EdgeOne 缓存刷新）。

### GitHub Releases 更新来源

`LUCKY_DESKTOP_UPDATE_SOURCE` 在打包时选择封进安装包的更新来源（默认 `default`，可选 `github`；不是运行时开关）。选择 `github` 时，electron-builder 会把 `github` 发布配置写进 `app-update.yml`（取第一个仓库作为发布目标），不需要 `DOWNLOAD_*_ORIGIN`，COS 上传命令也会拒绝这种构建。`LUCKY_DESKTOP_UPDATE_GITHUB_REPOS` 可列出多个 GitHub 更新源（逗号或空格分隔的 `owner/repo`，第一个是发布目标）；打包后的应用通过 electron-updater 的 GitHubProvider 检查每个仓库，并安装其中最新的适用版本。未设置列表时 `LUCKY_DESKTOP_UPDATE_GITHUB_REPO` 指定单个仓库（默认 `yiurhub/lucky`）：

```bash
LUCKY_DESKTOP_UPDATE_SOURCE=github LUCKY_DESKTOP_UPDATE_CHANNEL=stable   pnpm package:desktop:win:x64
LUCKY_DESKTOP_UPDATE_SOURCE=github LUCKY_DESKTOP_UPDATE_CHANNEL=nightly LUCKY_DESKTOP_BUILD_VERSION=1.0.0-nightly.20261230.1   pnpm package:desktop:win:x64
```

打包刻意以 `--publish never` 运行 electron-builder；把生成的安装包、`.blockmap` 和通道元数据（stable 用 `latest.yml`，nightly 用 `nightly.yml`）发布到该仓库的 GitHub Release。electron-updater 从仓库最新正式 Release 发现 stable 通道（`latest.yml`，tag `lucky-v1.0.0`，标题 `v1.0.0`），从 semver 预发布标识为 `nightly` 的预发布 tag 发现 nightly 通道（`nightly.yml`，tag `v1.0.0-nightly.20261230.1`，标题 `v1.0.0-nightly.20261230.1`，发布为 prerelease）。因此 GitHub nightly 构建使用 `nightly` 构建版本前缀，stable 与服务器 feed 构建继续使用 `test` 前缀。

```bash
# Stable 发布（不传 build-version，使用 manifest 中的产品版本）
LUCKY_DESKTOP_UPDATE_SOURCE=github LUCKY_DESKTOP_UPDATE_CHANNEL=stable pnpm package:desktop:win:x64
gh release create lucky-v1.0.0 --latest --title "v1.0.0" \
  apps/desktop/.build/targets/win-x64/artifacts/lucky-1.0.0-win-x64.exe \
  apps/desktop/.build/targets/win-x64/artifacts/lucky-1.0.0-win-x64.exe.blockmap \
  apps/desktop/.build/targets/win-x64/artifacts/latest.yml

# Nightly 预发布（semver 预发布标识必须是 nightly）
LUCKY_DESKTOP_UPDATE_SOURCE=github LUCKY_DESKTOP_UPDATE_CHANNEL=nightly LUCKY_DESKTOP_BUILD_VERSION=1.0.0-nightly.20261230.1 pnpm package:desktop:win:x64
gh release create v1.0.0-nightly.20261230.1 --prerelease --title "v1.0.0-nightly.20261230.1" \
  apps/desktop/.build/targets/win-x64/artifacts/lucky-1.0.0-nightly.20261230.1-win-x64.exe \
  apps/desktop/.build/targets/win-x64/artifacts/lucky-1.0.0-nightly.20261230.1-win-x64.exe.blockmap \
  apps/desktop/.build/targets/win-x64/artifacts/nightly.yml
```

也可以通过 GitHub 网页创建同样的 Release，只需附上同样这三个文件。缺少通道元数据文件的 Release 无法让客户端更新。

发布设置有 dsh 同款的安全模型。`apps/desktop/.env.<platform>` 被 Git 忽略且不会进入安装包，是本地便捷文件（尽量不把 COS SecretKey 写进去）。共享机器上用 `LUCKY_PACKAGING_PRESET`（`test` 或 `production`）加 `LUCKY_PACKAGING_CONFIG_DIR`（仓库外的绝对目录）读取 `presets/<preset>.env`，白名单只允许公开设置、拒绝凭据，模板见 `config/windows-packaging/*.env.example`。Windows 上 COS 密钥可以保持为仓库外的 DPAPI 加密 CLIXML 文件，由 `scripts/upload-with-credentials.ps1 -CredentialFile <文件> -Environment test -Target win-x64 -Bucket <bucket> -Upload` 只注入上传子进程；不带 `-Upload` 时只验证解密与环境注入。上传 plan、记录和日志只保存环境变量名与哈希，不保存凭据值。

## Known limitations

- **macOS 签名与公证没有实现。** `electron-builder.config.mjs` 声明了 mac 目标及其图标，但没有 keychain 设置、没有双通道公证、也没有验签步骤。
- **自动更新沿用 dsh desktop 的设计。** 协调器、调度、通道选择、feed 元数据头、旧目标清理与设置存储都来自 dsh：feed 版本经通道选择后做 semver 比较（服务器 feed 允许预发布、拒绝降级；GitHub stable 跟最新正式 release，nightly 跟 `nightly` 预发布 tag），在启动/聚焦/恢复时按指数退避检查；下载与安装只在用户明确操作后经带门禁的交接执行（先锁住请求准入、优雅停掉后端；停止不整洁则拒绝安装）。每个版本同时包含应用与匹配的 dsh agent 包（feed 请求携带 `x-client-bundled-dsh-version`），一次下载与安装同时更新 lucky 与 agent——不存在单独安装的 agent 层。`electron-builder` 总是以 `--publish never` 调用，所以安装包是被刻意上传的，而不是打包的副作用；unsigned 构建解析不出任何 feed（`publish` 为 `null`）。
- **Windows 签名只接了环境驱动的那条路。** unsigned 路径已接好（`package:win:x64:unsigned` 剥掉 `CSC_*` 并关闭身份自动发现）；证书那条路没接。
- **测试有限。** 纯配置、更新设置、构建版本、窗口与托盘位置等辅助逻辑在 `tests/` 下有单元测试；Electron 窗口注册表与 IPC 面靠实跑覆盖。

## Dev Note

这个形状是 dsh 的 desktop，刻意采用：扁平的 `src/`、`tsc -b` + `tsdown` 的切分、外部化与内联的依赖规则、按 target 隔离的构建根、声明式的 electron-builder 配置，都来自 deepseek-harness 的 `apps/desktop`。有两处必然不同，因为产品不同：协议是 `lucky-app://` 而不是 dsh 的 `dsh-app://`；应用图标住在 `@lucky/assets` 而不是 `resources/` 目录，因此没有图标被复制进这棵树。
