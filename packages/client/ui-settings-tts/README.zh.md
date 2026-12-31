---
description: "控制台的语音页：选择流式播放解码器、管理 TTS 引擎与当前引擎，以及维护按服务商分组的音色库。"
kind: "package-reference"
---

# @lucky/ui-settings-tts

[English](README.md) | 中文

## 概述

控制回复如何发声：选择流式播放的解码器，管理 TTS 引擎并选择当前引擎，以及维护按服务商分组的音色库。引擎就是已配置服务商中 `input:['tts']` 的模型；可以切换或删除当前引擎，并新增、编辑、删除和选择引擎说话的当前音色。FFmpeg 在解码器卡片中按需下载。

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

本页注册为控制台的 `tts` 页面（`order: 90`，图标 `nav-tts`），只在控制台窗口挂载。解码器与引擎卡片在糖果色音色卡片网格旁形成一组冷色调 studio rack：同样的 10px 间距、14px 圆角与弹性抬升，但有自己的模块结构——带状态 LED 的色相图标槽、等宽引擎 ID 与一行元信息（流式形态加 URL 主机，或整段播放）；服务商用图标而不是重复文字，当前项用勾选圆片而不是额外文案。解码器卡片提供 JS/WASM 与 FFmpeg；未安装时选择 FFmpeg 会启动后端下载而不是切换，等后端宣布安装完成后卡片状态才更新。引擎的切换与删除按钮在悬停时显现，删除当前引擎时后端会自动回退到 primary。音色库用服务商胶囊筛出至少有一个 TTS 引擎的服务商，音色卡片显示名称、ID 与描述，带删除与设为当前音色操作（作用于当前引擎所属服务商）；点击卡片可编辑。添加音色时先选服务商通道，必填 ID 与显示名称，并实时预览卡片。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`tts-panel.tsx` 在挂载、通过 `useRefreshOnActivate` 激活以及手动刷新时读取 `tts.engines`、`tts.voices` 与 `tts.decoders`，并订阅事件 socket：`gateway.ready` 重新同步解码器行，`tts.decoders-changed` 重新同步并在 FFmpeg 安装失败时弹 toast。解码器选择调用 `setTtsDecoder`，FFmpeg 不可用时则调用 `installFfmpeg`；引擎切换与音色选择调用 `updateTtsEngine`（带 `setActive: true` 或 `voice`），删除调用 `deleteTtsEngine`，音色新增/编辑/删除走 TTS 音色 API，该 API 会返回服务商更新后的音色列表，因此音色库无需重新读取即可更新。`tts/voice-registry.tsx` 从引擎的 `providerId` 推导服务商胶囊（因此 `edge` 这类内置引擎也有通道），并点亮当前引擎正在使用的音色（显式 `voice` 或列表首项）。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 控制台页面注册（`tts`，顺序 90） |
| [`src/tts-panel.tsx`](src/tts-panel.tsx) | 解码器与引擎机架卡片、音色区接线、事件 socket |
| [`src/tts/voice-registry.tsx`](src/tts/voice-registry.tsx) | 按服务商筛选的音色卡片、添加/编辑音色弹窗 |
| [`src/tts/locales.ts`](src/tts/locales.ts) | `tts` 命名空间文案（中/英） |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md) —— 本页挂载所用的控制台页面注册表。
- [@lucky/tts](../../tts/tts/README.zh.md) —— `tts` 服务接缝与引擎解析。
- [@lucky/tts-default](../../tts/tts-default/README.zh.md) —— 默认的 Edge 与通用 HTTP TTS 提供方插件。
- [@lucky/ui-settings-providers](../ui-settings-providers/README.zh.md) —— 在服务商上添加 TTS 模型及其请求体模板的地方。

-----

<a id="model-experience"></a>
## 模型体验

间接相关：当前引擎及为其选择的音色决定回复如何发声，角色的自有引擎与音色会覆盖它们；本页改变的是语音合成路由，不是模型提示词文本。

#### KV Cache 影响

无——解码器、引擎与音色变化只影响播放与合成，不改动提示词前缀及其缓存。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 本页不能创建引擎：引擎是加在服务商上的 `input:['tts']` 模型，需要在模型页添加，因此空引擎列表无法在这里补齐。
- 音色库只提供当前至少有一个 TTS 引擎的服务商；删除某服务商最后一个引擎会移除其通道胶囊。
- 在下载完成前选择 FFmpeg 不会切换解码器；下载在后端运行，完成后该行才更新。
- 音色库保存在 `~/.lucky/config.json` 的 `defaults.tts.voices`；删除当前引擎时回退到后端的 primary，而不是在这里另选引擎。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
