---
description: "lucky 语音输出背后的文本转语音提供层：插件注册、JSON 引擎路由、音色解析与流式投递。"
kind: "package-reference"
---

# @lucky/tts

[English](README.md) | 中文

## 概述

`@lucky/tts` 是 Cordis 服务 `ctx.tts`，即 lucky 的统一 TTS 提供层。它从两处解析引擎——已注册提供插件发现的引擎，以及 `config.json` 中按 `provider` 路由的 JSON 描述符（`defaults.tts.engines`）——并以 `ReadableStream<Uint8Array>` 返回音频，保证合成流式、内存平稳。它还拥有"由谁来说"的唯一解析：某个 provider 提供哪些音色（用户自己的列表优先，否则用插件注册的内置表）、每个引擎自己用哪个音色，以及一次合成最终用哪个音色（人设卡 → 引擎 → provider 默认），并把聊天 markdown 剥成朗读稿。内置的 Edge 与通用 HTTP 实现位于默认插件 `@lucky/tts-default`，不在本包中。本包只做合成：不负责播放、语音转文字与 Live2D 口型同步。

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

`ctx.tts`（`TtsService`，本包默认导出）是调用方与提供插件接触的表面：设置 UI 用 `listEngines()`，取音频用 `synthesize(engineId, data, signal)`，插件用 `register(provider)` / `registerVoices(providerId, voices)`。引擎 id 是描述符键——`edge`，或 provider 模型对应的 `"<providerId>/<modelId>"`——同时也是 `defaults.tts.primary` 写入的值。

### 挂载与配置

lucky bundle 把默认导出的 `TtsService` 挂载为 `lucky-tts` 行，在 Cordis 树上提供 `ctx.tts`。服务在构造时重建引擎并通过 `ctx.effect` 订阅配置与 provider 存储变更。引擎本身来自 TTS 提供插件：`@lucky/tts-default`（`lucky-tts-default` 行）声明 `inject = ['tts']`，调用 `ctx.effect(() => ctx.tts.register(...))` / `ctx.effect(() => ctx.tts.registerVoices(...))`；其他插件以同样方式注册自己的通道。

| 位置 | 作用 |
|---|---|
| `~/.lucky/config.json` → `defaults.tts.engines` | 引擎 id → `{ provider, displayName?, url?, options? }` JSON 描述符；`provider` 指定已注册的插件通道，`options` 归提供方所有。显式行覆盖同 id 的发现引擎 |
| `~/.lucky/config.json` → `defaults.tts.primary` | 角色未指定引擎时使用的当前引擎 id |
| `~/.lucky/config.json` → `defaults.tts.engineVoices` | 引擎 id → 角色未指定音色时该引擎使用的音色 |
| `~/.lucky/config.json` → `defaults.tts.voices` | provider id → 用户音色；缺失或为空时回退到插件注册的内置表 |
| `~/.lucky/config.json` → `defaults.tts.enginePresets` | 引擎 id → 请求体模板（默认 HTTP 通道；支持 `{{text}}` / `{{voice}}` / `{{speed}}` / `{{volume}}` / `{{pitch}}` / `{{model}}` 占位符） |
| `~/.lucky/config.json` → `defaults.tts.engineStreams` | 引擎 id → 投递模式（`pcm` 或 `transcode`）及 `rate` / `channels` |
| `~/.lucky/characters/<id>/persona.json` → `ttsEngine`、`ttsVoice` | 角色自己的引擎与音色；未注册的引擎回退到 `defaults.tts.primary` |
| Provider 存储中 `input` 含 `tts` 且带 `url` 的模型行 | 由默认 HTTP 提供方自动发现为 `"<providerId>/<modelId>"` 引擎 |

### 本包提供什么

- **契约。** `TTSEngine`（`id`、`displayName`、可选 `url` / `pcm`、`synthesize(data, signal) → Promise<ReadableStream<Uint8Array>>`）、`TTSRequest`、`TTSEngineSpec`、`TTSContext` 与 `TTSProvider`。
- **插件注册。** `ctx.tts.register(provider)` 注册带 `discover(context)`（隐式引擎描述符）与 `createEngine(spec, context)` 的通道，重复 id 报错，返回的 disposer 会重建注册表；`ctx.tts.registerVoices(providerId, voices)` 注册内置音色表（重复表报错）。插件注入 `tts` 服务并用 `ctx.effect` 托管这些调用。
- **注册表。** `ctx.tts.listEngines()` 返回 `{ id, displayName, providerId, modelId, url, voice?, preset?, stream?, rate?, channels? }`；`getEngine(id)`；`rebuild()`；`synthesize(engineId, data, signal)` 记录并重新抛出引擎失败，对未知 id 抛出 `Unknown TTS engine: <id>`。
- **音色接缝。** `@lucky/tts/voice.js` 导出 `prepareSpokenText(text)`（剥掉 markdown/think 块）；`ctx.tts.synthesizeVoice(text, sessionId, speed?)` 解析引擎与音色并返回 `Buffer`，失败或缺失时返回 `undefined`（绝不抛出）；`ctx.tts.engineForPersona(persona)` 选择角色卡上已注册的引擎或 `defaults.tts.primary`。
- **音色注册表。** `ctx.tts.customVoices(providerId)`、`voicesFor(providerId)`、`voicesAll()`、`engineVoice(engineId)` 与 `voiceFor(engineId, personaVoice?)` 实现人设卡 → 引擎 → provider 默认的优先级；`providerFromEngine(engineId)` 是纯 id 映射。
- **流式与解码器**（`@lucky/tts/pcm.js`、`@lucky/tts/decoders.js`）。`engineStream(engineId)` 解析配置的 PCM 格式；`pcmContentType`/`pcmStream` 声明并投递 `audio/pcm`（`pcm` 透传，其余经所选解码器转码）。`selectedDecoder`、`decoderStatus`、`decodeToPcm`、`installFfmpeg`、`ffmpegInstalling` 管理内置 wasm MP3 解码器与固定版本的 ffmpeg 安装；`ffmpegBinary()` 是全树唯一的 ffmpeg 解析器。
- **RPC 表面**（`api/rpc/media.ts`，命名空间 `tts`）。音色 CRUD、基于 provider 模型的引擎 CRUD、解码器选择安装，以及 `tts.synthesize`（解析人设音色/引擎，把提供方流排空为 `{ base64, contentType }`）。

### 可观测的成功与失败

`rebuild()` 先收集提供方发现的描述符，再覆盖显式 `defaults.tts.engines` 行，并逐个路由到其注册的 `provider`。描述符指向未注册 provider 或引擎构造失败时会记录错误/警告并跳过，随后对该引擎合成抛出 `Unknown TTS engine`。缺少 provider key 时抛出 `TTS <providerId>: provider apiKey 未配置 (请在 Providers 设置中配置该提供商的 API Key)`。非 2xx 响应、解码器失败与合成失败会记录日志并重新抛给调用方。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

`TtsService extends Service`（来自 `@deepseek-ai/cordis`），以 `tts` 注册自身；其提供方、音色与引擎表都是实例状态，随宿主树生命周期存在。服务通过模块增强声明 `Context.tts`（并为后端路由增强 `AgentContext.tts`）。`rebuild()` 从实时 provider 存储与 `defaults.tts` 配置派生全新引擎映射并整体替换，而非逐条修补。

提供方实现刻意留在核心之外：`@lucky/tts-default` 拥有 Edge 引擎（`node-edge-tts`）、通用 HTTP 引擎（Bearer POST、`{{name}}` 预设模板经共享的 `@lucky/util-core/template.js` 引擎渲染后原样发送、声明式 `response` 解码）以及 `edge` 内置音色表。本包保留所有提供方共享的部分：注册表与生命周期、路由、音色优先级、人设解析、PCM 投递与解码。

流式是契约而非请求选项：每个引擎都返回 `ReadableStream`。投递到"耳朵"（PCM/transcode）则是通过 `defaults.tts.engineStreams` 按引擎配置的独立运维选择。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 提供方/引擎契约、`TtsService` Cordis 服务（`ctx.tts`）、音色/引擎解析与合成 |
| [`src/voice.ts`](src/voice.ts) | `prepareSpokenText` |
| [`src/voices.ts`](src/voices.ts) | `Voice` 类型与 `providerFromEngine` |
| [`src/pcm.ts`](src/pcm.ts) | `engineStream`、`pcmContentType`、`pcmStream` |
| [`src/template.ts`](src/template.ts) | 为预设消费者转出共享模板引擎的有类型 JSON 替换 |
| [`src/decoders.ts`](src/decoders.ts) | wasm MP3 解码器、ffmpeg 解析/管道、固定校验和的安装器 |
| `@lucky/tts-default`（`packages/tts/tts-default`） | Edge 与通用 HTTP 提供通道及默认音色表 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [默认 TTS 插件](../tts-default/README.zh.md)——Edge/HTTP 通道与 JSON 请求/响应选项。
- [TTS 域](../README.zh.md)
- [`api/server/src/rpc/media.ts`](../../api/server/src/rpc/media.ts)——`tts.*` RPC 方法。
- [`providers/index.ts`](../../providers/providers/src/index.ts)——合并 provider 视图与密钥。
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts)——`defaults.tts` schema 与人设字段。
- [`client/runtime/src/apis/tts.ts`](../../client/runtime/src/apis/tts.ts)——客户端合成/API 类型。
- [`gateway/src/media.ts`](../../gateway/gateway/src/media.ts)——共用 ffmpeg 解析器的消费者。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词面。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **没有插件就没有引擎**——没有注册提供通道时注册表为空；禁用默认插件会移除 `edge` 与 HTTP 提供引擎，直到其他插件提供通道。
- **引擎 CRUD 基于 provider 模型**——`tts.createEngine` / `deleteEngine` / `updateEngine` 编辑 provider 的 TTS 模型行；`defaults.tts.engines` 中显式 JSON 引擎通过配置编辑。
- **角色卡比它指名的引擎活得久**——未注册的 `ttsEngine` 静默回退到 `defaults.tts.primary`；无效音色 id 在合成时失败。
- **内容类型回退**——没有 PCM/transcode 模式时，`tts.synthesize` 无论 provider 响应类型如何都标记 `audio/mpeg`。
- **没有重试、缓存或按引擎并发上限**——合成失败返回调用方；唯一的并发限制是进程级准入槽。
- **JSON 信封缓冲一次**——只有 `audio/*` 响应端到端流式。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

- 排查语音问题从合并 provider 视图、引擎描述符以及提供方插件是否注册了通道开始；`rebuild()` 会记录未知 provider/通道。
- 厂商特有的请求/响应形状属于 TTS 提供插件（默认 HTTP 插件的 `options` 与 preset），不属于 `TTSRequest` 或本接缝。
- 服务由宿主树的 `lucky-tts` 行挂载，而不是 HTTP 服务器；路由与网关读取 `ctx.tts`（或 `(await getAgentContext()).tts`），宿主树未就绪时失败。
- "用哪个音色"只走 `ctx.tts.voiceFor` / `ctx.tts.synthesizeVoice`，不要增加第三种答案。

</details>
