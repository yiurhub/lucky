---
description: "lucky-agent 插件域：Lucky 自己的插件包，与 dsh 插件树彼此独立。"
kind: "package-group"
---

# plugin/ — Lucky 自己的插件包

[English](README.md) | 中文

## 概要

这里的包管理 `lucky-agent` 插件——扩展 Lucky 的窗口、页面、宠物表面和后端服务的包。它们安装在当前 dsh profile（`$DSH_HOME/profiles/web` 或 `$DSH_HOME/profiles/desktop`，沿用 dsh 的 profile 形态），宿主半边是 dsh bundle patch（`dsh.bundle.patch`），浏览器半边是 `lucky.client`。安装、卸载、更新和 bundle 选中都走 dsh 的 `PluginManager`；本域负责读取 lucky 声明面、搜索 npm 以及迁移旧版 lucky profile 根。

## 包

| 包 | 职责 |
|---|---|
| [`manager/`](manager/README.md) | 从当前 dsh profile 读取 lucky 声明面、搜索 npm、迁移旧插件根 |
| [`agent-sdk/`](agent-sdk/README.md) | 类型化作者契约：宿主服务与浏览器插件表面 |
| [`host/`](host/README.zh.md) | 在 dsh 宿主树上提供 `ctx.lucky` 并桥接 plugin-manager 事件 |
| [`cc-switch/`](cc-switch/README.zh.md) | 内置 provider 来源插件：通过 `ctx.lucky.adapters` 注册 cc-switch 预置、目录行、图标与原生用量查询 |
| [`tts-default/`](tts-default/README.zh.md) | 内置 TTS 提供插件：注入 `tts`，在 `ctx.tts` 上注册 Edge 与通用 HTTP 通道及 Edge 音色表 |
| [`stt-default/`](stt-default/README.zh.md) | 内置 STT 提供插件：注入 `stt`，在 `ctx.stt` 上注册离线 sherpa-onnx 提供方、模型目录与下载 |
