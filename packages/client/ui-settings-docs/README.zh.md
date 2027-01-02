---
description: "控制台的插件开发页：在设置框架内嵌入由 docs/ 构建、由 /plugin-docs/ 提供的 VitePress 插件指南。"
kind: "package-reference"
---

# @lucky/ui-settings-docs

[English](README.md) | 中文

## 概述

插件开发页嵌入由仓库 `docs/` 目录构建、由 `/plugin-docs/` 提供的 VitePress 指南。插件作者在 console 设置框架内获得标准文档站布局——导航、侧边栏与搜索——无需单独运行文档服务。页面固定在设置导航底部，位于“插件”页上方。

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

本包声明 `lucky.client.windows = ["console"]`，并向 `ctx.pages` 注册 `plugin-docs` 页面（图标 `nav-docs`，`placement: 'bottom'`，order 60）。选择“插件开发”后渲染一个全高框架，其 `src` 为 `/plugin-docs/`；浏览、侧边栏链接与搜索全部在嵌入的文档站内完成。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 以懒加载注册页面并为 `src/docs-panel.tsx` 提供 `prefetch`。面板只是一个经 `src/docs-panel.module.css` 设定样式的 `<iframe src="/plugin-docs/">`；`src/locales.ts` 提供页面标签与 iframe 标题。文档站本身由 `scripts/build-docs.mjs` 生成：缺失时在 `docs/` 下安装 VitePress 依赖，运行文档构建，并把 `docs/.vitepress/dist` 复制到 `apps/web/public/plugin-docs`，因此后端与桌面外壳提供同一份 web 构建产物。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md)——本页注册进入的控制台页面注册表。
- [@lucky/client-runtime](../runtime/README.zh.md)——页面标签与标题使用的 i18n 消息辅助。
- [@lucky/ui-settings-plugins](../ui-settings-plugins/README.zh.md)——指南上方并作为其文档主题的“插件”控制台页。
- [@lucky/ui-window-console](../ui-window-console/README.zh.md)——承载设置导航的 console 外壳。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染控制台页面，不贡献模型上下文。

#### KV 缓存影响

不贡献模型上下文，因此对 KV 缓存没有影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 页面只是围绕 `/plugin-docs/` 的 iframe；当文档站没有构建进所服务的 web 产物时，框架会显示服务器的 404 响应而不是回退内容。
- 导航、搜索与文档站自身布局完全位于 iframe 内；控制台的语言切换与主题桥接不会传递进去。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
