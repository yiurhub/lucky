# Lucky Desktop

[English](README.md) | 中文

桌面应用是一层包住 Lucky **web 应用**的 Electron 外壳。这层外壳刻意做薄、自己不持有任何 UI、也不开端口：它在自带的 Node 上拉起 **web 头**（于是它连的后端就是浏览器在那个 URL 上够到的同一个实例 —— 一个实例、一个地址）、把 web 应用**按它自己的 URL 加载**（同一个 origin，因此桌面与浏览器共用一套偏好）、并拥有 OS 层那一半 —— 窗口控制（拖动、缩放、置顶、穿透）、原生对话框、离线识别器、气泡浮层，以及 dsh agents 视图。窗口**渲染**的一切都在 `apps/web` 与 `packages/client/*`，后端**做**的一切都在应用包里。

这个自定义协议就是 dsh desktop 用来替代 `file://` 的东西：一个应用自己拥有的 standard + secure origin，于是窗口的 storage 与 CSP 属于应用，而不是属于一个 `file://` 文档。`src/web-document.ts:appUrl` 是构造窗口 URL 的唯一位置 —— dev 下指向 web 应用的 vite server，打包运行则解析后端所提供的那**同一份** `dist/`（随 backend closure 一起 stage，因此只有一份）。两个 origin 都用绝对 URL 访问 API，所以这里不需要任何转发。agents 窗口不是一个页面：它是一个 `WebContentsView`，导航到内嵌 dsh host 自己的 URL，并注入 dsh 的 token 样式表。

一条构建链产出外壳。`src/` 是一个扁平 TypeScript 程序，由 `tsc -b` 编译、`tsdown` 打包成 `lib/main.js`（ESM）与 `lib/preload.cjs`（CJS，因为沙箱化的 preload 即使身处 ESM 包中也是 CommonJS）。主进程把**所有第三方依赖**外部化 —— `pino`、`pino-pretty`、`sherpa-onnx-node` 是按名点出（它们的 worker 与原生绑定必须存在于产物旁边），其余则因为 staged app closure 本来就会随包发出 —— 只内联工作区包，它们是以 TypeScript 源码的形式被消费的。一旦有第三方模块进了 bundle，构建会直接失败，而不是悄悄多发一份副本。

preload 暴露的 `window.lucky` 只承载外壳才有的能力。所有数据面都走 `@lucky/client-runtime/apis/*` 的 HTTP，因此同一个文档在浏览器里照样跑 —— 那里根本没有这个 bridge，由 `@lucky/client-runtime/host.js` 解析一次。

## Develop

```bash
pnpm desktop                          # 从仓库根
pnpm --filter lucky-live2d start      # 跳过外壳构建，直接重启 electron
```

`scripts/dev.ts` 构建外壳、在固定端口上启动 web 应用的 vite 服务、等它应答，然后带着 `ELECTRON_RENDERER_URL` 启动 Electron —— 打包运行时这个变量不设置。端口被钉住且 `strictPort` 打开，因为文档的 origin **就是**它的存储 origin：漂移到 5174 的开发服务器是另一个 origin、带着空的 `localStorage`，窗口保存的偏好会静默读成默认值。

web 应用的改动经 vite 热重载。主进程的改动不会 —— `tsc -b` + `tsdown` 写的是 `lib/`，而 Electron 拿着旧 bundle —— 改了 `src/` 之后要重启 launcher。改动 `packages/client/*` 同样需要重启：那些包经 `exports` 映射被消费，映射指向 `src/`，所以 vite 会看到改动，但外壳的 `tsdown` 那一趟已经跑过了。

聊天走 SSE（`POST /api/v1/chat`）；请求不携带工具，因为 Live2D stage 工具与其他 Lucky 工具一样注册在 `ctx.tools` 里，而**宠物窗口**执行它在流上收到的调用（`client-tool:<name>` / `client-tool-end:<name>`）。

### Runtime hot load

外壳里没有任何东西监听文件系统。persona 或 config 的改动 —— 手工、路由、或 agent 的工具调用 —— 由后端观察、在其事件总线上宣告、经 `/api/v1/chat/events` WebSocket 转发给每个打开的窗口。这就是外壳没有 `chokidar` 依赖、以及此前的逐窗口 IPC 广播频道全部消失的原因：一个观察者、一次宣告、所有客户端。

窗口跟随哪个会话同样不是外壳状态：那是后端的 active-session 标记，因此 `POST /api/v1/sessions/:id/bind` 在同一条 bus 上宣告这次移动，每个窗口各自重读它要展示的东西。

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

## Known limitations

- **macOS 签名与公证没有实现。** `electron-builder.config.mjs` 声明了 mac 目标及其图标，但没有 keychain 设置、没有双通道公证、也没有验签步骤。
- **没有上传与自动更新。** `publish` 为 `null`，因此安装包是被刻意上传的，而不是打包的副作用。
- **Windows 签名只接了环境驱动的那条路。** unsigned 路径已接好（`package:win:x64:unsigned` 剥掉 `CSC_*` 并关闭身份自动发现）；证书那条路没接。
- **没有测试。** 外壳靠实跑覆盖；窗口注册表与 IPC 面没有测试套件。

## Dev Note

这个形状是 dsh 的 desktop，刻意采用：扁平的 `src/`、`tsc -b` + `tsdown` 的切分、外部化与内联的依赖规则、按 target 隔离的构建根、声明式的 electron-builder 配置，都来自 deepseek-harness 的 `apps/desktop`。有两处必然不同，因为产品不同：窗口加载的是应用被服务时的那个 URL，而不是壳子自有协议下的文档 —— lucky 的后端本身就在服务这个应用，壳子没有自己的文档要发，而共用这个 origin 正是桌面与浏览器保持一套偏好的原因；应用图标住在 `@lucky/assets` 而不是 `resources/` 目录，因此没有图标被复制进这棵树。
