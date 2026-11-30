---
description: "在 ~/.lucky/profiles/default 这个 pnpm 根里安装、卸载、更新和搜索 lucky-agent 插件包。"
kind: "package-reference"
---

# @lucky/plugin-manager

[English](README.md) | 中文

## 概要

管理 Lucky 自己的插件根：带 `lucky-agent` 标签、扩展 Lucky 窗口/页面/宠物表面的包。根目录是一个 pnpm 项目，所以安装、卸载、更新、lockfile 和传递依赖都遵循 pnpm 的版本模型——与 dsh 管理 profile 插件是同一套设计。没有 `lucky-agent` 关键词、没有 `./client` 导出、或 `lucky.client.platform` 不是 `"web"` 的包不是 Lucky 插件，安装时会被拒绝。

## 使用

`listPlugins()` 读取根清单，收编已经放在根下的本地包目录，并把每个依赖解析到它的浏览器入口。`installPlugin(spec)` 接受 dsh 的规格形式——registry 名/范围、绝对目录、git URL、tarball URL/HTTP——再校验标签后返回。`removePlugin(id)`、`updatePlugin(id?)`、`listVersions(id)` 和 `searchPlugins(query)` 补全生命周期。`packages/api/server/src/routes/core/plugins.ts` 里的路由暴露同一组函数。

## 实现

根清单是 `~/.lucky/profiles/default/package.json`。`file:`/`link:` 依赖从根解析，其余依赖从 `node_modules` 解析。命令经 shell 执行，因为 Windows 要通过 `pnpm.cmd` 找到 pnpm；每个参数都会转义，每个规格都会在进入 pnpm 前解析。安装时校验失败的包会用 `pnpm remove` 回滚。

## 已知限制

安装、卸载、更新是同步请求；控制台页面在调用结束后显示 pnpm 输出。后端发出 `plugins:changed` 后，打开的窗口会自动重载已安装插件。
