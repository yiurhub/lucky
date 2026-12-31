---
description: "宠物窗口的临时菜单飞窗，作为 client 插件贡献。"
kind: "package-reference"
---

# @lucky/ui-window-flyout

[English](README.md) | 中文

## 概述

`flyout` 窗口插件把宠物窗口的临时菜单面板（`personas`、`tts`、`models`）渲染在同一个无边框透明 OS 窗口里。所有种类共用一套基于 `@lucky/ui-primitives/menu.js`（`MenuPanel`、`MenuItem`、`MenuSeparator`）的 dsh 菜单组件与统一的尺寸、动效、交互规范。

## 统一飞窗规范

- **表面与尺寸** —— 同一个 dsh 菜单表面（`MenuSurface` 材质 + `--dsw-elevation-prominent` 阴影 + `--dsw-radius-lg`），卡片固定宽 240px，最大高度 320px 并在内部滚动，卡片内边距 4px，窗口透明留边 10px 用于展示阴影。三类飞窗使用同一外框。
- **行与排版** —— 行最小高度 34px、内边距 6px/8px、圆角 12px、字号/行高 13px/20px，悬停与焦点填充沿用 dsh 菜单 token；分组标题为 11px/15px 三级文字加等宽数字计数；空态与加载态行高一致，文案居中 13px/20px 三级色。TTS 控制行使用同一几何：弹性标签、32px 数值列和 104px 右对齐控件槽，复用 `Toggle` / `Slider` / `Skeleton` 原语。
- **位置与显示** —— 渲染层测量自身面板并经 `shell.flyout.resize()` 上报边框尺寸；主进程（`apps/desktop/src/flyout.ts`）在 `ready-to-show` 后按该尺寸显示窗口，以宠物窗口为中心对齐并限制在显示器工作区内；后续尺寸变化（骨架到加载完成）在同一窗口重新居中。同一时间只存在一个飞窗。
- **动效** —— 共用一次 160ms 淡入 + 4px 上移入场；菜单行与表情叠加按钮使用 120ms 颜色过渡和 0.985 按压反馈；`prefers-reduced-motion` 关闭入场与位移，只保留状态颜色变化。
- **交互** —— Escape 关闭；窗口失焦在焦点稳定窗口后关闭；方向键/Home/End 在菜单行之间移动，表单控件保留自身按键；角色选择会绑定并关闭飞窗；角色列表只展示有绑定（`live2d_model`）或按 id 匹配到已安装 Live2D 模型的角色（共用 `@lucky/live2d/persona-model.js` 谓词）；动作与表情行保持打开以支持连续播放，表情行额外提供右侧 `+` 叠加按钮。
- **数据通道** —— 窗口没有 `StoresProvider`。初始值与实时更新通过同源 `BroadcastChannel('lucky:flyout')` 传递；TTS 同时重读持久化设置并监听 `settings:updated`，角色/模型列表监听 `personas.changed` / `config.changed` / `live2d.changed`。

## 源码地图

| 文件 | 职责 |
|---|---|
| `src/client.tsx` | client 插件入口；在 `flyout` 文档中挂载 `FlyoutRoot` |
| `src/flyout.tsx` | 三个面板及共用的外壳、测量、键盘与控制行辅助组件 |
| `src/flyout.module.css` | 统一表面与动效规则 |

## 已知限制

- 内容按 CSS 像素测量并相对宠物窗口居中，不会锚定到打开它的具体动作栏图标。
- 角色与模型列表没有前缀搜索；超过最大高度 320px 时在面板内部滚动。
