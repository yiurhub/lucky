---
description: "读取当前 dsh profile 里的 lucky-agent 插件，并在 npm 上搜索 lucky-agent 标签。"
kind: "package-reference"
---

# @lucky/plugin-manager

[English](README.md) | 中文

## 概要

从当前 dsh profile（浏览器 web head 用 `$DSH_HOME/profiles/web`，桌面壳用 `$DSH_HOME/profiles/desktop`）里读取 lucky 插件。lucky 插件就是普通 profile 包，声明 lucky 声明面（带 `exports["./client"]` 的 `lucky.client`、Node 宿主入口，或 `dsh.bundle.patch` 宿主面）；`lucky-agent` 关键词只是 npm 搜索通道。安装、卸载、更新和 bundle 选中都归 dsh 自己的 `PluginManager`；本包只负责为控制台解析 lucky 声明面、搜索 npm。

## 使用

`listPlugins()` 读取当前 profile 清单，把每个 lucky 依赖解析成浏览器入口、宿主入口和 bundle patch，并报告其 bundle 是否在 `dsh.profile.bundles` 中被选中。`pluginRootPath()` 返回当前 profile 目录。`searchPlugins(query)` 在 npm registry 搜索 `lucky-agent`。`clientPluginGraph()` 发布浏览器插件图（`{ rev, plugins }`，每行带 `id`、带版本号的 `url` 与来自 `artifactRevision()` 的 dsh 产物 `rev`——mtime/ctime/size 哈希）；`bundleUrl(id, rev)` 生成该带版本号的 URL。

`packages/api/server/src/rpc/core.ts` 用本包提供 `plugins.list` / `plugins.search`，并把 dsh 形态的 `pluginManager.*` RPC 转给 dsh 的 `PluginManager`。`isLuckyPluginManifest(value)` / `isLuckyPluginDir(dir)` / `isLuckyRegistryPlugin(name, version, registry)` 在安装时识别 lucky 插件（lucky 字段或 `lucky-agent` 关键字）：`pluginManager.inspect` 在安装前拒绝非 lucky 的 npm 与本地路径 spec，`installBundle` 校验 pnpm 装出的包（git/tarball）并在不是 lucky 插件时移除。`readBuiltinReadme(id, language)` 返回内置包对应语言的 README（去 BOM 与 front matter，限量），作为插件页详情文档的 dsh `BundleDetail` markdown。

## 实现

profile 布局、bundle 选中和包安装都沿用 dsh（`readProfileManifest` / `writeProfileManifest`、`dsh.profile.bundles`、`dsh.bundle.patch`）。`file:`/`link:` 依赖从 profile 根解析，其余依赖从 profile 的 `node_modules` 解析。
