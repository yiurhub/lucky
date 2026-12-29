---
description: "托盘弹窗窗口：桌面托盘右键菜单，由窗口插件与宿主插件注册的行构建。"
kind: "package-reference"
---

# @lucky/ui-window-tray

[English](README.md) | 中文

## Summary

托盘弹窗窗口，作为 client 插件贡献。它渲染窗口插件通过 `ctx.trayItems`
注册的菜单行，并合并宿主插件 `tray.menu` RPC 返回的行。每行支持
`{ icon（组件或节点）, label, group, order, type, checked, enabled, visible,
danger, panel, run, keepOpen }`；`panel` 是二级面板组件，渲染在一级菜单左侧、
与一级菜单等高。`ctx.trayMenuConfig` 可设置固定 `width` 或 `scale`（不设即按
内容自适应）。样式全部读取共享 `--lucky-alias-*` token，跟随全局主题。
