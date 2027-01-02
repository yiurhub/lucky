---
description: "控制台的插件开发页：在设置框架内原生渲染由构建清单提供的 markdown 插件指南。"
kind: "package-reference"
---

# @lucky/ui-settings-docs

[English](README.md) | 中文

## 概述

插件开发页在 console 设置框架内原生渲染仓库的 markdown 插件指南。插件作者通过 dsh `MarkdownText` 获得侧边栏、搜索与文档正文布局，不启动独立文档服务，也不使用 iframe。页面固定在设置导航底部，位于“插件”页上方。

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

本包声明 `lucky.client.windows = ["console"]`，并向 `ctx.pages` 注册 `plugin-docs` 页面（图标 `nav-docs`，`placement: 'bottom'`，order 60）。选择“插件开发”后从应用同源加载 `/plugin-docs/manifest.json`，用 Lucky 基础控件与 dsh `MarkdownText` 渲染导航、搜索结果与 Markdown 页面。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 以懒加载注册页面并为 `src/docs-panel.tsx` 提供 `prefetch`。面板从同源读取 `scripts/build-docs.mjs` 根据 `docs/**/*.md` 与 `docs/site.json` 生成的 `plugin-docs/manifest.json`，本地筛选页面，并用 `MarkdownText` 渲染选中文档；内部绝对链接直接切换页面而不离开控制台。`src/docs-panel.module.css` 提供原生布局，`src/locales.ts` 提供页面、搜索与状态文案。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md)——本页注册进入的控制台页面注册表。
- [@lucky/client-runtime](../runtime/README.zh.md)——页面标签、搜索与状态使用的 i18n 消息辅助。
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

- 文档清单构建进 web dist；缺失时页面展示本地错误状态而不是文档内容。
- 跨页切换不会深链到文档内锚点；绝对页面链接打开目标页顶部。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
