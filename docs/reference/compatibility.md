# 兼容性

## 运行时

| 项 | 版本/说明 |
|---|---|
| Node.js | 22+（host / 开发） |
| Cordis | workspace catalog 中的 `@deepseek-ai/cordis`，与 dsh rc 线对齐 |
| React | 18.3.x（client require 表） |
| 浏览器 | 桌面 Electron 32 / Chromium 128；web 为现代 Chromium |
| 平台 | Windows-first；macOS/Linux 的桌面能力未做同等验证 |

## 包与 profile

- 插件管理器使用 **pnpm**；profile 的 `pnpm-workspace.yaml` 固定 `nodeLinker: hoisted`。
- 插件包可以是纯 ESM 或 CJS host；client 产物必须是单文件 IIFE/自注册脚本。
- 没有 `engines` 强制检查；请在自己的包中声明 Node/React 版本，并在 README 写测试矩阵。

## dsh 版本

Lucky 的 dsh 依赖固定在 server 的 rc 线（当前 0.2.2-rc.5）。`plugins/lucky-*` 的 dsh peer 范围也固定到该线，避免解析漂移。第三方插件不应依赖未发布的 dsh 版本。

## API 稳定性

- 包版本：`0.1.0`（未到 1.0）。
- 没有插件 API 版本字段；client bundle 直接使用当前 runtime。
- 升级 Lucky 后请重新构建并安装插件，先跑 smoke。
- host 产品服务（`ctx.tray`、`ctx.personas`、`ctx.adapters`、`ctx.luckyConfig`）的方法可能增加；减少/改签名属于 breaking，会在发布说明中标注。

## 卸载/回滚

- 插件管理器安装失败会回滚依赖与 bundles。
- 已安装插件的持久数据不会被删除；需要在插件自己的文档里说明清理方式。
