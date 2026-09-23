---
description: "lucky 语音输出背后的文本转语音引擎注册表，供配置语音 provider，或排查某次合成为何返回静音的用户与维护者阅读。"
kind: "package-reference"
---

# @lucky/tts

[English](README.md) | 中文

## 概述

使用本包可把文本转成音频流，走用户配置的那个 TTS 引擎。它维护一张引擎注册表——Microsoft Edge TTS，加上任意有效 provider 上每个 TTS 模型对应的一个通用 HTTP 引擎——并按配置重建该表，因此新增一个模型行就是新增一个音色。每个引擎返回 `ReadableStream` 音频字节而不是缓冲好的载荷，因为路由会把它直接管道给客户端。本包还拥有"由谁来说"的唯一解析——会话的人设卡，卡上带着这个角色声音的两半（`voice`，以及它说话所用的 `ttsEngine`，回退到 `defaults.tts.primary`），并把聊天 markdown 剥成朗读稿——网关的自动 TTS 正是经它把回复变成语音消息，因此没有调用方自造语音路径。本包只做合成：它不提供音色目录、不负责播放、不做语音转文字，也不做 Live2D 口型同步——那些都属于客户端树。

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

`ttsService` 就是调用方接触的全部表面：设置 UI 用 `listEngines()`，取音频用 `synthesize(engineId, data, signal)`。引擎 id 要么是 `edge`，要么是完整的 `"<providerId>/<modelId>"`，后者也正是写进 `config.json` 的 `defaults.tts.primary` 的字面值——因此由哪个引擎说话是配置值（全局那个，或角色自己的卡），而不是请求字段。

### 何时选择

当某个界面需要用用户自己的 provider 凭据把文本换成音频字节时，选择本包。不要用它做音色发现（它列出的引擎恰好就是 provider 存储知道的 TTS 模型）、不要用它播放或驱动口型（客户端侧的事），也不要用它做语音转文字（桌面外壳在 `~/.lucky/voice-models/` 下管理自己的 STT 模型）。内置的 `edge` 引擎完全不需要凭据，因此什么都没配置时它就是可用的默认。

### 挂载与配置

导入模块并在 serve 路径上调用一次 `initTTS()`——它重建注册表并订阅配置变更，因此编辑 `config.json` 会重新注册引擎而无需重启。没有插件要挂载，也没有包级配置；输入项是：

| 位置 | 作用 |
|---|---|
| `~/.lucky/config.json` → `defaults.tts.primary` | 当前引擎 id（`edge`，或 `"<providerId>/<modelId>"`）——没有自己引擎的角色就用它说话 |
| `~/.lucky/characters/<id>/persona.json` → `ttsEngine`、`voice` | 某个角色自己的引擎与音色；`ttsEngine` 指向未注册的 id 时回退到 `defaults.tts.primary`，`voice` 是交给引擎的 id |
| provider 存储中 `input` 含 `tts` **且**声明了 `url` 的模型行 | 各生成一个 `GenericHttpTTSEngine`；该 `url` 是生成端点 |
| provider 存储中该 provider 的 `apiKey` | 每次 `synthesize` 时读取，因此轮换后的密钥在下一次调用即生效 |

### 本包提供什么

- **引擎契约。** `TTSEngine`——`id`、`displayName`、可选 `url`，以及 `synthesize(data, signal) → Promise<ReadableStream<Uint8Array>>`。缓冲整份载荷的引擎违反的是契约本身，而不只是性能建议。
- **`TTSRequest`。** 请求体：`text`、`voice`，可选的 `speed` / `volume` / `pitch`，以及一个索引签名，用来把客户端的预设附加项（`voice_setting`、`audio_setting` 等）原样带给 provider——通用引擎会把整个对象展开进请求体。
- **注册表。** `ttsService.listEngines()` 返回 `{id, displayName, providerId, modelId, url}` 行（id 在第一个 `/` 处切分，因此 `edge` 既是自己的 provider 也是自己的 model）；`getEngine(id)`；`register(engine)`；`rebuild()`。
- **合成。** `ttsService.synthesize(engineId, data, signal)` 转发给引擎，记录日志并重新抛出引擎失败，对注册表中没有的 id 抛出 `Unknown TTS engine: <id>`。
- **通用 HTTP 引擎。** `GenericHttpTTSEngine` 构造 `{...data, model: modelId}`，用 Bearer 密钥 POST，并归一化响应：`audio/*` 内容类型直接透传 `res.body`，JSON 信封缓冲一次并解码其中的十六进制音频字段，其他情况则作为单块流重新发出。
- **`initTTS()`。** 重建 + `onConfigChange(() => ttsService.rebuild())`。
- **音色接缝**（`@lucky/tts/voice.js`）。`prepareSpokenText(text)` 把一段回复收敛成朗读稿（丢弃 think 块与围栏代码，剥掉强调标记）；`synthesizeVoice(text, sessionId, speed?)` 解析引擎与音色，经注册表合成，并以 `Buffer` 返回音频——当没有配置引擎、人设没有音色、文本朗读起来为空或合成失败时返回 `undefined`，绝不抛出。可选的 `speed` 是按次调用的速率覆盖，在到达引擎之前先夹到 hermes 的 0.25-4.0 区间。它唯一的调用方是网关的自动 TTS 那条腿，由 `/voice` 模式决定它何时运行——控制台自己的播放按同样方式解析引擎，但直接经注册表流式合成，因为音色与厂商请求体由客户端给出。
- **角色用哪个引擎说话。** `engineForPersona(persona)` 是唯一的答案：卡上的 `ttsEngine` 只要其 id 仍在注册表中就用它，否则用 `defaults.tts.primary`——卡上写着一个被人删掉的引擎时，它落在全局引擎上，而不是变成静音。`synthesizeVoice` 从同一次 `getSessionPersona(sessionId)` 读出它与卡上的 `voice`，因此同一个角色在哪儿说话都是同一个音色、同一个引擎。卡本身由 persona 包与控制台的人设编辑器写入——本包只读它。

### 可观测的成功与失败

`rebuild()` 清空注册表，先注册 `edge`，然后为每个有效 provider 的每个支持 TTS 的模型注册一个引擎——因此模型没有 `url` 的 provider 不贡献任何引擎，而后加入的 provider 会在下一次重建（配置变更，或 engines 路由显式调用 `ttsService.rebuild()`）后贡献。`listEngines()` 的顺序即注册顺序：`edge`，随后是 provider 遍历顺序。

合成失败响亮且具体。密钥缺失或仍是占位符（`your-api-key`）时，在发出任何请求之前就抛出 `TTS <providerId>: provider apiKey 未配置 (请在 ~/.lucky/config.json 里设置)`。非 2xx 响应抛出 `TTS <providerId> <modelId> <status>: <body>`。`audio/*` 响应没有响应体时抛出 `empty response body`。JSON 信封里的音频字段不是十六进制字符串时，退化为原样发出响应体字节，而不是失败。

取消被端到端尊重：路由目前不传 signal，但每条路径都接受它——基于 fetch 的引擎会中止请求，Node `Readable` 包装器会在中止与消费方取消时销毁源流，因此断开的客户端不会留下仍在运行的合成。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

本节解释注册表为何是现在这个样子；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

注册表是一个由配置整体重建、而非增量修补的 `Map<string, TTSEngine>`。这是有意的简化：引擎行是派生状态，因此 `rebuild()` 全部删除再重新注册，比增量更新更容易推理，也让配置成为唯一事实来源。

第二个决定是后端不拥有 provider 的请求形状。通用引擎发送它拿到的请求体，只从模型 id 注入 `model`，因为客户端里各 provider 的预设（`voice_setting`、`audio_setting` 等）才是各厂商期望内容的事实来源——schema 的索引签名存在的意义就是把它们原样带过去。

流式是契约而非偏好。`synthesize` 返回 `ReadableStream`，路由才能把它交给 `new Response(stream)`，让首批字节在合成结束前就到达客户端；Node 到 Web 的适配器只为 Edge TTS 而存在，因为该库返回的是 Node `Readable`。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 引擎契约、Edge 引擎、通用 HTTP 引擎、响应归一化、注册表服务与 `initTTS` |
| [`src/voice.ts`](src/voice.ts) | 音色接缝：`prepareSpokenText`、`synthesizeVoice` 与 `engineForPersona`——网关的语音回复与 TTS 路由共同调用的那一份引擎 + 音色解析 |

### 两个引擎

`EdgeTTSEngine` 动态导入 `msedge-tts`（依赖，而不是我们自己发的 HTTP 调用），把输出格式钉在 24 kHz、48 kbit 单声道 MP3，把 `speed` 换算成库的百分比速率，并包装返回的 Node 流。它不需要凭据——该库驱动的是公开的 Edge 朗读端点。

`GenericHttpTTSEngine` 是所有 HTTP provider 共用的一个类，只持有身份（`id`、`providerId`、`modelId`、`url`）。密钥*不*保存在实例上：它在 `synthesize` 内部从有效 provider 存储读取，这正是轮换密钥无需重建即生效的原因——而 `url` 在构造时捕获，所以改 URL 需要一次重建。响应归一化为十六进制音频负载遍历三种信封形状（`data.data.audio`、`data.audio`、`audio`），覆盖了目前见过的厂商形状；无法识别的形状退化为原始字节，而不是报错。

### 注册表

`rebuild()` 以 `"<providerId>/<modelId>"` 为键注册引擎，挑选 `input` 含 `tts` 且声明了 `url` 的模型。`listEngines()` 在第一个 `/` 处切分 id，反推出 `providerId` / `modelId`；没有斜杠的 `edge` 两者都报自己。`synthesize` 解析引擎、转发，失败时先记 `TTS <id> failed: <message>` 再重新抛出，因此进程日志里留有路由返回给客户端的原因。

`initTTS()` 就是挂载动作：重建，然后订阅配置变更。它由 serve 路径调用一次，因此 `dsh` 命令头运行永远不会构建一个自己无法服务的注册表。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [TTS 域](../README.md)——本包与 providers、usage、Live2D 域之间的关系。
- [`api/routes/capability/tts.ts`](../../api/server/src/routes/capability/tts.ts)——`GET/POST /api/v1/tts/engines`、`PUT/DELETE /api/v1/tts/engines/:providerId/:modelId`，以及 `POST /api/v1/tts`（流式合成）。
- [`providers/index.ts`](../../providers/providers/src/index.ts)——注册表遍历的合并 provider 视图，以及每次调用读取的密钥。
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts)——`Model` 行（`input`、`url`）与 `defaults.tts.primary` 配置字段。
- [`packages/client/runtime/src/apis/tts.ts`](../../client/runtime/src/apis/tts.ts)——发送文本并播放返回流的客户端。
- [`plugins/lucky-gateway/src/media.ts`](../../../plugins/lucky-gateway/src/media.ts)——投递前扫描回复中的媒体引用的地方。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词表面。合成由客户端与网关驱动，没有任何工具把注册表暴露给模型。

#### KV Cache 影响

无——这里没有任何内容进入请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了注册表何时不适用或需要运维上的留意。它们是当前的包约束，不是任务清单。

- **引擎列表恰好就是 provider 存储的 TTS 行**——没有独立的音色目录，也无法注册一次性音色，因此不在存储里的 provider 无法被朗读。
- **卡比它指名的引擎活得久**——删掉某个 engine 后，选过它的每张卡都留着那个 id，下一次合成会静默回退到 `defaults.tts.primary`；控制台的人设编辑器会一直显示这个失效 id，直到有人改它。音色同样没人校验：引擎拒绝的 id 会让合成失败，而它报告出来的是"没有音频"，而不是"音色不对"。
- **`url` 在构造时捕获**——原地修改模型端点需要重建；只有密钥是每次调用重新读取。
- **通用引擎的输出一律被路由标为 MP3**——响应无论 provider 实际返回什么格式都设置 `Content-Type: audio/mpeg`，因此提供其他音频格式的 provider 会被标错。
- **Edge TTS 未固定版本**——它跟随该库当前的公开端点与格式，端点变化时没有兜底。
- **没有重试、没有缓存、没有自己的并发上限**——合成失败直接报给客户端；重试是客户端的决定，而并发上限就是进程级的那个。
- **JSON 信封要多付一次完整缓冲**——十六进制信封的 provider 会先被读进内存一次，再作为单块重新发出；只有 `audio/*` 响应是端到端流式的。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确非权威——已发布的行为与限制以上文各节与代码为准。

- 注册表由配置派生，因此排查音色问题最省力的办法是先读合并 provider 视图：模型行的 `input` 是否含 `tts`、是否有 `url`，以及 provider 密钥能否解析。
- 客户端的预设附加项按设计原样穿过请求体；新的厂商怪癖属于客户端的预设，而不是这里的分厂商分支。
- `initTTS` 位于 serve 路径而不是某个启动阶段，因为没有监听者的注册表对谁都没用——请让它远离 dsh 命令头。
- 音色接缝存在的意义是让语音产出方调用一个函数，而不是直接调注册表：`synthesizeVoice` 正是网关语音回复所走的路径，第二个产出方应当加入这条路径，而不是自己重新解析引擎与音色。

</details>
