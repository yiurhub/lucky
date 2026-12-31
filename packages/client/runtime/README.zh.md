---
description: "各窗口的应用层：后端 API 客户端、各 store、事件总线、TTS/语音引擎，以及每个 Lucky 窗口共用的横切辅助。"
kind: "package-reference"
---

# @lucky/client-runtime

[English](README.md) | 中文

## Summary

`@lucky/client-runtime` 是一个 Lucky 窗口除了组件之外所需的一切。API 客户端封装后端的 provider 层 RPC 面 —— Remote 客户端（`remote/index.js`）在窗口内核第一次宿主调用时懒挂载 dsh 的 Client Remote 栈（`@deepseek-ai/dsh-client-connection`、`@deepseek-ai/dsh-typert-registry`、`@deepseek-ai/dsh-api-gateway`），直接向 provider 服务端说 Typert 方法 RPC（`POST /api/<namespace>/<method>`），`apis/events.ts` 保留 `/ws` WebSocket 接收推送帧 —— 因此同一个调用在浏览器标签页与桌面窗口里都成立；store 持有聊天记录、persona、UI 偏好与健康状态；事件总线把后端推送的帧送给关心的窗口；TTS 队列、语音引擎、热键解析与错误文案辅助并列其旁。`plugins/host.ts` 是每份文档都启动的浏览器内核：内置窗口插件与已安装的 `lucky-agent` bundle 在同一个 cordis Context 上激活，`plugins:changed` 会撤销并重新应用已安装插件的 fiber。窗口只导入自己需要的子路径 —— 状态用 `@lucky/client-runtime/stores/index.js`，常用路由用 `@lucky/client-runtime/apis/index.js` —— 绝不伸手去够别的窗口的文件。

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

```ts
import { useStores, useChatActions } from '@lucky/client-runtime/stores/index.js';
import { streamChat } from '@lucky/client-runtime/apis/chat.js';
import { bus } from '@lucky/client-runtime/events/event-bus.js';
import { ttsQueue } from '@lucky/client-runtime/tts/queue.js';
import { parseHotkey } from '@lucky/client-runtime/core/hotkey.js';
```

每个 specifier 都带 `.js`，目录导入要写它的 barrel 文件（`stores/index.js`、`apis/index.js`）—— 本包通过 `exports` 映射暴露文件，而该映射没有隐式的目录 index 解析。

### When to choose it

当窗口需要访问后端、读取共享状态或响应推送事件时用它。**不**属于这里的是单个窗口自己拥有的东西：Live2D stage 控制器、气泡渲染器与聊天记录视图住在 `@lucky/live2d-stage` 与 `@lucky/chat`，因为它们只存在于一个窗口里，搬进来只会让本包的表面变成应用的镜像而不是它的一个层次。分界线是复用 —— 两个窗口都要，就放这里。

### What `@lucky/client-runtime` gives you

- **`apis/`** —— 每个后端资源一个模块（`base`、`chat`、`config`、`dsh`、`events`、`gateway`、`input-trigger`、`live2d`、`local-live2d`、`mcp`、`permissions`、`personas`、`providers`、`registries`、`sessions`、`skills`、`tools`、`tts`、`usage`），provider 层方法 RPC 建立在 Remote 客户端（`remote/index.js`）上 —— `skills` 承载已安装目录、hub 搜索/安装、更新检查与更新调用 —— `events.ts` 打开 `/ws` WebSocket，`base.ts` 把 base URL 与会话 id 从 `stores/client-settings.ts` 再导出。
- **`remote/`** —— 懒挂载的 dsh Client Remote：`setRemoteContext` 交入窗口内核的 cordis Context，`invoke` / `invokeOrNull` / `invokeEnvelope` 经 dsh 的 Typert gateway 客户端寻址 `namespace.method` 端点。
- **`stores/`** —— React context（`StoresProvider`、`useStores`），以及 chat、personas、UI、health 四个 store 与其 reducer、action 钩子，还有启动抓取的 `init.ts`。
- **`events/`** —— `bus`（进程内发布订阅）、`dispatchServerEvent`（后端帧 → store/路由的分发）、`bubble-api`（流喂给它的气泡门面）。
- **`core/`** —— `config`（客户端常量）、`hotkey`、`types`、健康探针钩子、inspector seal 的状态词汇，以及 `api-client` —— 为旧调用点保留的废弃再导出 barrel，新代码请直接导入 `apis/*`。
- **`tts/`** —— `queue`（并发合成流式句子、用 Web Audio 缓冲首尾相接地排程，并按音频时钟驱动气泡揭示与口型同步）与 `segment`（`@textlint/markdown-to-ast` 提取 Markdown 朗读文本、`sentence-splitter` 流式分句）。
- **`voice/`** —— `audio-engine`（AudioWorklet 采集链路与电平表）与 `use-voice-dictation`。
- **`utils/`** —— `animations`（共用的进出场辅助，感知 reduced-motion）、`tool-anime`、`markdown`、`error-text`、`error-codes`、`error-titles`。
- **`hooks/`** —— `use-save-action`（模态保存阶段机）。
- **`i18n.js`** —— 按命名空间注册的扁平词典（`registerMessages(ns, { zh, en })`），通过 `bindMessages(ns)`（非组件）或 `useT(ns)`（React）翻译：支持 `{name}` 插值、英文回退、dsh 通用词典回退、响应式语言切换，以及经 `dsh:locale` storage 事件与 locale-sync 插件的 `locale` RPC 桥接跨窗口同步。
- **`logging.js`** —— `log(scope)`，窗口唯一使用的日志器。它写的行由 `@lucky/contracts/log.js` 定义，因此同一个 scope 在浏览器控制台与后端 `~/.lucky/logs/process.log` 里读起来一致。

### Lucky 插件

**Lucky 插件**是装在当前 dsh profile（`$DSH_HOME/profiles/web` 或
`$DSH_HOME/profiles/desktop`）里、声明了
`"lucky": { "client": { "platform": "web" } }` 和 `exports["./client"]`
浏览器 bundle 的包。它不是 dsh 插件行：工作区 `plugins/` 目录里的 dsh 插件包
用来组合 dsh 树（`dsh.client` 是它们的 dsh 浏览器半）。`plugins/host.ts`
会在渲染前把每个 Lucky 插件 bundle 加载进控制台、宠物窗口和每个插件声明的窗口：

```js
window.__ModuleLoader__.load({
  id: 'my-plugin',
  factory: (require) => ({
    apply(ctx) {
      ctx.effect(() => ctx.pages.register('hello', {
        label: 'Hello',
        icon: 'nav-about',
        render: () => React.createElement('div', null, 'Hello'),
      }, { order: 90 }))
    },
    inject: ['pages'],
  }),
})
```

factory 的 `require` 只解析 `react`、`react/jsx-runtime`、`react-dom/client`、`@lucky/ui-primitives`、
`@lucky/ui-components`、`@lucky/client-runtime` 和 `@lucky/contracts/types.js`；
其它依赖请打进 bundle。注册服务是 `pages`、`petActions`、`petSurfaces`、
`windows`、`petTools`，全部随 effect 释放。OS 窗口在 `lucky.windows` 里声明，
任意 Lucky 文档用 `window.lucky?.window.open(id)` 打开。

### Observable success and failures

后端失败会以路由自己的信封呈现：API 模块返回 `null` 或带 `ok: false` 的 `BackendEnvelope`，而不是抛错，`error-text.ts` 把两者都变成展示文案 —— 面板就是按这个契约写的，因此错误信息缺失意味着某个调用点读漏了信封。组件在 `StoresProvider` 之外使用钩子时，store context 会抛错，这是刻意的：那是接线 bug，不是运行时状态。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在 [Use this package](#use-this-package) 完整覆盖；本节说明它是如何产生的。

### Design concept

这一层按**生命周期**而非按功能切分。API 模块是懒 Remote 客户端之上的无状态包装（它在每个窗口 context 安装一次 dsh 的 Connection、Typert registry 与 API gateway，并挂载 `@lucky/agent-contract/remote.js` 的 `createRemoteInfo()`）。store 是同一个 React context 背后的模块级单例，因此同一窗口文档内两个窗口的组件读到相同的聊天状态。事件总线是普通的进程内 emitter，刻意不是后端的 WebSocket —— socket 落在 `apis/events.ts`，它的帧经 `dispatchServerEvent` 分发。把这三者分开，正是让面板能同时订阅 store、路由与推送帧而互不知晓的原因。

### Source map

| Directory | Role |
|---|---|
| [`src/apis/`](src/apis) | 建立在 Remote 客户端（`remote/index.js`）与 `base.ts` 上的后端资源客户端，以及常用集合的 `index.ts` |
| [`src/remote/`](src/remote) | 懒挂载的 dsh Client Remote、context 绑定与 `invoke` 辅助 |
| [`src/stores/`](src/stores) | React context、四个 store 及其 reducer/action，以及 `init.ts` |
| [`src/events/`](src/events) | `bus`、`dispatchServerEvent`、`bubble-api` |
| [`src/core/`](src/core) | `config`、`hotkey`、`types`、健康探针、seal 词汇，以及废弃的 `api-client` barrel |
| [`src/tts/`](src/tts) | 流式语音队列与朗读文本辅助 |
| [`src/voice/`](src/voice) | AudioWorklet 采集引擎与听写钩子 |
| [`src/utils/`](src/utils) | 动画辅助、工具状态动画、markdown、错误文案 |
| [`src/hooks/`](src/hooks) | 保存阶段机 |
| [`src/i18n.ts`](src/i18n.ts) | 扁平词典语言运行时（`registerMessages`、`bindMessages`、`useT`、`setLocale`） |
| [`src/env.d.ts`](src/env.d.ts) | 拉入 `window.lucky` 环境声明，使本包可独立 typecheck |

### The host bridge

这里没有任何东西需要靠外壳才能访问后端：`apis/*` 经 Remote 客户端对页面自身 origin 的 fetch 说 provider 层方法 RPC（推送帧走 `/ws` WebSocket），这正是同一个窗口在没有桥的浏览器标签页里也成立的原因。`host.ts` 是唯一知道可能有外壳包着本文档的模块 —— 它一次性解析出 `shell`（`globalThis.lucky ?? null`），UI 读它来决定提供哪些能力。类型来自 `@lucky/contracts/env`；驱动窗口的组件（`WindowControls`、`useDragWindow`）经它跨越上下文隔离边界调用。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ 家族](../README.md) —— 本包所属的域。
- [contracts 包](../contracts/README.md) —— 桥读取的 `window.lucky` 面，以及这些客户端所说的信封与领域类型。
- [ui-primitives 包](../ui-primitives/README.md) —— 渲染半边；两者合起来就是客户端的状态与视图。

-----

<a id="model-experience"></a>
## Model Experience

间接影响。`apis/chat.ts` 经 `chat.send` RPC 发起回合并折叠事件 socket 帧，`stores/chat-store.ts` 持有宠物窗口渲染的聊天记录 —— 但两者都不组装提示文本、不注册工具。模型只把这层看作其帧到达的传输通道。

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是任务清单。

- **store 是模块级单例** —— 每个窗口文档一个实例，而不是每棵组件树一个。同一文档里两个 `StoresProvider` 共享状态，今天没问题，将来出现多树窗口时会让人意外。
- **API 模块把失败解析掉而不是抛出** —— 忘记检查 `null` 的调用方会让骨架屏永远停在那里而不是报错。契约是刻意的；纪律在调用点。
- **它按路径被消费，不产出构建** —— `exports` 指向 `src/`，因此 vite 直接编译这些源码，没有 `lib/`。Web 应用打包器之外的消费者无法使用它。
- **barrel 拉的东西很多** —— `src/index.ts` 把 API 客户端、store、TTS 预设与语音引擎一起再导出；子路径的存在就是为了只要其一的调用方不必为其余付费。
- **没有测试** —— 这一层由 typecheck 关卡与实跑应用覆盖；reducer 与队列没有单元测试。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这原本是 `apps/desktop/renderer` 下的六个目录（`apis/`、`stores/`、`core/`、`utils/`、`runtime/`、`hooks/`，外加 `tts/`、`voice/`），用 `@renderer/*` 别名互相接线，还有一批 “Legacy re-export shim” 文件把一个路径转发到另一个 —— 其中三个要跳两跳才到真正的模块。这次抽离收敛掉了这些 shim，把 `runtime/` 改名为 `events/`（原名说明不了任何事；内容就是总线和帧分发），并把 `bubble-api` 与 `tool-anime` 从 `chat/` 搬了进来 —— 因为这层依赖它们，而依赖方向是反的。边界现在可检查了：这里伸手去够组件的模块会解析失败。

</details>
