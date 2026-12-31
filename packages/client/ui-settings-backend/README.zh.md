---
description: "控制台的配置页：前端 Live2D 偏好的可编辑表单，以及后端 config.json 的只读结构化视图。"
kind: "package-reference"
---

# @lucky/ui-settings-backend

[English](README.md) | 中文

## 概述

配置页在同一面板中呈现 lucky 的两个配置来源，并用胶囊标签切换：前端 Live2D 与后端 Config。前端来源编辑客户端的 Live2D 偏好——窗口置顶、语音合成播放、语音输入、聊天输入框闲置延迟——并以只读方式显示服务地址。后端来源以只读结构化视图呈现 `~/.lucky/config.json`：默认 TTS 引擎、API 端口、Agent 引擎与会话到 persona 的绑定。两个来源都支持刷新、复制文件路径和导出 JSON。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本包声明 `lucky.client.windows = ["console"]`，并向 `ctx.pages` 注册 `backend` 页面（图标 `nav-backend`，order 125）；导航标签为“配置”。

- 头部包含来源切换、刷新（重新执行当前来源的加载）与导出 JSON（把已加载文档下载为 `lucky-live2d-config.json` 或 `lucky-backend-config.json`）。
- 路径 chip 显示当前文件并支持复制到剪贴板；两个来源都显示“实时”标签，且通过桌面或后端重载而非重试定时器更新。
- 前端行在改动时经 `updateSettings` 保存：外观（窗口置顶）、语音合成（启用、自动播放、语速 0.5–2、音量 0–1，失焦时钳制）、语音输入（启用、自动发送；热键与识别模型只读显示并提示前往“通用”）、输入（闲置延迟毫秒数，最小 1000）以及只读的服务地址。
- 后端行渲染 `defaults.tts.primary`、`api.port`、`agent.runtime`（未设置时显示为 `dsh`）以及每条会话 → persona 绑定；提示说明请直接编辑该文件并通过 mtime 自动重载。
- 后端读取状态为 0 时显示“无法连接后端”及解析出的后端地址；面板在 `gateway.ready` 与 `config.changed` 事件时重新探测。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 以懒加载注册页面。`src/backend-panel.tsx` 为每个来源维护独立的加载状态机（`loading` / `ok` / 带 HTTP 状态的 `error`），用 `getSettings()` 加载前端副本、用 `exportConfig()` 加载后端副本，订阅事件 socket（`sessionFilter: false`）上的 `gateway.ready` 与 `config.changed`，并在未要求减少动效时用 animejs 播放来源切换动效。`src/frontend-settings.tsx` 渲染可编辑表单并调用 `@lucky/client-runtime/stores/index.js` 的 `updateSettings`；`src/locales.ts` 保存双语文案，`src/backend-panel.module.css` 与 `src/frontend-settings.module.css` 提供作用域样式。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md)——控制台页面注册表与作用域样式辅助。
- [@lucky/ui-primitives](../ui-primitives/README.zh.md)——`Tabs`、`Toggle`、`TextInput`、`EmptyState` 与刷新按钮。
- [@lucky/client-runtime](../runtime/README.zh.md)——读写所用的设置 store 与配置 API 客户端。
- [@lucky/ui-settings-general](../ui-settings-general/README.zh.md)——编辑热键与离线语音模型的页面。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染控制台页面，不贡献模型上下文。

#### KV 缓存影响

不贡献模型上下文，因此对 KV 缓存没有影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 后端来源是只读视图：`config.json` 必须在磁盘上编辑，页面在后端重载并发出 `config.changed` 后才反映变更。
- 后端视图只渲染 `config.json` 的精选子集（TTS 默认引擎、API 端口、Agent 引擎、会话到 persona 的绑定）；其他分区只能在导出的 JSON 中看到。
- 前端来源的语音热键与识别模型为只读，需在“通用”页修改。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
