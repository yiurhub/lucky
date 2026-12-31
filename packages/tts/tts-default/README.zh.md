---
description: "lucky 内置 TTS 提供插件 —— 在 @lucky/tts 提供接缝上注册 Edge 与通用 HTTP 通道及默认音色表。"
kind: "package-reference"
---

# @lucky/tts-default

[English](README.md) | 中文

## 概述

这是 lucky 的内置 TTS 提供插件（位于 `packages/tts/tts-default`）。`@lucky/tts` 只提供接缝：它从插件发现与 JSON 描述符解析引擎，拥有音色/人设解析与 PCM 投递，不带具体引擎。本插件提供默认实现：无需凭据的 Edge 通道（`edge`）、服务 provider TTS 模型行与显式描述符的通用 HTTP 通道（`http`），以及 `edge` 内置音色表。它声明 `inject = ['tts']`，在 `ctx.effect` 中向宿主的 `ctx.tts` 服务注册，卸载与 HMR 时自动撤回。移除本插件后，接缝将没有这些通道，直到另一个 TTS 插件注册。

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

lucky bundle 把 `@lucky/tts` 挂载为 `lucky-tts` 服务行（`ctx.tts`），把本插件挂载为 `lucky-tts-default` 行。其注册由 effect 托管，因此 dsh HMR 可以干净地注销并重新注册。

### 通道

- **`edge`** —— `EdgeTTSEngine` 使用 `node-edge-tts` 驱动的公开朗读端点（无需 API key），固定输出 24 kHz 48 kbit 单声道 MP3，从音色 id 推出 `lang`，并把 `speed` 换算为相对 SSML 速率。`defaults.tts.engines.<id>` 中 `{ "provider": "edge" }` 描述符按 id 创建一个引擎；默认配置自带 `edge`。
- **`http`** —— `GenericHttpTTSEngine` 以 `Authorization: Bearer <provider apiKey>` POST JSON。`discover(context)` 为每个 `input` 含 `tts` 且有 `url` 的 provider 模型贡献一个引擎（id 为 `"<providerId>/<modelId>"`）；显式描述符 `{ "provider": "http", "url": "...", "options": {...} }` 可路由额外引擎，按其引擎 id 的 `<providerId>/` 前缀从有效 provider 解析密钥。API key 每次合成时从 provider 存储读取，轮换密钥无需重建。

### JSON 选项（`defaults.tts.engines[id].options`）

| 选项 | 含义 |
|---|---|
| `preset` | 请求体模板（JSON 对象或数组）；覆盖 `defaults.tts.enginePresets[id]`。渲染结果就是精确的 JSON 请求体——不合并扁平字段，也不强制写入 `model`。占位符使用 `{{name}}`：`text`、`voice`、`model`，请求提供时还有 `speed` / `volume` / `pitch`；渲染走共享的 `@lucky/util-core/template.js` 引擎。整串占位符保留 JSON 类型；串内占位符字符串化；`\{{`、`\}}` 与 `\\` 转义字面量；变量缺失或占位符非法会明确报错。 |
| `response` | HTTP 响应的读取方式（默认 `{ "type": "audio" }`）：响应体字节原样透传。`{ "type": "json", "path": "data.audio", "encoding": "base64" \| "hex" }` 先缓冲 JSON，读取点路径处的字符串并解码。不再猜测 content-type 或信封结构。 |

### 音色表

`ctx.tts.registerVoices` 注册内置 `edge` 音色（晓晓 / 云希 / 云健 / 晓伊）。`defaults.tts.voices` 中用户音色会覆盖该 provider 的内置表；清空后恢复内置表。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节说明两个提供方如何接入接缝；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

- **接缝拥有解析，插件拥有引擎。** `@lucky/tts` 对已注册提供方调用 `discover` 与 `createEngine` 并路由请求；本插件只返回引擎对象，用音频流应答一次文本加选项的请求。
- **模板是数据，不是代码。** HTTP 引擎通过共享的 `@lucky/util-core/template.js` 引擎（`substituteTemplate`）渲染 JSON 请求体；`preset` 覆盖配置里的 `enginePresets[id]`，没有模板的引擎退回由请求变量组成的扁平 JSON 请求体。
- **每次合成读取密钥。** HTTP 引擎在每次调用时查有效 provider，因此轮换后的密钥对下一句朗读立即生效，无需重建。
- **注册归 effect。** `apply(ctx)` 把两个提供方注册与每张音色表都包在 `ctx.effect` 里，释放时会撤回。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口（`apply`、`name`、`inject`）与导出 |
| [`src/edge.ts`](src/edge.ts) | Edge 引擎与提供通道 |
| [`src/http.ts`](src/http.ts) | 通用 HTTP 引擎、预设模板渲染、声明式响应解码（测试在 `tests/tts-default.spec.ts`） |
| [`src/voices.ts`](src/voices.ts) | 内置音色表 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`@lucky/tts`](../../tts/tts/README.zh.md) —— `tts` Cordis 服务、提供方/音色注册 API、音色解析、PCM 投递与解码器。
- [`@lucky/providers`](../../providers/providers/README.zh.md) —— `discover` 与 HTTP 引擎读取密钥和模型 URL 的 provider 存储。
- [`@lucky/util-core`](../../util/core/README.zh.md) —— `preset` 渲染背后的共享模板引擎。
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) —— `lucky-tts` 与 `lucky-tts-default` 两行。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包不贡献提示词段、工具定义或任何其他模型可见文本。

#### KV Cache 影响

无；本包从不改动模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **Edge 输出固定** —— Edge 引擎始终请求 `audio-24khz-48kbitrate-mono-mp3`，从音色 id 前两段推出 `lang`，把 `speed` 映射为相对 SSML 速率；单次请求有 60 s 超时。
- **HTTP 引擎需要 provider 密钥与 URL** —— 密钥缺失或仍是占位符 `your-api-key` 时合成会抛错；显式描述符没有 `url`（且没有匹配的 provider 模型 URL）时在创建引擎时抛错。
- **HTTP 响应不做嗅探** —— 默认响应模式把响应体字节直接当作音频流；JSON 响应必须给出点路径与 `base64` / `hex` 编码，未知选项键在创建引擎时被拒绝。
- **发现只覆盖可 TTS 的模型行** —— `discover` 只加入 `input` 含 `tts` 且有 `url` 的模型；其他情况需要显式描述符。
- **用户音色覆盖内置表** —— `defaults.tts.voices` 条目替换该 provider 的内置 `edge` 音色；清空后恢复内置表。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

提供方 id `edge` 与 `http` 正是 `defaults.tts.engines` 行点名的东西；改名会让现有配置失去归属。`inject = ['tts']` 保证 `apply` 之前接缝已存在，所有注册都留在 `ctx.effect` 内，好让 HMR 释放它们。HTTP 引擎每次合成经 `getEffectiveProvider` 读取密钥是刻意设计：在这里缓存密钥会破坏密钥轮换，并在 `@lucky/providers` 旁多出一份存储。

</details>
