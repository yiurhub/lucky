---
description: "语音识别域地图：把 PCM 转成文本的离线 sherpa-onnx 识别器，服务桌面端听写与后端入站语音消息。"
kind: "package-group"
---

# stt/ —— 语音识别域

[English](README.md) | 中文

## 概述

STT 域把 16 kHz 单声道 PCM 离线转成文本，不经过云端、不需要 API key。它把 sherpa-onnx 模型缓存在 `~/.lucky/voice-models/`，首次使用时下载，用流式 Zipformer（实时片段）或 Whisper 模型（一次批量）解码——两棵树是同一个识别器，因为桌面端的听写与后端的入站语音消息就是同一份实现。它只做识别：麦克风采集、播放和模型目录都在别处。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 作用 | ctx key |
|---|---|---|
| [`stt/`](stt/README.md) | sherpa-onnx 模型目录之上的模型层（`listVoiceModels`、`downloadVoiceModel`、`removeVoiceModel`、暂停/取消）、流式会话（`startVoice`/`feedVoice`/`stopVoice`）与一次性的 `transcribePcm`，全部通过 `VoiceSink` 汇报 | —（普通模块：`@lucky/stt`） |

本域没有包注册 Cordis 服务：它是按名导入的工作区模块。没有任何初始化函数需要调用——识别器在第一次听写或转写时才惰性加载，因为其背后的原生插件绝不能在从不做识别的进程里被加载。

-----

<a id="related-documentation"></a>
## 相关文档

- [STT 包参考](stt/README.md)——sink 契约、两个识别器与下载状态机的完整说明。
- [`client/contracts/src/app-config.ts`](../client/contracts/src/app-config.ts)——`VOICE_MODELS` / `resolveVoiceModel` / `hfMirrorUrl`：本域读取而从不复制的目录与镜像规则。
- [`apps/desktop/src/stt.ts`](../../apps/desktop/src/stt.ts)——Electron 那一半：main.ts 注册的面向 IPC 的流程，以及 `WebContents` → `VoiceSink` 适配器。
- [`client/ui-settings/src/general/voice-model-row.tsx`](../client/ui-settings/src/general/voice-model-row.tsx)——通过同一套 IPC 下载、暂停与删除模型的设置面板。
- [`tts/`](../tts/README.md)——语音面的另一半：本域负责听，它负责用语音回答。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

这份开发备注是维护者的工作上下文，明确不具权威性——已发布的行为与限制以上面各节和代码为准。

- 本域之所以存在，是因为识别器要服务两棵树：桌面端主进程最先拥有它，而后端的入站语音路径需要同一个，而不是第二个。保持单一实现——新的消费者调用 `transcribePcm`，而不是长出自己的一套解码。
- 模型存储是进程全局的（`~/.lucky/voice-models/<id>/`）：一个模型下载一次、被所有消费者读取，所以这里没有任何按会话隔离的东西。

</details>
