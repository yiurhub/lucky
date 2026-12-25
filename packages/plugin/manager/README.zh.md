---
description: "读取当前 dsh profile 里的 lucky-agent 插件、在 npm 上搜索 lucky-agent 标签，并把旧 lucky 插件根迁移进 dsh profile。"
kind: "package-reference"
---

# @lucky/plugin-manager

[English](README.md) | 中文

## 概要

从当前 dsh profile（浏览器 web head 用 `$DSH_HOME/profiles/web`，桌面壳用 `$DSH_HOME/profiles/desktop`）里读取 lucky 插件。lucky 插件就是普通 profile 包，声明 lucky 声明面（带 `exports["./client"]` 的 `lucky.client`、Node 宿主入口，或 `dsh.bundle.patch` 宿主面）；`lucky-agent` 关键词只是 npm 搜索通道。安装、卸载、更新和 bundle 选中都归 dsh 自己的 `PluginManager`；本包只负责为控制台解析 lucky 声明面、搜索 npm，以及把旧版 lucky 插件根一次性并入 dsh profile。

## 使用

`listPlugins()` 读取当前 profile 清单，把每个 lucky 依赖解析成浏览器入口、宿主入口和 bundle patch，并报告其 bundle 是否在 `dsh.profile.bundles` 中被选中。`pluginRootPath()` 返回当前 profile 目录。`searchPlugins(query)` 在 npm registry 搜索 `lucky-agent`。`migrateLegacyLuckyProfile(targetDir)` 把已废弃的 `~/.lucky/profiles/{default,web,desktop}` 与 `~/.lucky/plugins` 根的依赖和 bundle 选中项并入 dsh profile，跑一次 pnpm，然后删除旧根。

`packages/api/server/src/rpc/core.ts` 的生命周期 RPC 处理器（`plugins.*`）直接调用 dsh 的 `PluginManager`。

## 实现

profile 布局、bundle 选中和包安装都沿用 dsh（`readProfileManifest` / `writeProfileManifest`、`dsh.profile.bundles`、`dsh.bundle.patch`）。`file:`/`link:` 依赖从 profile 根解析，其余依赖从 profile 的 `node_modules` 解析。
