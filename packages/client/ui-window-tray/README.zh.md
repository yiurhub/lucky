---
description: "托盘弹窗窗口：桌面托盘右键菜单，由窗口插件与宿主插件注册的行构建。"
kind: "package-reference"
---

# @lucky/ui-window-tray

[English](README.md) | 中文

## Summary

托盘弹窗窗口，作为 client 插件贡献。任意 client 插件（不限于窗口插件）都可以通过
`ctx.trayItems` 注册菜单行；tray 文档只加载贡献到托盘窗口的内置插件，已安装插件
bundle 在首帧之后后台加载（不阻塞弹窗弹出），并合并宿主插件 `tray.menu` RPC 返回的行。渲染统一走
`@lucky/ui-primitives/menu.js` 的 `TrayMenu` 组件（基于 dsh 菜单原语）。每行支持
`{ icon（组件或节点）, label, group, order, type, checked, enabled, visible,
danger, panel, run, keepOpen }`；`panel` 是二级面板组件，渲染在一级菜单左侧、
与一级菜单等高。`ctx.trayMenuConfig` 可设置固定 `width` 或 `scale`（不设即按
内容自适应）。行上下文携带 `petVisible`、`isVisible(name)` 与 `petAvailable`
（由桌面壳提供，仅当当前会话绑定的角色能解析到已安装 Live2D 模型时为真），
因此没有模型可显示时宠物显示/隐藏行会隐藏。样式全部读取共享 `--lucky-alias-*`
token，跟随全局主题。
