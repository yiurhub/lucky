---
description: "语音合成域地图：TTS 提供接缝与默认 Edge/HTTP 提供插件。"
kind: "package-group"
---

# tts/ —— 语音合成域

[English](README.md) | 中文

## 概述

TTS 域通过用户配置的提供插件把文本变成音频流。`@lucky/tts` 是 Cordis 服务 `ctx.tts`，即 lucky 的统一提供层：它从已注册插件通道和 JSON 描述符（`defaults.tts.engines`）解析引擎，拥有人设/音色解析与 PCM 投递，并流式输出音频字节。内置实现——Microsoft Edge TTS、支持 JSON 配置请求/响应解析的通用 HTTP 引擎与 Edge 音色表——位于 `packages/plugin/tts-default` 的 `@lucky/tts-default` 插件中；其他 TTS 插件声明 `inject = ['tts']`，在 `ctx.effect` 中向 `ctx.tts` 注册通道。播放、口型同步与语音转文字不在本域。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 作用 | ctx key |
|---|---|---|
| [`tts/`](tts/README.zh.md) | TTS Cordis 服务：`TTSProvider`/`TTSEngine` 契约、提供方/音色注册、引擎路由、音色解析（`voiceFor`/`synthesizeVoice`）、PCM 投递与解码器 | `tts`（`TtsService`，包默认导出；由 `lucky-tts` 行挂载） |
| [`@lucky/tts-default`](../../plugin/tts-default/README.zh.md) | 内置提供插件：注入 `tts`，从 `lucky-tts-default` bundle 行在 `ctx.tts` 上注册 `edge` 与 `http` 通道及 `edge` 音色表 | `lucky-tts-default` 行（`inject: ['tts']`） |

`@lucky/tts` 注册 `tts` Cordis 服务；`@lucky/tts-default` 是注入它的 Cordis 提供插件。两者都由 `plugins/lucky-bundle/cordis.patch.yml` 挂载。

-----

<a id="related-documentation"></a>
## 相关文档

- [TTS 包参考](tts/README.zh.md)——提供方契约、路由与投递。
- [默认 TTS 插件](../../plugin/tts-default/README.zh.md)——Edge/HTTP 通道、JSON 选项与音色表。
- [`providers/`](../providers/README.zh.md)——TTS 模型行与密钥的来源。
- [`api/server/src/rpc/media.ts`](../api/server/src/rpc/media.ts)——`tts.*` RPC 方法。
- [`settings/`](../settings/settings/src/schemas.ts)——`defaults.tts` schema 与人设字段。
- [`client/runtime/src/apis/tts.ts`](../client/runtime/src/apis/tts.ts)——客户端合成 API。
- [`plugin/agent-sdk`](../../plugin/agent-sdk/README.zh.md)——Cordis 宿主插件作者契约。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本域把 Cordis 服务与实现分开：引擎细节（Edge 库、HTTP 请求/响应解析、厂商音色表）属于提供插件，而 `tts` 服务、路由、音色优先级、PCM 投递与解码保留在 `@lucky/tts` 共享。新的 TTS 后端就是一个注入 `tts` 并调用 `ctx.tts.register(...)` 的 Cordis 插件——不加核心分支。

</details>
