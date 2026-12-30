---
description: "lucky 内置 STT 提供插件 —— 在 @lucky/stt 接缝上注册离线 sherpa-onnx 识别器、流式/Whisper 模型目录与下载。"
kind: "package-reference"
---

# @lucky/stt-default

[English](README.md) | 中文

## 概述

这是 lucky 的内置 STT 提供插件（位于 `packages/plugin/stt-default`）。`@lucky/stt` 只提供接缝：插件注册表、配置/模型路由、会话控制与模型管理分派，不带识别器与模型目录。本插件声明 `inject = ['stt']`，在 `ctx.effect` 中向 `ctx.stt` 注册默认提供方：离线 sherpa-onnx 提供方 `sherpa-onnx`，包含两类识别器——为中英实时输出片段输出的流式 Zipformer transducer，以及覆盖 90+ 语言的 Whisper tiny/base/small 批量模型。没有 dsh 宿主的桌面主进程在自己的小型 Cordis context 中挂载同一服务与插件。移除本插件后，服务将没有默认识别器，直到另一个 STT 插件注册。

## 使用本包

后端 bundle 把 `@lucky/stt` 挂载为 `lucky-stt` 服务行、把本插件挂载为 `lucky-stt-default` 行；`apps/desktop/src/stt.ts` 在 Electron 主进程的最小 Cordis `Context` 中挂载 `SttService` 与本插件。原生 sherpa-onnx 加载是惰性的，并由 `supported()`（Windows/Linux x64）把关，因此进程只在真正识别语音时才加载该插件。

### 提供方行为

- **模型** —— `src/catalog.ts` 中的 `STT_MODELS`：`sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20`（默认）与 `sherpa-onnx-whisper-{tiny,base,small}`。文件缓存在 `~/.lucky/voice-models/<id>/`；下载通过 `.part` + HTTP Range 续传，支持暂停/取消，失败文件经 `LUCKY_HF_MIRROR`（默认 `hf-mirror.com`；空值禁用）重试一次。进度与状态经调用方 `VoiceSink` 以 `voice:status` 发送；`downloadVoiceModel` 失败时以友好的网络错误 reject，而非发出错误状态。
- **听写** —— `startVoice(sink, { modelId? })` 检查/加载模型并武装会话，发出 `voice:listening` 与 `voice:status`；`feedVoice(buf)` 接收 16 kHz 单声道 16 位 PCM（流式增量解码并最多每 100 ms 发出片段 `voice:transcript`；Whisper 累积）；`stopVoice(sink)` 刷出最终文本。
- **一次性转写** —— `transcribePcm(pcm, { modelId?, sink? })` 复用缓存识别器，确保模型在磁盘上（需要时下载），并在不触碰活动听写会话的情况下解码整段音频。后端网关经 `@lucky/stt` 使用它。
- **管理** —— `listModels()`、`removeModel(modelId)`（未知 id 抛 `unknown voice model`；删除同时丢弃缓存识别器）、`pauseDownload`、`cancelDownload`。

网关转写可通过 `config.json` → `defaults.stt` 切换模型/提供方；桌面听写使用 `voiceInput.modelId`（空值选中提供方默认）。

## 延伸阅读

- `src/index.ts` —— 插件入口与提供方导出
- `src/catalog.ts` —— 模型规格与 Hugging Face 镜像辅助
- `src/sherpa.ts` —— sherpa 识别器、模型下载与提供方对象（测试在 `tests/index.spec.ts`、`tests/voice-model-remove.spec.ts`）
- `@lucky/stt` —— `stt` Cordis 服务、提供方注册 API 与路由
