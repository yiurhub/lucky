---
description: "lucky 内置 STT 提供插件 —— 在 @lucky/stt 接缝上注册离线 sherpa-onnx 识别器、流式/Whisper 模型目录与下载。"
kind: "package-reference"
---

# @lucky/stt-default

[English](README.md) | 中文

## 概述

这是 lucky 的内置 STT 提供插件（位于 `packages/stt/stt-default`）。`@lucky/stt` 只提供接缝：插件注册表、配置/模型路由、会话控制与模型管理分派，不带识别器与模型目录。本插件声明 `inject = ['stt']`，在 `ctx.effect` 中向 `ctx.stt` 注册默认提供方：离线 sherpa-onnx 提供方 `sherpa-onnx`，包含两类识别器——为中英实时输出片段输出的流式 Zipformer transducer，以及覆盖 90+ 语言的 Whisper tiny/base/small 批量模型。没有 dsh 宿主的桌面主进程在自己的小型 Cordis context 中挂载同一服务与插件。移除本插件后，服务将没有默认识别器，直到另一个 STT 插件注册。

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

后端 bundle 把 `@lucky/stt` 挂载为 `lucky-stt` 服务行、把本插件挂载为 `lucky-stt-default` 行；`apps/desktop/src/stt.ts` 在 Electron 主进程的最小 Cordis `Context` 中挂载 `SttService` 与本插件。原生 sherpa-onnx 加载是惰性的，并由 `supported()`（Windows/Linux x64）把关，因此进程只在真正识别语音时才加载该插件。

### 提供方行为

- **模型** —— `src/catalog.ts` 中的 `STT_MODELS`：`sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20`（默认）与 `sherpa-onnx-whisper-{tiny,base,small}`。文件缓存在 `~/.lucky/voice-models/<id>/`；下载通过 `.part` + HTTP Range 续传，支持暂停/取消，失败文件经 `LUCKY_HF_MIRROR`（默认 `hf-mirror.com`；空值禁用）重试一次。进度与状态经调用方 `VoiceSink` 以 `voice:status` 发送；`downloadVoiceModel` 失败时以友好的网络错误 reject，而非发出错误状态。
- **听写** —— `startVoice(sink, { modelId? })` 检查/加载模型并武装会话，发出 `voice:listening` 与 `voice:status`；`feedVoice(buf)` 接收 16 kHz 单声道 16 位 PCM（流式增量解码并最多每 100 ms 发出片段 `voice:transcript`；Whisper 累积）；`stopVoice(sink)` 刷出最终文本。
- **一次性转写** —— `transcribePcm(pcm, { modelId?, sink? })` 复用缓存识别器，确保模型在磁盘上（需要时下载），并在不触碰活动听写会话的情况下解码整段音频。后端网关经 `@lucky/stt` 使用它。
- **管理** —— `listModels()`、`removeModel(modelId)`（未知 id 抛 `unknown voice model`；删除同时丢弃缓存识别器）、`pauseDownload`、`cancelDownload`。

网关转写可通过 `config.json` → `defaults.stt` 切换模型/提供方；桌面听写使用 `voiceInput.modelId`（空值选中提供方默认）。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节说明模型与识别器如何管理；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

- **一份目录，直接文件。** `src/catalog.ts` 列出每个模型的原始文件及其 Hugging Face URL（不做压缩包解压）；`STT_MODELS` 的第一项就是默认模型。
- **原生插件按需加载。** `supported()` 以 Windows/Linux x64 把关，`sherpa-onnx-node` 只在该检查之后经变量 specifier 惰性导入，因此不支持的平台或空闲进程永不加载原生库。
- **下载可续传、可走镜像。** 文件经 `.part` 与 HTTP Range 续传流入 `~/.lucky/voice-models/<id>/`；失败文件经 Hugging Face 镜像主机重试一次，暂停/取消状态按模型记录。
- **识别器按模型缓存。** `recognizerCache` / `recognizerLoading` 每个模型 id 保留一个已加载识别器；删除模型会丢掉它的缓存项。
- **进度走调用方 sink。** 所有状态与转写事件都经调用方传入的 `VoiceSink`，以 `voice:status`、`voice:listening` 与 `voice:transcript` 帧发送。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口与提供方导出 |
| [`src/catalog.ts`](src/catalog.ts) | 模型规格与 Hugging Face 镜像辅助 |
| [`src/sherpa.ts`](src/sherpa.ts) | sherpa 识别器、模型下载与提供方对象（测试在 `tests/index.spec.ts`、`tests/voice-model-remove.spec.ts`） |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`@lucky/stt`](../../stt/stt/README.zh.md) —— `stt` Cordis 服务、提供方注册 API 与路由。
- [`@lucky/home-paths`](../../util/home-paths/README.zh.md) —— `voice-models/` 所在的 `~/.lucky` 目录如何解析。
- [`@lucky/util-core`](../../util/core/README.zh.md) —— 提供方使用的日志器。
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) —— `lucky-stt` 与 `lucky-stt-default` 两行。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包不贡献提示词段、工具定义或任何其他模型可见文本。

#### KV Cache 影响

无；本包从不改动模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **原生插件只在 Windows/Linux x64 上运行** —— `supported()` 拒绝其他平台，那里永不导入 `sherpa-onnx-node`；桌面端据此把关听写。
- **模型从 Hugging Face 下载** —— 文件缓存在 `~/.lucky/voice-models/<id>/`；失败文件经 `LUCKY_HF_MIRROR`（默认 `hf-mirror.com`，空值禁用回退）重试一次，网络不可达时以友好消息让下载失败。
- **PCM 输入是固定的** —— `feedVoice` 接收 16 kHz 单声道 16 位 PCM；流式模型最多每 100 ms 发出片段转写，而 Whisper 在停止时一次性解码。
- **只有一个默认提供方** —— 本插件只注册 `sherpa-onnx`；其他 STT 提供方必须由另一个插件提供。
- **模型选择在配置里** —— 网关转写读 `config.json` → `defaults.stt`，桌面听写读 `voiceInput.modelId`；未知模型 id 抛 `unknown voice model`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

保持 `sherpa-onnx-node` 留在惰性变量 specifier 导入与 `supported()` 检查之后：静态导入会在模块求值时加载原生插件，让不支持的启动崩溃，而且该插件不带类型声明，字面量 specifier 会让编译器索要它们。`STT_MODELS` 是唯一目录 —— 第一项就是默认模型 —— 所有下载与识别器路径都由它派生。插件在 `ctx.effect` 中注册一个提供方（`sherpa-onnx`）；桌面自己的 Cordis context 挂载同一服务与插件。

</details>
