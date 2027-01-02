---
description: "共享窗口框、对话框外壳、provider 和控制台样式；每个窗口插件持有自己的文档。"
kind: "package-reference"
---

# @lucky/ui-window

[English](README.md) | 中文

## 概要

`@lucky/ui-window` 持有共享窗口框、对话框外壳、provider 和控制台样式表。它是库，不是插件——每个窗口包（`@lucky/ui-window-pet`、`@lucky/ui-window-console`……）声明 `lucky.client`，持有自己的 React 文档，并依据 `ctx.windowName` 注册自己的窗口。窗口的重文档由插件惰性加载，因此一个文档只下载它实际挂载的窗口。

## 使用

窗口插件导入文档并注册：

```tsx
const Settings = lazy(() => import('@lucky/ui-window/console.js').then(m => ({ default: m.Settings })))
ctx.windows.register('console', { render: () => <Suspense fallback={null}><Settings /></Suspense> })
```

`frame.js` 是已安装插件窗口得到的默认窗口框，标题栏显示窗口声明的标题（桌面壳经文档 URL 的 `?title=` 传入）。`window-boot.js` 从构建组合的插件行与 manifest 声明的 `shellWindows` 解析 Cordis 启动策略；`window-entry.js` 是 `main.tsx` 与 ask/approval/tray 入口共用的唯一文档启动路径（主题、标题、图标 sprite、插件内核与插件窗口兜底）。`style-console.css` 提供共享的窗口基础控件（表单字段、`Button`、`Toggle` 与 `Badge`），由 shell、控制台、ask、approval、flyout 和 agents 窗口加载；`style-console-panels.css` 提供由控制台窗口加载的面板布局样式。
