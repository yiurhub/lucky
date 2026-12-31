# 故障排查

## 插件不出现在列表

- `package.json` 是否含 `keywords: ["lucky-agent"]`？
- 是否有 client 入口、host 入口或 bundle patch 三者之一？
- 安装是否真的写入 `$DSH_HOME/profiles/web（或 desktop）/package.json` 的 dependencies？
- 查 backend 日志的 `plugin-manager` / `lucky-plugins` scope。

## `module "..." is not in the plugin module table`

安装 bundle 试图 require 固定表以外的模块。改法：

- 用 `import type` + 工厂内 `require` 只取那 7 个模块；
- 其余依赖打进 bundle（注意不要引入第二份 React）；
- CSS 用注入 `<style>`，不要 import `.css`。

## `client plugin has no apply()`

factory 返回的对象缺少 `apply`，或 client 文件是 `export default` 而不是 `__ModuleLoader__.load({ factory })`。

## Host 插件不生效

- host 入口是否在 `exports["."]` 或 `main`？
- 是否声明 `dsh.bundle.patch` 且文件存在？
- patch 的 `name` 是否能从 profile 根解析？
- 包是否在 `dsh.profile.bundles` 中？
- 看 `plugins:changed` / `plugins:rebuilt` 后是否对账；失败会进 `installedPluginState` 的 `failures` 列表。

## JSX 报 `React is not defined`

esbuild 使用了 automatic JSX，但 IIFE 顶层没有 React。改成 `--jsx=transform`，并在工厂内 `const React = require('react')`。

## 托盘项不出现

- 只有 host 插件能注册托盘；client 插件无效。
- handler/注册是否放在 `ctx.effect`？
- 桌面是否正常运行（托盘是 Electron 主进程能力，web 没有）。
- `tray.menu` RPC（`POST /api/tray/menu`）是否返回该项？

## 主题色不对

- 是否用了旧令牌？新插件用 `--lucky-alias-*` / `--dsw-alias-*`。
- 是否把令牌声明到 `html` 而不是 `body`？
- 暗色下是否检查了 `body[data-ds-dark-theme]` 的覆盖？

## pnpm 安装失败

- 绝对路径是否合法、目录是否可写？
- 是否命中 Windows 上 pnpm 12 的 staging bug？关闭文件监视、重试或使用干净安装。
- 构建脚本是否被 allowBuilds 拦截？先在插件页允许构建。
