---
description: "已提供客户端产物的热重载：lucky 插件图与 web 文档的 dsh client-hmr 设计浏览器半侧。"
kind: "package-reference"
---

# @lucky/client-plugins-hmr

[English](README.md) | 中文

## 概要

`@lucky/client-plugins-hmr` 是内置浏览器插件，加载进每个引导已安装 bundle 的窗口。它跟随后端的 `plugins:changed` 图事件与 `plugins:rebuilt` 帧（`{ id, rev }`，dsh client-hmr rebuilt 帧的形状）并委托给客户端插件内核：图变更按版本对账（未变化的条目保留运行中的 fiber，版本变化的只替换该条目，移除的插件 dispose），重建的插件 bundle 替换单个条目，重建的 `@lucky/web` 文档则整页 reload（内置插件编译进该构建）。

## 使用

无需配置：web 构建把它组合为内置插件（`lucky.client.platform = "web"`，全部窗口）。后端的客户端产物监视（`packages/api/server/src/web-build-watch.ts`）每 500 ms（打包态每小时）stat 轮询每个已安装插件 bundle 与构建文档，并在总线发出 rebuilt 帧；事件 socket 投递给每个窗口。每次 socket（重）连时浏览器按清单图重新对账，作为基线。

## 实现

- `plugins:changed` → `syncInstalledPlugins()`（dsh `ClientEntries.sync` 形态）：拉取 `/client-plugins/manifest.json`（每行带 `id`、带版本号的 `url`、`rev`），比较 `rev`，只替换变化的条目。
- `plugins:rebuilt` `{ id, rev }` → 插件行为 `reloadInstalledPlugin(id, rev)`（dsh `ClientEntries.reload` 形态）；`id` 为 `@lucky/web` 时 `window.location.reload()`。
- bundle 以带版本号的 URL 拉取并作为 Blob 模块加载；先取新脚本再拆旧 fiber，下载失败时原条目保持运行。
- 页面本地失败通过 `installedPluginState`（`{ syncing, failures }`，dsh `ClientEntryState` 形状）发布；单个插件失败不影响其它插件。

## 限制

- 版本来自文件系统元数据（mtime、ctime、size），三者都不变的内容修改无法识别。
- 文档重建会整页 reload；内置插件不在已安装插件图中，不是独立的 fiber。
