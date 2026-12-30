---
description: "lucky 听写与入站语音消息背后的语音识别提供层：插件注册、模型选择与会话路由。"
kind: "package-reference"
---

# @lucky/stt

[English](README.md) | 中文

## 概述

`@lucky/stt` 是 Cordis 服务 `ctx.stt`，即 lucky 的统一语音识别提供层。它把听写（`startVoice` / `feedVoice` / `stopVoice`）、模型管理（`listVoiceModels`、`downloadVoiceModel`、`removeVoiceModel`、暂停/取消）和一次性转写（`transcribePcm`）路由到已注册的 STT 提供插件，选择依据是 `config.json` 的 `defaults.stt` 配置或调用方指定的模型 id。它不包含识别器与模型目录；默认提供方——离线 sherpa-onnx（流式 Zipformer 与 Whisper 模型）——位于插件 `@lucky/stt-default`。核心仅依赖 Node、与 Electron 无关：后端把默认导出的 `SttService` 与 `@lucky/stt-default` 挂载为 `lucky-stt` / `lucky-stt-default` 行；桌面主进程没有 dsh 宿主树，因此自行挂载一个包含同一服务与插件的最小 Cordis `Context`。本包只做识别：不采集音频、不拥有麦克风、没有语音活动检测、不负责朗读。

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

### Sink

每次运行通过 `VoiceSink` 汇报：每个事件一次调用，通道名就是桌面渲染进程的 IPC 通道名。

```ts
type VoiceChannel = 'voice:status' | 'voice:listening' | 'voice:transcript' | 'voice:download-done'
type VoiceSink = (channel: VoiceChannel, payload?: unknown) => void
```

抛出异常的 sink（窗口已销毁）由提供方吞掉：消失的消费者不能破坏一次运行。`VoiceStatus` 为 `{ phase, progress?, message?, modelId? }`，`StatusPhase` 是 `'downloading' | 'paused' | 'loading' | 'ready' | 'error'`；其余通道携带各自显而易见的载荷（布尔 listening、`{ text, isFinal }`、`{ modelId }`）。

### 提供方注册

提供插件实现 `STTProvider`，声明 `inject = ['stt']`，并通过 `ctx.effect(() => ctx.stt.register(provider))` 注册。契约包含：

- `id`、可选 `displayName`
- `modelIds()`——按选择器顺序返回提供的 id，第一个是提供方默认
- `listModels()` → `{ id, label, displayLabel, sizeBytes, downloaded, default? }` 行
- 可选 `downloadModel(sink, modelId)`、`removeModel(modelId)`、`pauseDownload(modelId)`（同步布尔）、`cancelDownload(modelId)`（异步布尔）、`supported()`
- `start(sink, { modelId? })`、`feed(buf)`、`stop(sink)`、`transcribe(pcm, { modelId?, sink? })`

### 路由与配置

| 位置 | 作用 |
|---|---|
| `~/.lucky/config.json` → `defaults.stt.provider` | 调用方未指定时使用的提供插件 id；未注册的 id 直接报错 |
| `~/.lucky/config.json` → `defaults.stt.modelId` | 调用方未指定时使用的模型 id |
| 调用方 `modelId` | 路由到 `modelIds()` 包含它的已注册提供方；都不包含时交给所选/默认提供方 |
| 以上都未指定 | 第一个注册的提供方及其默认模型 |

桌面听写传递桌面设置里的模型 id（`voiceInput.modelId`，空值即提供方默认）。网关的 `transcribePcm` 调用使用 `defaults.stt` 或已注册默认提供方。

### 服务调用（`ctx.stt`）

- **`startVoice(sink, opts)`**——开始听写；先拆掉已有会话或在途启动。`feedVoice(buf)` 把一个 16 kHz 单声道 16 位 PCM 缓冲区转发给活动提供方会话。`stopVoice(sink)` 结束并发出最终文本。同一时间只有一个听写会话。
- **`transcribePcm(pcm, opts?)`**——内存中的一整段 16 kHz 单声道 s16le 音频，输出修剪后的文本；不触碰活动听写会话。
- **`listVoiceModels()`**——聚合所有已注册提供方的行；某个提供方失败时记录日志且不贡献行。
- **`downloadVoiceModel(sink, modelId)` / `removeVoiceModel(modelId)`**——路由到提供该模型的提供方；未知模型落到默认提供方，由其契约决定（默认插件拒绝删除未知 id）。
- **`pauseVoiceDownload(modelId)` / `cancelVoiceDownload(modelId)`**——路由到所属提供方；没有下载或提供方不支持下载时返回 `false`。
- **`supported()`**——所选提供方能否在本机运行。

### 可观测的成功与失败

缺少提供插件时调用以 `No STT provider is registered` 或 `STT provider "<id>" is not registered` 失败；提供方层的下载、解码与平台错误原样向上传播。所有状态/文本/下载事件都经调用方 sink 传递。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

`SttService extends Service`（来自 `@deepseek-ai/cordis`），以 `stt` 注册自身；提供方注册、活动会话与启动序号都是属于 Cordis 树生命周期的实例状态。服务增强 `Context.stt` 与 `AgentContext.stt`。重复的提供方 id 会报错，每个注册 disposer 只移除对应提供方，并清理它拥有的会话。

每个进程持有自己的 Cordis 服务实例：后端 lucky bundle 挂载 `lucky-stt`（`@lucky/stt`）与 `lucky-stt-default`（`@lucky/stt-default`）；`apps/desktop/src/stt.ts` 创建一个最小 Cordis `Context`，先挂载 `SttService`，再挂载同一个默认提供插件。所有识别器、模型缓存与下载都在该插件中。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | Sink/提供方契约、`SttService` Cordis 服务（`ctx.stt`）、路由与会话控制 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [默认 STT 插件](../../plugin/stt-default/README.zh.md)——sherpa-onnx 识别器、模型目录、下载与镜像规则。
- [STT 域](../README.zh.md)
- [`apps/desktop/src/stt.ts`](../../../apps/desktop/src/stt.ts)——Electron IPC 到 sink 的适配器与默认提供方直接注册。
- [`client/ui-settings-general/src/general/voice-model-row.tsx`](../../client/ui-settings-general/src/general/voice-model-row.tsx)——经 `window.lucky.voice` 列出/下载模型的设置面板。
- [`gateway/src/transcribe.ts`](../../gateway/gateway/src/transcribe.ts)——经本接缝转写入站语音。
- [`tts/`](../../tts/tts/README.zh.md)——语音面的另一半。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词面。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **同一时间只有一个听写会话**——开始新会话会停止上一个。
- **模型 id 是路由键**——两个提供方声明同一模型 id 时归第一个注册方所有；用 `defaults.stt.provider` 消除歧义。
- **桌面外壳直接加载默认提供方**——它不运行 dsh 宿主/插件管理器，因此后端 profile 中安装的第三方 STT 插件对桌面听写不可达。
- **没有跨进程会话共享**——桌面听写与后端网关转写各自持有提供方状态。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

- 保持核心不含识别器/模型细节；新提供方是注册 `STTProvider` 的插件，不是这里的分支。
- 状态留在服务实例上——插件通过注入的 `stt` / `tts` Cordis 服务交互，绝不使用模块全局。
- sink 通道名是桌面渲染进程的 IPC 契约；改动它意味着两个进程一起改。
- 平台门槛属于提供方的 `supported()`（sherpa-onnx 需要 Windows/Linux x64）；不要在这里探测原生插件。

</details>
