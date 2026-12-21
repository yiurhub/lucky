---
description: "各窗口的主题：每个窗口都加载的 dsh 设计 token 样式表、ctx.theme 背后的亮/暗/跟随系统运行时，以及镜像 dsh 页面 token 覆写的桥。"
kind: "package-reference"
---

# @lucky/ui-theme

[English](README.md) | 中文

## Summary

`@lucky/ui-theme` 掌管 Lucky 的全局样式 token 层。每个窗口都用 `--lucky-*` 词汇渲染；`dsh-tokens.ts` 里是可读的 `LUCKY_TOKEN_MAP` 表（每行一个 Lucky token → 默认 dsh token），并生成 Web 构建前置到 `dsh-theme.css` 的别名表，因此 dsh 设计系统是默认实现，社区 dsh 主题的内联覆写也照样穿透。`tokens.ts` 是扩展接缝：client 插件或另一个 agent 接入按 dsh 自己的 `overrideTokens` 形态叠加 token 层（source id + `--token` → light/dark 值），默认 dsh 表是回退。`theme.ts` 是文档级运行时：一个亮/暗/跟随系统偏好，经 `prefers-color-scheme` 解析，投影到 `body[data-ds-dark-theme]` 和 `html[data-ds-theme-source]`，并在各窗口间保持一致；本地调色板切换会清掉上一模式的内联 token 采样，来自其他模式的过期采样会被忽略。`plugin.ts` 是 Cordis 面：内置 client 插件，提供 `ctx.theme`（含 `overrideTokens`）并以自身 fiber 的生命周期持有监听器。`/api/v1/theme` 持久化偏好并镜像进 dsh 自己的 `ui-theme` 设置，任一侧切换另一侧都会跟随。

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
import { applyDshTheme, connectDshThemeBridge, useOptionalTheme } from '@lucky/ui-theme/theme.js';
import '@lucky/ui-theme/dsh-theme.css';

applyDshTheme();            // 每个窗口一次，首屏之前
connectDshThemeBridge();    // 订阅 agents 窗口采样到的 token 覆写

const { mode, tokens } = useOptionalTheme();   // 窗口需要时，在 React 内使用
```

样式表导入既不可选也不可懒加载：`@lucky/ui-primitives` 里每个组件都解析 `--lucky-*` 变量，跳过的窗口会渲染成无样式，而不只是朴素。

### When to choose it

每个 Lucky 窗口都加载它 —— 宠物、控制台、ask、approval、flyout、bubbles。不存在部分采用：token 映射按设计是全局的，想要另一套主题的窗口应该在 `body` 上覆写别名 token（就像 dsh 社区主题那样），而不是分叉本包。

### What `@lucky/ui-theme` gives you

- **`dsh-theme.css`** —— token 表（base、corner-shape、design-platform、focus、onboarding、scrollbar、gradient-shadow-text、shiki）以及 Lucky 对 `--ink-*`、`--mac-*` 和字体/动效别名的兼容映射。
- **`applyDshTheme()`** —— 读取存储的模式（`system` 跟随 `prefers-color-scheme`），设置或清除 `body[data-ds-dark-theme]`，并设置 `color-scheme` 让表单控件跟随。
- **`applyTheme(mode)`** —— 同上，但用显式模式而非存储值。
- **`connectDshThemeBridge()`** —— 订阅主进程从 dsh 页面转发来的覆写，并内联重新应用到本窗口的 `body`。
- **`applyDshTokenOverrides(tokens)` / `clearDshTokenOverrides()`** —— 该桥的应用/清除两半，供已经拿到值的调用方使用。
- **`useOptionalTheme()`** —— React 面：当前模式与 token 记录，无需 provider。

### Observable success and failures

加载了样式表却跳过 `applyDshTheme()` 的窗口无论偏好如何都渲染成浅色 —— 深色选择器是一个属性，不是媒体查询。该桥是幂等的：同一 token 覆写应用两次写入相同的内联值，`clearDshTokenOverrides()` 只移除桥加上的那些，因此在 dsh UI 里关掉的主题不会把值遗留在 `body` 上。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在 [Use this package](#use-this-package) 完整覆盖；本节说明它是如何产生的。

### Design concept

本包把**声明**与**应用**分开。`dsh-theme.css` 只声明 token 与到 Lucky 名称的映射；其中没有任何有状态的东西，工作由层叠完成。`theme.ts` 只应用状态 —— 一个属性、一个内联变量 —— 从不重新造型。这正是社区 dsh 主题能触达这些窗口的原因：别名 token 按引用被消费，因此 dsh 页面 `body` 上的覆写（以内联变量转发过来）无需改动即可流经每个面板中的每个 `var()`。

### Source map

| File | Role |
|---|---|
| [`src/dsh-theme.css`](src/dsh-theme.css) | token 表（由构建前置）加 Lucky 兼容映射与宠物窗口的透明背景规则 |
| [`src/theme.ts`](src/theme.ts) | 模式解析、深色属性、覆写桥与 React 面 |

### Why the sheets are prepended

dsh 不发布可供链接的 token 样式表 —— `ui-theme/src/client/styles.ts` 导入每一张表，client 构建把它们编译成 bundle 模块资源注册表里的 CSS 文本。`dsh-tokens.js`（`src/dsh-tokens.ts`）为两条构建链从该 bundle 里把它们读回来：Web 应用的 vite 配置把文本前置到 `dsh-theme.css`，桌面外壳的 `tsdown` 产物则把它内联进主进程，由主进程注入它托管的 dsh 页面。已安装 bundle 版本落后于 dsh 源码的那张表，由该模块自带的 `OVERRIDES` 表按表名覆写。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ 家族](../README.md) —— 本域。
- [ui-primitives 包](../ui-primitives/README.md) —— 消费这些 token 的组件。
- [主进程的主题桥](../../../apps/desktop/src/agents-dsh.ts) —— 从 dsh 页面采样覆写的地方。

-----

<a id="model-experience"></a>
## Model Experience

无 —— 本包只做呈现，不组装提示文本、不注册工具。

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是任务清单。

- **兼容映射是迁移疤痕** —— `--ink-*`、`--mac-*` 之所以存在，是因为面板早于 dsh token。每一条都是一个最终应被改写为其所别名的 `--lucky-*` token 的名字。
- **模式按窗口存在 `localStorage`** —— 每个窗口读写同一个键，靠 storage 事件保持一致。读不到它的窗口会静默回退到 `system`。
- **桥依赖 agents 窗口** —— 覆写是从 dsh 页面的计算样式采样的，因此社区主题只在该窗口存在时才能到达 Lucky 的窗口。
- **token 拼写错误是静默的** —— 拼错的 `--lucky-*` 名字解析为空并渲染成无样式；没有任何东西校验名字是否存在于 token 表中。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这原本是 `apps/desktop/renderer/ui/theme.ts` 加上一个被渲染层构建插件按路径匹配的 `renderer/dsh-theme.css`。当控制台移出渲染层、需要在不回伸手进应用树的前提下拿到主题时，它变成了一个包。样式表随它一起搬走，这也是构建插件现在匹配 `/ui-theme/src/dsh-theme.css` 的原因 —— 那是插件与本包耦合的唯一一处。

</details>
