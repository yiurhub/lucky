# Lucky Web

[English](README.md) | 中文

Web 应用本体：一份 vite 构建产物（源码在 `packages/client/*`），由后端在 `http://127.0.0.1:5173` 提供 —— 这个端口一直是本应用 dev server 用的，现在也是 web 头的，`/api` 同源。`lucky web` 启动该后端、打印 URL、交给默认浏览器——不涉及 Electron。桌面壳经它自有的 `lucky-app://` 协议提供这**同一份** `dist/`，所以两个宿主跑的是同一份文档。

应用是一个共享的 `index.html` 入口：启动一个 cordis Context，并从插件注册表解析窗口。桌宠、`console`、`agents`、`flyout`、`ask`、`approval`、`bubbles` 都是 `packages/client/ui-window-*` 下的内置插件包，控制台页面是 `packages/client/ui-settings-*` 插件；vite 构建把每个声明 `lucky.client` 的包组合成一份虚拟清单。未知的 `?window=` 是已安装 lucky-agent 插件的窗口，已安装插件从当前 lucky profile（`$DSH_HOME/profiles/web` 或 `$DSH_HOME/profiles/desktop`）加载。`ask.html` 与 `approval.html` 是独立的轻量入口，让这两个弹窗跳过共享 chunk。重型 vendor（pixi、CodeMirror、图表、shiki）按窗口切分，一个窗口只下载它真正 import 的部分。

## 开发

```bash
pnpm dev                              # server + 本应用与全部 lib 的 watch 构建 + 桌面壳
pnpm dev:web                          # 只 watch 构建本应用与全部 lib（不启动 server）
pnpm web                              # 仓库根：先构建本应用，再启动服务
pnpm --filter @lucky/web build        # 只构建，不启动
```

没有 dev server：`lucky web` 和桌面壳提供的是**构建产物**，与 dsh 的 `apps/web` 一致。改源码由 watch 构建重建（本应用用 `vite build --watch`，libs 用 `scripts/build-plugins.mjs --watch`）；后端的客户端产物监视 stat 轮询每个已安装插件 bundle 与本应用的 `dist/index.html`，变化时发出 dsh 形状的 `plugins:rebuilt` 帧，窗口据此只替换重建的插件条目，或整页 reload 到新的文档构建。单独的 `vite` serve 会被拒绝（`rejectStandaloneServe`），原因与 dsh 相同：裸 dev server 既没有 `/api`，也没有提供文档的宿主。

## 目录

`src/` 是本应用自己的树，只放应用自己拥有的东西：`main.tsx`（内核启动与窗口解析）、`entries/`（两个 MPA 入口）、全局 `style.css`，以及环境声明（`env.d.ts`、`virtual.d.ts`）。窗口需要的所有东西都在 `packages/client/*` —— 包括每个窗口和控制台页面，它们以 client 插件包的形式交付。`@web/*` 别名指向 `src/`，没有别的树伸手进来。

## 与后端通信

页面与 `/api/*` 同源，所以 `@lucky/client-runtime/apis/*` 下的 API 客户端不需要任何 host 配置——Remote 客户端（`remote/index.js`）在第一次宿主调用时挂载 dsh 的 Client Remote 栈，对页面自己的 origin 说 provider 层方法 RPC（`POST /api/<namespace>/<method>`），`getBackendUrl()` 直接答页面自己的 origin；桌面壳包着文档时答壳的 `apiBaseUrl`。所有数据面（persona、模型、会话、provider、skill、MCP、tool、用量、TTS engine）都走 provider 层 RPC，推送帧走 `/ws` WebSocket，静态/媒体字节走媒体路由；`window.lucky` 只承载壳才能做的事（窗口控制、原生对话框、本地识别器、气泡浮层），由 `@lucky/client-runtime/host.js` 解析一次，UI 据此判断它在不在。

客户端偏好——宠物怎么说话（是否发声、多快、多响）、语音输入配置、聊天输入框的 idle 延时——存在本 origin 的 storage 里（`@lucky/client-runtime/stores/client-settings.ts`），这也是浏览器标签页和桌面窗口各存各的原因。用哪个引擎、哪个音色不是窗口偏好：那是后端配置。窗口跟随哪个会话也不是偏好：那是后端的 active-session 标记。

## 开发说明

形状取自 dsh 的 `apps/web`：一份 vite 应用，`dist/` 由 host 提供，桌面壳包同一份产物而不是自持一份。不同之处在源码位置——dsh 在 `apps/web` 入口旁边还有一个 `packages/client/web` 外壳库，而 Lucky 的窗口外壳就放在本应用的 `src/` 里，因为没有别的消费者。
