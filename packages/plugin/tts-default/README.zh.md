---
description: "lucky 内置 TTS 提供插件 —— 在 @lucky/tts 提供接缝上注册 Edge 与通用 HTTP 通道及默认音色表。"
kind: "package-reference"
---

# @lucky/tts-default

[English](README.md) | 中文

## 概述

这是 lucky 的内置 TTS 提供插件（位于 `packages/plugin/tts-default`）。`@lucky/tts` 只提供接缝：它从插件发现与 JSON 描述符解析引擎，拥有音色/人设解析与 PCM 投递，不带具体引擎。本插件提供默认实现：无需凭据的 Edge 通道（`edge`）、服务 provider TTS 模型行与显式描述符的通用 HTTP 通道（`http`），以及 `edge` 内置音色表。它声明 `inject = ['tts']`，在 `ctx.effect` 中向宿主的 `ctx.tts` 服务注册，卸载与 HMR 时自动撤回。移除本插件后，接缝将没有这些通道，直到另一个 TTS 插件注册。

## 使用本包

lucky bundle 把 `@lucky/tts` 挂载为 `lucky-tts` 服务行（`ctx.tts`），把本插件挂载为 `lucky-tts-default` 行。其注册由 effect 托管，因此 dsh HMR 可以干净地注销并重新注册。

### 通道

- **`edge`** —— `EdgeTTSEngine` 使用 `node-edge-tts` 驱动的公开朗读端点（无需 API key），固定输出 24 kHz 48 kbit 单声道 MP3，从音色 id 推出 `lang`，并把 `speed` 换算为相对 SSML 速率。`defaults.tts.engines.<id>` 中 `{ "provider": "edge" }` 描述符按 id 创建一个引擎；默认配置自带 `edge`。
- **`http`** —— `GenericHttpTTSEngine` 以 `Authorization: Bearer <provider apiKey>` POST JSON。`discover(context)` 为每个 `input` 含 `tts` 且有 `url` 的 provider 模型贡献一个引擎（id 为 `"<providerId>/<modelId>"`）；显式描述符 `{ "provider": "http", "url": "...", "options": {...} }` 可路由额外引擎，按其引擎 id 的 `<providerId>/` 前缀从有效 provider 解析密钥。API key 每次合成时从 provider 存储读取，轮换密钥无需重建。

### JSON 选项（`defaults.tts.engines[id].options`）

| 选项 | 含义 |
|---|---|
| `preset` | 请求体模板对象；覆盖 `defaults.tts.enginePresets[id]`。`:text` / `:voice` / `:speed` / `:volume` / `:pitch` 占位符会被替换（整串占位符保留类型；串内占位符字符串化；未知名字原样保留）。扁平请求字段与 `model` 会合并覆盖其上 |
| `audioPath` | JSON 响应中音频载荷的点路径（如 `"data.audio"`）。设置后，缺失或非字符串值会明确报错，而非退回原始字节 |
| `audioEncoding` | `audioPath` 载荷的编码：`"hex"`（默认）或 `"base64"` |

未设置 `audioPath` 时，HTTP 通道保留内置自动行为：`audio/*` 内容类型直接透传；否则把 JSON 响应的已知信封字段（`data.data.audio`、`data.audio`、`audio`）按十六进制解码，其他响应体作为原始字节重新发出。没有显式描述符选项时，`defaults.tts.enginePresets[id]` 继续塑造请求体。

### 音色表

`ctx.tts.registerVoices` 注册内置 `edge` 音色（晓晓 / 云希 / 云健 / 晓伊）。`defaults.tts.voices` 中用户音色会覆盖该 provider 的内置表；清空后恢复内置表。

## 延伸阅读

- `src/index.ts` —— 插件入口（`apply`、`name`、`inject`）与导出
- `src/edge.ts` —— Edge 引擎与提供通道
- `src/http.ts` —— 通用 HTTP 引擎、模板替换、JSON 响应提取（测试在 `tests/tts-default.spec.ts`）
- `src/voices.ts` —— 内置音色表
- `@lucky/tts` —— `tts` Cordis 服务、提供方/音色注册 API、音色解析、PCM 投递与解码器
