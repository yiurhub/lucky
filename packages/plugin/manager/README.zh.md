---
description: "在 ~/.lucky/profiles/default 这个 pnpm 根里安装、卸载、更新和搜索 lucky-agent 插件包。"
kind: "package-reference"
---

# @lucky/plugin-manager

[English](README.md) | 中文

## 概要

管理 Lucky 自己的插件根：扩展 Lucky 窗口/页面/宠物表面的包。根目录是一个 pnpm 项目，所以安装、卸载、更新、lockfile 和传递依赖都遵循 pnpm 的版本模型——与 dsh 管理 profile 插件是同一套设计。包按 lucky 声明面识别（`lucky.client.platform = "web"` 且有 `./client` 导出、Node host 入口、或 `lucky.bundle.patch`），就像 dsh 按 manifest 而不是标签识别 bundle；`lucky-agent` 关键词只用于 npm 搜索。

## 使用

`listPlugins()` 读取根清单，收编已经放在根下的本地包目录，并把每个依赖解析到浏览器入口、host 入口和 bundle patch（以及 bundle 是否被选中）。`inspectPlugin(spec)` 在安装前读取本地 manifest，或通过 profile 里的 `pnpm view` 查询 registry 名——dsh 的 inspect 形态。`installPlugin(spec, requestId?)` 接受 dsh 的规格形式——registry 名/范围、绝对目录、git URL、tarball URL/HTTP——通过 `plugin-manager:install-log` / `install-state` 流式输出 pnpm 运行，并在返回前校验 lucky 声明面。`setPluginEnabled(id, enabled)` 只改 `lucky.profile.bundles` 的选中状态，不动包。`removePlugin(id)`、`updatePlugin(id?)`、`listVersions(id)` 和 `searchPlugins(query)` 补全生命周期。`packages/api/server/src/routes/core/plugins.ts` 里的路由暴露同一组函数。

## 实现

根清单是 `~/.lucky/profiles/default/package.json`。`file:`/`link:` 依赖从根解析，其余依赖从 `node_modules` 解析。命令经 shell 执行，因为 Windows 要通过 `pnpm.cmd` 找到 pnpm；每个参数都会转义，每个规格都会在进入 pnpm 前解析。安装时校验失败的包会用 `pnpm remove` 回滚。

## 已知限制

安装、卸载、更新各是一次 HTTP 调用；安装通过事件 socket 流式输出 pnpm 日志与状态，卸载/更新返回捕获的输出。后端发出 `plugins:changed` 后，打开的窗口会自动重载已安装插件。
