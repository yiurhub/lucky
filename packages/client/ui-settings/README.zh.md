---
description: "控制台的共享注册表、外观 hook、scoped 样式和页面辅助；每个页面插件持有自己的面板。"
kind: "package-reference"
---

# @lucky/ui-settings

[English](README.md) | 中文

## Summary

`@lucky/ui-settings` 持有控制台的共享注册表门面、外观 hook、scoped 样式和页面辅助。每个页面都是自己的 client 插件包（`@lucky/ui-settings-general`、`-providers`……`-plugins`，其中插件页管理 lucky-agent 插件），声明 `lucky.client`，包内持有自己的面板实现并注册进 `ctx.pages`（id、label、icon、render、prefetch、order）；外壳渲染被选中的那个，每个面板都是自己惰性导入的 chunk。`panels.tsx` 保留 `HOME_PAGE`、导航 hook、`renderPanel`/`navigateTo` 与 hover 预热（预热函数由各页面插件自己提供）；控制台**外壳**在 `@lucky/ui-window-console`。同一个注册表也是第三方插件的扩展点：bundle 注册一个页面（或用 `override` 覆盖内置页），导航无需重新构建就能跟上。`scoped.ts` 是让样式表成立的那一块：面板逐字保留原样式表的 class 文本，`makeScoped()` 在渲染时只把 module 自己的 token 换成哈希名。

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

```tsx
import { useCapsuleItems, HOME_PAGE, prefetchPanel, renderPanel, type Page } from '@lucky/ui-settings/panels.js';
import { prefetchConsoleVendors } from '@lucky/ui-settings/prefetch-vendors.js';
import { useAppearance } from '@lucky/ui-settings/appearance.js';

const [page, setPage] = useState<Page>(HOME_PAGE);
useCapsuleItems().map(p => <NavButton icon={p.icon} label={p.label} onClick={() => { prefetchPanel(p.value); setPage(p.value) }} />);
const body = renderPanel(page, setPage);
await prefetchConsoleVendors();         // 打开前预热重型编辑器
```

具名导出面被刻意做小 —— 窗口导入注册表、外观钩子与 vendor 预取器，所有面板保持内部，因此重组一个面板不必触碰调用方。控制台的**外壳**（标题栏、导航条、面板座位）属于窗口，在 `apps/web/src/pages/window/settings.tsx`；本包提供它承载的内容。

### When to choose it

从控制台窗口使用它。它不是组件库：一个面板就是一个完整页面，读运行时的 store 并经 HTTP API 客户端与后端对话，并且它假定控制台的外框（共用标题栏、导航条）。这里没有东西能在宠物窗口复用，也没有任何原语 —— 那些在下面两层的包里。

### What `@lucky/ui-settings` gives you

- **`panels.js`** —— `Page` 类型（页面 id）、`HOME_PAGE`、`pages` 注册表、`useCapsuleItems()`、`renderPanel(page, navigate)`、`navigateTo(page)`，以及在被选中前预热该面板 chunk 的 `prefetchPanel(page)`。
- **`prefetch-vendors.js`** —— `prefetchConsoleVendors()`：在需要它们的面板打开前加载编辑器、图表与 diff 查看器的 chunk，使首次打开不会闪骨架。
- **`appearance.js`** —— `useAppearance()` 与导航模式访问器：侧栏或顶部导航、折叠与否，按窗口持久化。
- **`scoped.ts`** —— `makeScoped(styles)`，每个面板渲染时都经过的 class 名作用域器。
- **各面板** —— `general/`（会话、力度、工作目录、热键、语音模型）、`personas/`、`memory/`（含力导向图）、`sessions/`（图表、diff 查看器、上下文占用）、`usage/`（KPI、热力图、趋势、表格）、`tools/`（MCP、技能、hub）、`providers/`（模型目录、增改弹窗、用量脚本）、`tts/`（引擎，以及其背后按 provider 分组的音色库）、`gateway/`（平台、日志、指标）、`backend/`、`permissions/`、`about/`。

### Observable success and failures

每个面板遵守同一契约：读取失败会解析为 `null` 或 `ok: false` 信封，面板渲染它的 `EmptyState` 而不是抛错。它们共用的唯一闸门是 health store —— 挂载即读取的面板会在每次启动时打出一条失败日志，因为控制台在后端回答之前就已隐藏创建并预热，而后端的 HTTP 监听先于会话读取所需的 dsh host 落定。读会话的面板同时等 `live` 与 `hostReady`。面板订阅 server-event socket，并在与己相关的事件上重读，因此别处做的改动无需手动刷新即可落地。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在 [Use this package](#use-this-package) 完整覆盖；本节说明它是如何产生的。

### Design concept

面板是叶子：它渲染、读运行时的 store、调用后端 —— 从不伸手进另一个面板。注册表是唯一知道全集的地方，因此新增一个面板就是一条数组项加一个 `render` 函数。每个面板本身就是一块 `lazy()` chunk，这正是 `prefetch-vendors.ts` 作为它们共用 vendor 的显式预热、而非静态导入存在的原因。

### Source map

| Path | Role |
|---|---|
| [`src/panels.tsx`](src/panels.tsx) | 面板注册表 |
| [`src/scoped.ts`](src/scoped.ts) | `makeScoped` —— 映射 CSS module 的 token 而不改写 class 列表 |
| [`src/prefetch-vendors.ts`](src/prefetch-vendors.ts) | 预热编辑器/查看器 chunk |
| [`src/general/`](src/general) | 会话、力度、工作目录、热键、语音模型 |
| [`src/providers/`](src/providers) | 模型目录及其增改/用量脚本文档 |
| [`src/tools/`](src/tools) | MCP、技能与注册表 hub |
| [`src/sessions/`](src/sessions) | 图表、diff 查看器、上下文占用 |
| [`src/usage/`](src/usage) | KPI、热力图、趋势、请求/模型/provider 表 |
| [`src/gateway/`](src/gateway) | 消息平台、日志、指标 |
| [`src/memory/`](src/memory) | 知识库与其力导向图 |
| [`src/tts/`](src/tts) | 引擎音色背后的音色库，按 provider 分组 |
| [`src/assets/platforms/`](src/assets/platforms) | 网关平台标识 |

### The readiness gate

控制台在启动时隐藏创建、按需显示，因此它的面板在后端启动完成之前就挂载了。挂载即读取的面板因此会看到一个还不存在的后端 —— 早先的行为是每次启动都来一条 `GET /api/v1/sessions failed`。闸门是 health store：`live` 代表后端至少在应答，`hostReady` —— 后端自己的 `host: 'ready'` 判决 —— 则是读会话所需 dsh host 的边，因为在那个窗口里的会话读取会返回空、bind 会 404。面板在那个边上读取，并在与己相关的 server 事件上重读。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ 家族](../README.md) —— 本域。
- [client-runtime 包](../runtime/README.md) —— 每个面板都用的 store 与 API 客户端。
- [ui-primitives 包](../ui-primitives/README.md) —— 面板所组合的套件。

-----

<a id="model-experience"></a>
## Model Experience

间接但广泛：用户在这里配置模型能看到什么。通用面板的 persona 与力度选择、记忆面板的知识库、工具面板的启用集合、模型面板的模型目录，都在塑造一个回合 —— 但它们本身都不组装提示文本。

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是任务清单。

- **面板是大文件** —— `provider-add-modal.tsx` 与 `hub-search.tsx` 都接近一千行。它们是原样搬迁而非拆分，因此这个体量是继承来的，不是新引入的。
- **注册表运行时可扩展** —— 内置面板在模块加载时注册，Lucky 插件 bundle（在控制台渲染前加载）可以增加页面或覆盖内置页；导航和页面座位跟随注册表，而不是构建期列表。
- **面板直接读后端** —— 走 HTTP，这正是同一个面板既能在浏览器标签页、也能在桌面窗口里渲染的原因。
- **没有测试** —— 面板靠实跑控制台覆盖；没有渲染测试套件。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这 75 个文件原本是 `apps/desktop/renderer/ui/settings/`，经 `@renderer/ui/settings/*` 访问 —— 此外还有 `renderer/pages/window/` 下的第二份窗口包装，旧的 `@renderer/ui/window/*` shim 转发到那里。这次抽离正是让控制台的依赖清单变得可读的原因：它需要 `@lucky/ui-primitives`、`@lucky/client-runtime` 与 `@lucky/contracts`，外加恰好五个组件和 stage 控制器 —— 而那五个加上控制器，就是今天 `@lucky/ui-components` 与 `@lucky/live2d-stage` 作为包存在的原因。

</details>
