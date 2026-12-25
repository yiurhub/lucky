---
description: "语音合成域地图：把文本转成音频流的引擎注册表，以及 HTTP 与 Edge 两个引擎。"
kind: "package-group"
---

# tts/ —— 语音合成域

[English](README.md) | 中文

## 概述

TTS 域通过用户配置的 provider 把文本变成音频流。它为合并 provider 视图里每个支持 TTS 的模型注册一个引擎，外加一个无需凭据的 Microsoft Edge 引擎，按配置重建该注册表，并把字节流式送给请求方。它只做合成：语音播放、口型同步与语音转文字都在客户端树，而 provider 端点与密钥来自 provider 域。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 作用 | ctx key |
|---|---|---|
| [`tts/`](tts/README.md) | `TTSEngine` 契约、Edge 与通用 HTTP 引擎、按配置重建引擎并流式输出合成的注册表，以及音色接缝（`prepareSpokenText`/`synthesizeVoice`）——它用角色卡自己的引擎与音色说话 | —（普通模块：`ttsService`、`initTTS()`、`@lucky/tts/voice.js`） |

本域没有包注册 Cordis 服务：它是按名导入的工作区模块（`@lucky/tts`）。`initTTS()` 由 serve 路径调用，而不是某个启动阶段。

-----

<a id="related-documentation"></a>
## 相关文档

- [TTS 包参考](tts/README.md)——引擎契约、注册表与响应归一化的完整说明。
- [`providers/`](../providers/README.md)——TTS 模型行及其密钥的来源。
- [`api/server/src/rpc/media.ts`](../api/server/src/rpc/media.ts)——本注册表之上的 `tts.*` RPC 方法（`synthesize`、引擎/音色 CRUD 与解码器）。
- [`settings/`](../settings/settings/src/schemas.ts)——`defaults.tts.primary`（当前引擎 id），以及角色卡上决定用哪个引擎、哪个音色说话的 `ttsEngine`/`voice`。
- [`packages/client/runtime/src/apis/tts.ts`](../client/runtime/src/apis/tts.ts)——发送文本并播放返回流的客户端。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本域只放一个包，是因为注册表是派生状态：引擎只作为 provider 存储的投影存在，另立一个包要么复制这份投影，要么反正还得依赖这个包。客户端里各厂商的请求预设正是后端原样转发请求体的原因——厂商怪癖属于那里。

</details>
