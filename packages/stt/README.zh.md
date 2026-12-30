---
description: "语音识别域地图：STT 提供接缝与默认离线 sherpa-onnx 提供插件。"
kind: "package-group"
---

# stt/ —— 语音识别域

[English](README.md) | 中文

## 概述

STT 域通过已注册的语音识别提供插件把 16 kHz 单声道 PCM 转成文本。`@lucky/stt` 是 Cordis 服务 `ctx.stt`，即 lucky 的统一提供层：插件注册表、按配置/模型路由、活动听写会话控制与模型管理分派；它不自带识别器和模型目录。默认实现——离线 sherpa-onnx，流式 Zipformer 与 Whisper 模型缓存在 `~/.lucky/voice-models/`——位于 `packages/plugin/stt-default` 的 `@lucky/stt-default` 插件中，同时服务桌面听写与后端网关转写。其他 STT 插件声明 `inject = ['stt']`，在 `ctx.effect` 中向 `ctx.stt` 注册；桌面主进程在自己的小型 Cordis context 中挂载同一服务与插件。它只做识别：麦克风采集与播放在别处。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 作用 | ctx key |
|---|---|---|
| [`stt/`](stt/README.zh.md) | STT Cordis 服务：`STTProvider` 契约、提供方注册、按 `defaults.stt` / 模型 id 路由、听写会话分发与模型/转写调用 | `stt`（`SttService`，包默认导出；由 `lucky-stt` 行挂载） |
| [`@lucky/stt-default`](../../plugin/stt-default/README.zh.md) | 内置提供插件：离线 sherpa-onnx 识别器、模型目录、可续传下载与 Hugging Face 镜像回退 | `lucky-stt-default` 行（`inject: ['stt']`）；也由桌面主进程的 Cordis context 挂载 |

`@lucky/stt` 注册 `stt` Cordis 服务；`@lucky/stt-default` 是注入它的 Cordis 提供插件。提供方在首次使用时才惰性加载原生插件，因此从不做识别的进程不会加载它们。

-----

<a id="related-documentation"></a>
## 相关文档

- [STT 包参考](stt/README.zh.md)——sink 契约、提供方路由与公开调用。
- [默认 STT 插件](../../plugin/stt-default/README.zh.md)——sherpa-onnx 识别器、模型目录与下载。
- [`apps/desktop/src/stt.ts`](../../apps/desktop/src/stt.ts)——Electron IPC 到 sink 适配器与默认提供方直接注册。
- [`client/ui-settings-general/src/general/voice-model-row.tsx`](../../client/ui-settings-general/src/general/voice-model-row.tsx)——基于 `window.lucky.voice` 的设置面板。
- [`tts/`](../tts/README.zh.md)——语音面的另一半。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

`stt` Cordis 服务让消费者（桌面听写、网关入站语音）共享一套路由/配置表面，同时识别器实现保持为可替换插件。保持识别器/原生/模型细节在提供插件中、服务保持通用；默认插件拥有 sherpa-onnx 模型目录与下载状态机。

</details>
