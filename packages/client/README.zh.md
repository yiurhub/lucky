---
description: "客户端域索引：桌面外壳的主进程与 preload、以及 Web 应用各窗口共同遵守的形状 —— 按包传递，绝不让一棵树去引用另一棵树的源码。"
kind: "package-group"
---

# client/ — 桌面客户端的共享契约

[English](README.md) | 中文

## Summary

`apps/desktop` 是一个 Electron 外壳，内部有两个运行时上下文 —— 主进程与沙箱化的 preload —— 而它加载的浏览器窗口运行 Web 应用 `apps/web`，构成第三个：三者都无法互相导入源码，因为外壳由 `tsdown` 打成 node 产物，应用由自己的 vite 构建打成浏览器产物，preload 则跨越上下文隔离边界把两者连起来。因此它们必须达成一致的每一个值（窗口尺寸、IPC 信封形状、ask/approval 载荷、dsh host 状态）都放在这里，由各方各自声明依赖、按包名导入。本域承载这套契约面，以及各窗口构建所用的 UI 与运行时包。

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

本域大多数包是库——控件、store、对话面与 Live2D 运行时。client 插件包（`ui-theme`、`theme-sync`、`client-plugins-hmr`、`ui-settings-*`、`ui-window-*`）声明 `lucky.client`，并在 Web 应用启动的浏览器 Context 上注册自己的贡献；应用的 vite 构建读取这些清单形成组合。本域由该 vite 构建、以及 `apps/desktop` 面向主进程与 preload 的 `tsdown` 产物消费，而不是由 dsh 树消费。

| 包 | 作用 | ctx 键 |
|---|---|---|
| [`contracts/`](contracts/README.md) | 桌面客户端的共享形状 —— 窗口尺寸、IPC 信封、ask/approval/config schema 与 dsh host 状态通道 | — |
| [`runtime/`](runtime/README.md) | 各窗口的应用层 —— 后端 API 客户端、store、事件总线、TTS/语音与横切辅助 | — |
| [`ui-theme/`](ui-theme/README.md) | 每个窗口都加载的 dsh token 样式表，以及应用模式与 dsh 页面 token 覆写的运行时 | — |
| [`ui-primitives/`](ui-primitives/README.md) | 共用 UI 套件 —— 每个窗口都从它组合的控件、布局原语、浮层、窗口外框与图标集 | — |
| [`ui-components/`](ui-components/README.md) | 套件之上的组合组件 —— 模态外壳、toast 栈、宠物的动作面板、provider 图标与来源驱动的图标选择器 | — |
| [`chat/`](chat/README.md) | 宠物的对话面 —— 流式气泡、输入框及其触发，以及 SSE 回合客户端 | — |
| [`live2d-stage/`](live2d-stage/README.md) | 宠物的 Live2D 运行时 —— stage 控制器与挂载它的 React 绑定 | — |
| [`ui-settings/`](ui-settings/README.md) | 控制台共享的面板实现与页面注册表 | — |
| [`ui-settings-*/`](ui-settings-general/README.md) | 一页一个包，各自声明 `lucky.client` 并注册进 `ctx.pages` | — |
| [`ui-window/`](ui-window/README.md) | 窗口文档、共享窗口框、provider 与控制台样式表 | — |
| [`ui-window-*/`](ui-window-pet/README.md) | 一个窗口一个包，各自声明 `lucky.client` 并注册进 `ctx.windows` | — |
| [`theme-sync/`](theme-sync/README.md) | 主题偏好后端同步插件 | — |
| [`client-plugins-hmr/`](client-plugins-hmr/README.md) | 已安装插件热重载 | — |

-----

<a id="related-documentation"></a>
## Related documentation

- [Web 应用](../../apps/web/README.md) —— 在浏览器与外壳里渲染这些包的应用。
- [桌面应用](../../apps/desktop/README.md) —— 包在这个应用外面的外壳。
- [settings/ 家族](../settings/README.md) —— 这些包所再导出的 `Live2DConfig` / `McpServerSpec` 形状真正的归属地。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这个域存在的原因是打包边界，而不是某项能力：`apps/desktop/src` 与 `apps/web` 是两个独立的 TypeScript 程序，模块图互不相交，因此双方都需要的形状在哪一棵树内部都没有家。在此之前，这些形状位于 `apps/desktop/src/shared/`，渲染层通过别名引进去 —— 这正是 CLAUDE.md 明令禁止的跨树路径导入，并且在 preload 的模块格式（CJS）与包的格式（ESM）分道扬镳的那一刻静默失效。凡跨边界共享者，一律走这里的 `exports`。

</details>
