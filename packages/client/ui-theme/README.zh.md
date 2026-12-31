---
description: "基于 dsh token 的全局设计 token 样式表、ctx.theme 背后的亮/暗/跟随系统主题运行时，以及镜像 dsh 页面 token 覆写的桥。"
kind: "package-reference"
---

# @lucky/ui-theme

[English](README.md) | 中文

## 概述

`@lucky/ui-theme` 掌管每个 Lucky 窗口都会加载的全局样式 token 层与主题运行时。组件使用 `--lucky-*` 词汇绘制，其默认值别名到 dsh 的 `--dsw-*` 与 `--ds-*` 设计 token，因此 dsh 的 token 表与社区 dsh 主题决定了调色板。本包还提供 `ctx.theme` 背后的亮/暗/跟随系统偏好运行时、分层的 token 覆写接缝、把从 dsh 页面采样到的别名 token 覆写镜像到本窗口的桥，以及全局的图标按压动效。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

每个窗口都导入 `@lucky/ui-theme/dsh-theme.css`（根布局与效果 token 另加 `@lucky/ui-theme/system.css`），在首屏前调用 `applyDshTheme()`，再调用 `connectDshThemeBridge()`；两者都位于 `@lucky/ui-theme/theme.js`。web 构建把本包的 `./client` 插件（`src/plugin.ts`）组合为所有窗口的内置插件（`lucky.client`：`platform: "web"`，`windows: ["*"]`），它启动文档监听器并提供 `ctx.theme`：`get()` 返回 `ThemeSnapshot`（`mode`、`resolved`、`revision`），`set(mode)` 切换并持久化偏好，`subscribe(fn)` 返回清理函数，`overrideTokens(source, tokens)` 叠加一层 `--token` → `{ light, dark }` 的 token 层并返回清理函数。`theme.js` 还导出 `useThemeMode()`、`useOptionalTheme()`、`initTheme()`、`setThemeMode()`、`adoptRemoteMode()` 与 `setThemeRemote()`；`tokens.js` 导出 `overrideThemeTokens()` 与 `applyThemeTokenLayers()`；构建消费方从 `dsh-tokens.js` 导入 `tokenSheets()` 与 `dshTokenSheets()`；本包导出 `./dsh-theme.css`、`./system.css`、`./theme.js`、`./tokens.js`、`./client`、`./dsh-tokens.js` 与 `./icon-feedback.js`。无需配置。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

声明与应用相互分离。`src/dsh-tokens.ts` 保存可读的 `LUCKY_TOKEN_MAP` 表（每行一个 `--lucky-*` token 及其默认的 `--dsw-*` / `--ds-*` 来源，按表面、文字、边框、状态、品牌、tooltip、滚动条、字体、动效、圆角/阴影、布局专用与静态调色板分组）。`tokenAliases()` 为别名行生成 `body { --lucky-X: var(--dsw-X) }`；对带有 Lucky 自有 `value` 的固定行，同时在 `body` 与 `body[data-ds-dark-theme]` 上声明 lucky token 并用它回馈 dsh token。`dshTokenSheets()` 按 dsh 的导入顺序（`base`、`corner-shape`、`design-platform`、`focus`、`onboarding`、`scrollbar`、`gradient-shadow-text`、`shiki` 以及任何新增表）从已安装的 `@deepseek-ai/dsh-client-ui-theme/lib/client.js` bundle 中读取各表文本，并用内联的 `OVERRIDES.scrollbar` 规则替换滚动条表；`tokenSheets()` 在其后追加 `tokenAliases()`。web 构建把 `tokenSheets().css` 前置到 `dsh-theme.css`，桌面外壳的 `tsdown` 产物则内联 `dshTokenSheets().css` 供托管的 dsh 页面使用。

`src/theme.ts` 以 `localStorage` 键 `dsh:theme-mode` 管理模式状态，通过 `prefers-color-scheme` 解析 `system`，每次发布时写入 dsh 的文档约定：切换 `body[data-ds-dark-theme]`，设置 `documentElement.style.colorScheme` 与 `html[data-ds-theme-source]`，并调用 `applyThemeTokenLayers(resolved)`。解析后的调色板变化时会清除内联 dsh token 覆写；`applyDshTokenOverrides()` 会丢弃 `data-ds-dark-theme` 标记与当前解析调色板不匹配的采样，再把其余属性内联写到 `body`。`initTheme()` 注册媒体查询与跨窗口 `storage` 监听器；`connectDshThemeBridge()` 在 `window.lucky.events` 的 `dsh:theme-tokens` 通道上只订阅一次；`applyDshTheme()` 应用已持久化属性并安装 `installIconFeedback()`。

`src/plugin.ts` 提供 `ctx.theme` 并以 fiber effect 持有 `initTheme()`，`src/tokens.ts` 把已注册的层按注册顺序渲染进当前解析模式下位于 `body` 的单个 `<style id="lucky-theme-tokens">` 块（移除某层会恢复默认表），`src/icon-feedback.ts` 在每个文档通过一个委托式 `pointerdown` 监听器对被按下的控件图标播放 320 ms 的弹簧缩放动效（Web Animations API，CSS 类回退，跳过禁用、`inert`、雪碧图与减弱动效场景），`src/dsh-theme.css` 包含面向 console/ask/approval/agents 文档的别名兼容间接层、body 重置与宠物/气泡窗口的透明背景，`src/system.css` 包含根布局与效果 token，如模糊、图表、气泡、toast、动效、圆角与回退字体栈。

| 文件 | 职责 |
|---|---|
| [`src/theme.ts`](src/theme.ts) | 模式状态、文档属性、覆写桥与 React 面 |
| [`src/tokens.ts`](src/tokens.ts) | 按注册顺序注入到 `body` 的分层 token 覆写 |
| [`src/plugin.ts`](src/plugin.ts) | 提供 `ctx.theme` 的 Cordis 客户端插件 |
| [`src/dsh-tokens.ts`](src/dsh-tokens.ts) | `LUCKY_TOKEN_MAP`、别名表生成与 dsh 表提取 |
| [`src/dsh-theme.css`](src/dsh-theme.css) / [`src/system.css`](src/system.css) | 窗口 token CSS、兼容间接层、布局与效果 token |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-primitives 包](../ui-primitives/README.zh.md) —— 消费 `--lucky-*` token 的组件与 CSS。
- [theme-sync 包](../theme-sync/README.zh.md) —— 把后端主题偏好绑定到本运行时的内置插件。
- [ui-window 包](../ui-window/README.zh.md) —— 加载这些样式表的共享窗口框架与控制台样式。

-----

<a id="model-experience"></a>
## 模型体验

无，本包不贡献模型上下文。

#### KV 缓存影响

无；主题样式与 token 层只影响渲染，从不影响模型请求或已缓存前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明何时需要特别留意本包。它们是当前约束，不是待办事项清单。

- 偏好存放在 `localStorage` 的 `dsh:theme-mode` 键中；各窗口通过 `storage` 事件保持一致，无法读取存储的窗口会回退到 `system`。
- 社区主题覆写只能经由桌面主进程从 agents 窗口的 dsh 页面采样到达 Lucky 窗口；深色标记与当前解析调色板不匹配的采样会被丢弃，且覆写以内联方式写在 `body` 上。
- token 名称不做校验：拼错的 `--lucky-*` 名称解析为空并渲染为无样式；console、ask、approval 与 agents 文档仍保留旧的兼容间接层（`--ink-*`、`--font-*`、`--t-*`、`--ease-out`）。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
