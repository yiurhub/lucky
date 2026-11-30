---
description: "lucky-agent 插件域：Lucky 自己的插件包，与 dsh 插件树彼此独立。"
kind: "package-group"
---

# plugin/ — Lucky 自己的插件包

[English](README.md) | 中文

## 概要

这里的包管理 `lucky-agent` 插件——扩展 Lucky 的窗口、页面、宠物表面和后端服务的包。它们不是 dsh 插件：dsh 插件声明 `dsh` 字段并组合 dsh 树；这些包声明 `lucky` 字段并安装在 `~/.lucky/profiles/default` 下。两套生态共享 Cordis 插件形态，但清单和包管理器从不混用。

## 包

| 包 | 职责 |
|---|---|
| [`manager/`](manager/README.md) | 在 pnpm 插件根里安装、卸载、更新、查版本和搜索 `lucky-agent` 包 |
| [`agent-sdk/`](agent-sdk/README.md) | 类型化作者契约：宿主服务与浏览器插件表面 |
| [`host/`](host/README.md) | 从默认 profile 启动宿主半边，并在安装/卸载/更新后重建 |
