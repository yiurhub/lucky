# 什么是 lucky 插件

Lucky 有两套互不混用的插件体系。写扩展前先确认你要做哪一种。

| | lucky-agent 插件 | dsh 插件 |
|---|---|---|
| 识别标记 | 包声明的 lucky 面：`lucky.client`、host 入口、`dsh.bundle.patch` | `dsh` 字段 / dsh profile 的 bundle patch |
| 安装位置 | `$DSH_HOME/profiles/web（或 desktop）` | dsh 自己的 profile |
| npm 搜索 | `keywords` 含 `lucky-agent`（仅搜索渠道，不是识别条件） | dsh 自己的发现渠道 |
| 扩展对象 | Lucky 的窗口、页面、宿主服务、托盘 | dsh 的 Cordis 树 |
| 本文档 | 是 | 否，见 dsh 文档 |

> `plugins/lucky-*` 是 Lucky 仓库自带的 **dsh 插件**，不是 lucky-agent 插件；不要用本文档的清单去发布它们。

## Cordis 形态

一个 lucky-agent 插件就是一个 Cordis 模块：

```ts
export const name = 'my-plugin'
export const inject = ['tray'] // 可选：声明用到的宿主服务
export function apply(ctx: LuckyContext): void {
  ctx.effect(() => {
    // 注册资源；返回 disposer
    return () => { /* 清理 */ }
  })
}
```

- `apply` 只做注册，不启动常驻循环。
- 所有注册用 `ctx.effect` 托管；插件卸载、宿主树 reload、客户端热重载时自动回滚。
- 异步 `apply` 允许，但不要在 `apply` 里阻塞等待网络。
- 需要别的服务时用 `inject` 声明依赖，不要在模块顶层做副作用。

## 两张面孔

一个包可以同时提供：

- **client 面孔**：浏览器 bundle，提供 console 页面、OS 窗口、宠物 surface/action/tool、slot 组件。
- **host 面孔**：Node/Cordis 模块，跑在 backend 进程，直接访问 Cordis 宿主上下文：`ctx.tray`、`ctx.personas`、`ctx.adapters`、`ctx.luckyConfig` 与 dsh 服务（`ctx.tools`、`ctx.sessionConsole`……）。

client-only 插件不需要 bundle patch；**host 面孔必须声明 `dsh.bundle.patch`**，因为宿主树通过 bundle patch 组合。两者都有时，`dsh.profile.bundles` 会把包名加进宿主树，client 文件由 `/client-plugins/manifest.json` 发布。

## 能扩展什么

- Console 页面：`ctx.pages.register`
- 独立 OS 窗口：清单 `lucky.windows` + `ctx.windows.register`
- Live2D / 宠物窗口：`ctx.petSurfaces`、`ctx.petActions`、`ctx.petTools`，以及新的 `ctx.slots`
- 宿主服务：`ctx.tray`、`ctx.personas`、`ctx.adapters`、`ctx.luckyConfig`，以及 Cordis 自带的 `ctx.logger`、`ctx.on` 与 agent 服务树
- 托盘右键菜单：任意插件都可注册 —— client 插件用 `ctx.trayItems.register`（不要求提供窗口，`icon` 传组件、`panel` 传二级面板组件），host 插件用 `ctx.tray.register`；行/面板统一用 `@lucky/ui-primitives/menu.js` 菜单组件库
- 主题：使用 dsh 令牌；`ctx.theme` 读写亮/暗/跟随系统

## 不能扩展什么（当前）

- 不能给 console 增加新的设计令牌命名空间；只能使用已加载的 `--dsw-*` / `--ds-*` 令牌。
- 不能把客户端 bundle 做成多文件 ESM 或带 CSS 文件的构建；当前只加载一个自注册 JS 文件。
- 不能在客户端 bundle 里 `import '@lucky/ui-theme'` 或任意 `@lucky/*` 包；只有固定 require 表。
- 不能声明权限、沙箱或签名要求；插件默认拥有进程级能力。
- 不能新增 dsh 插件；dsh 扩展走 dsh 自己的 profile。

## 这是 dsh/Cordis 吗？

**核心是，UI 组合还不是 100% 的 dsh。**

沿用 dsh 的部分：Cordis Context/fiber/effect、Loader/Include/patch overlay、profile 布局、`lucky.client` ↔ `dsh.client` 的清单形状、插件管理器的安装来源语法（从 dsh 移植）、bundle patch 组合顺序。

Lucky 自己的部分：`ctx.pages`/`ctx.windows`/`ctx.pet*` 这几个注册表是 Lucky 的扩展点；`ctx.slots` 是新加的、目前只用于 Live2D 窗口内部；`ctx.tray`/`ctx.personas`/`ctx.adapters`/`ctx.luckyConfig` 与托盘 API 是 Lucky 产品面，dsh 没有等价物，直接挂在宿主 `ctx` 上。完整差异与成熟度见 [成熟度与缺口](/reference/maturity)。
