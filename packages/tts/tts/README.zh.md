---
description: "lucky 语音输出背后的文本转语音引擎注册表，供配置语音 provider，或排查某次合成为何返回静音的用户与维护者阅读。"
kind: "package-reference"
---

# @lucky/tts

[English](README.md) | 中文

## 概述

使用本包可把文本转成音频流，走用户配置的那个 TTS 引擎。它维护一张引擎注册表——Microsoft Edge TTS，加上任意有效 provider 上每个 TTS 模型对应的一个通用 HTTP 引擎——并按配置重建该表，因此新增一个模型行就是新增一个引擎。每个引擎返回 `ReadableStream` 音频字节而不是缓冲好的载荷；`tts.synthesize` 把它排空成 base64 RPC 结果，客户端再把解码后的字节包进自己的流。本包还拥有音色与"由谁来说"的唯一解析：某个 provider 提供哪些音色（用户自己加过就用他的列表，没加过就用内置表），每个引擎自己用哪个音色，以及一次合成最终用哪个音色——人设卡指定就用它，否则用引擎的，再否则用该 provider 内置表里的第一个——并把聊天 markdown 剥成朗读稿。网关的自动 TTS 与 `tts.synthesize`（客户端自己的播放）走的都是这一份解析，因此没有调用方自造语音路径。本包只做合成：不负责播放、不做语音转文字，也不做 Live2D 口型同步——那些都属于客户端树。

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
| `~/.lucky/config.json` → `defaults.tts.engineVoices` | 引擎 id → 该引擎自己说话用的音色，用于卡上没指定音色的角色；经引擎 RPC 方法读写 |
| `~/.lucky/config.json` → `defaults.tts.voices` | provider id → 用户为该 provider 添加的音色；缺失或为空表示仍用内置表 |
| `~/.lucky/config.json` → `defaults.tts.enginePresets` | 引擎 id → 该引擎发往其 provider 的请求体模板，合成时替换其中的 `:text` / `:voice` / `:speed` / `:volume` / `:pitch`；缺失或为空则发出扁平的 `{ text, voice, … }` 请求体；经引擎 RPC 方法读写 |
| `~/.lucky/characters/<id>/persona.json` → `ttsEngine`、`ttsVoice` | 某个角色自己的引擎与音色；`ttsEngine` 指向未注册的 id 时回退到 `defaults.tts.primary`；`ttsVoice` 是这个角色说话用的 id，卡上没写时由引擎自己的音色顶上。卡上的 `voice` 字段是模型读的 `## Voice` 风格块，绝不是音色 id |
| provider 存储中 `input` 含 `tts` **且**声明了 `url` 的模型行 | 各生成一个 `GenericHttpTTSEngine`；该 `url` 是生成端点 |
| provider 存储中该 provider 的 `apiKey` | 每次 `synthesize` 时读取，因此轮换后的密钥在下一次调用即生效 |

### 本包提供什么

- **引擎契约。** `TTSEngine`——`id`、`displayName`、可选 `url`，以及 `synthesize(data, signal) → Promise<ReadableStream<Uint8Array>>`。缓冲整份载荷的引擎违反的是契约本身，而不只是性能建议。
- **`TTSRequest`。** 请求体：`text`、`voice`，可选的 `speed` / `volume` / `pitch`。通用引擎把它展开进 provider 的请求体并注入 `model`——因此厂商需要什么字段，改的是这个形状，而不是由某个客户端拼出来的请求体。
- **注册表。** `ttsService.listEngines()` 返回 `{id, displayName, providerId, modelId, url, voice?, preset?}` 行（id 在第一个 `/` 处切分，因此 `edge` 既是自己的 provider 也是自己的 model；`voice` 与 `preset` 都是这个引擎自己的，只有它指定过才出现）；`getEngine(id)`；`register(engine)`；`rebuild()`。
- **合成。** `ttsService.synthesize(engineId, data, signal)` 转发给引擎，记录日志并重新抛出引擎失败，对注册表中没有的 id 抛出 `Unknown TTS engine: <id>`。
- **通用 HTTP 引擎。** `GenericHttpTTSEngine` 用 Bearer 密钥 POST 请求，并归一化响应：`audio/*` 内容类型直接透传 `res.body`，JSON 信封缓冲一次并解码其中的十六进制音频字段，其他情况则作为单块流重新发出。请求体是该引擎的 preset 填好 `:text` / `:voice` / `:speed` / `:volume` / `:pitch` 占位符之后的形状——整串占位符保留值本身的类型，串内占位符会被字符串化，没有对应值的名字原样留下——再叠加扁平的 `text` / `voice` / `speed` / `volume` / `pitch`，并由模型 id 注入 `model`。没有 preset 时发出的就是扁平的 `{...data, model}`，这也是所有接受该形状的 provider 都认的请求体。
- **`initTTS()`。** 重建 + `onConfigChange(() => ttsService.rebuild())`。
- **音色接缝**（`@lucky/tts/voice.js`）。`prepareSpokenText(text)` 把一段回复收敛成朗读稿（丢弃 think 块与围栏代码，剥掉强调标记）；`synthesizeVoice(text, sessionId, speed?)` 解析引擎与音色，经注册表合成，并以 `Buffer` 返回音频——当没有配置引擎、解析不出音色、文本朗读起来为空或合成失败时返回 `undefined`，绝不抛出。可选的 `speed` 是按次调用的速率覆盖，在到达引擎之前先夹到 hermes 的 0.25-4.0 区间。它的调用方是网关的自动 TTS 那条腿，由 `/voice` 模式决定它何时运行——客户端自己的播放走 `tts.synthesize`，用同一份解析，并把注册表流排空成 `{ base64, contentType }` 结果。
- **音色注册表**（`@lucky/tts/voices.js`）。`VOICES_BY_ENGINE` 是按 provider 组织的内置表；`voicesFor(providerId)` 在用户有自己的列表时返回它、否则返回内置表，`customVoices(providerId)` 只返回用户自己的列表，`engineVoice(engineId)` 返回某个引擎行指定的音色。`voiceFor(engineId, personaVoice?)` 一次给出整条优先级：人设卡的 `voice`，否则引擎的，再否则该 provider 的第一个内置音色——只有谁都没指定时才为空，那就是调用方该报错而不是去合成的信号。
- **流式接缝**（`@lucky/tts/pcm.js`）。`engineStream(engineId)` 读 `defaults.tts.engineStreams`——该引擎的音频以何种方式投递：`pcm` 表示 provider 本身就返回原始 PCM，`transcode` 表示服务端在出口把容器（edge 返回的是 MP3）解成 PCM。它和 `engineVoices`、`enginePresets` 放在一起是同一个理由：`edge` 没有 model row 可以挂投递选择。`pcmContentType(config)` 是声明该格式的响应头（`audio/pcm; rate=24000; channels=1`），`pcmStream(source, config)` 负责框定——`pcm` 引擎原样透传，`transcode` 引擎走配置指定的解码器；若那台机器跑不了它，就把引擎自己的字节交回去，而不是应承一个没人能填的格式。
- **解码器接缝**（`@lucky/tts/decoders.js`）。`selectedDecoder()` 读 `defaults.tts.decoder`（缺省即 `wasm`）；`decoderStatus()` 报告每个解码器以及这台机器能否运行、为什么；`decodeToPcm(input, {rate, channels})` 按该格式给出交织 s16le——来自内置的 mpg123 WASM 解码器，或来自 ffmpeg（二进制按 `LUCKY_FFMPEG` → `~/.lucky/bin/ffmpeg.exe` → `ffmpeg-static` → `PATH` 解析）。`installFfmpeg()` 下载固定版本、校验其 sha256 并落到 `~/.lucky/bin/`，`ffmpegInstalling()` 是进度标志。跑不了的解码器在产出任何字节之前就抛出，正因如此选择它的 RPC 方法能直接以错误拒绝。
- **写这些的方法**（`api/rpc/media.ts`，命名空间 `tts`）。`tts.listVoices` 一次返回所有 provider 的音色表，带 `providerId` 则只返回某一家；`tts.addVoice` 往该列表加一条，`tts.updateVoice` 就地改它的 `name` / `description`，`tts.deleteVoice` 删一条——内置表是回退，因此新增时若该 id 已在生效列表中就会因已存在而被拒绝。`tts.listEngines` / `tts.createEngine` / `tts.updateEngine` / `tts.deleteEngine` 在引擎身份之外一并带上它的音色；删掉某 provider 最后一条自定义音色会恢复它的内置表。`tts.getDecoders` / `tts.setDecoder` / `tts.installFfmpeg` 管理解码器选择。`tts.synthesize` 为人设解析引擎/音色，并把合成音频以 `{ base64, contentType }` 返回。
- **角色用哪个引擎说话、用哪个音色说话。** `engineForPersona(persona)` 是引擎的唯一答案：卡上的 `ttsEngine` 只要其 id 仍在注册表中就用它，否则用 `defaults.tts.primary`——卡上写着一个被人删掉的引擎时，它落在全局引擎上，而不是变成静音。`voiceFor` 是音色的唯一答案，`synthesizeVoice` 从同一次 `getSessionPersona(sessionId)` 把两者一起读出来，因此同一个角色在哪儿说话都是同一个音色、同一个引擎。卡本身由 persona 包与控制台的人设编辑器写入——本包只读它。

### 可观测的成功与失败

`rebuild()` 清空注册表，先注册 `edge`，然后为每个有效 provider 的每个支持 TTS 的模型注册一个引擎——因此模型没有 `url` 的 provider 不贡献任何引擎，而后加入的 provider 会在下一次重建（配置变更，或引擎 RPC 方法显式调用 `ttsService.rebuild()`）后贡献。`listEngines()` 的顺序即注册顺序：`edge`，随后是 provider 遍历顺序。

合成失败响亮且具体。密钥缺失或仍是占位符（`your-api-key`）时，在发出任何请求之前就抛出 `TTS <providerId>: provider apiKey 未配置 (请在 ~/.lucky/config.json 里设置)`。非 2xx 响应抛出 `TTS <providerId> <modelId> <status>: <body>`。`audio/*` 响应没有响应体时抛出 `empty response body`。JSON 信封里的音频字段不是十六进制字符串时，退化为原样发出响应体字节，而不是失败。

引擎调用接受 `AbortSignal`：基于 fetch 的引擎会中止请求，Edge 异步迭代器包装器会在中止与消费方取消时关闭迭代器。`tts.synthesize` RPC 处理器在应答前把流排空成 `{ base64, contentType }` 且不转发请求 signal，因此断开的客户端不会中断已在途的合成。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

本节解释注册表为何是现在这个样子；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

注册表是一个由配置整体重建、而非增量修补的 `Map<string, TTSEngine>`。这是有意的简化：引擎行是派生状态，因此 `rebuild()` 全部删除再重新注册，比增量更新更容易推理，也让配置成为唯一事实来源。

第二个决定是音色属于配置、而不是 provider 数据。音色表属于 provider、引擎自己的音色属于某个引擎 id，但只有 HTTP 引擎有模型行可以挂靠——`edge` 两样都没有——因此两者都放在 `config.json` 里、`defaults.tts.primary` 旁边，由 RPC 处理器把它们装饰到引擎行上。provider 请求体出于同样的理由也是配置：厂商对它的形状各执一词，而 preset 就是把这份分歧按引擎写下来的唯一地方，而不是在这里硬编码、也不是由某个客户端拼装。没有 preset 的引擎发出扁平的 `{...data, model}`，因此不需要特殊形状的 provider 也就不需要 preset。

流式是契约而非偏好。`synthesize` 返回 `ReadableStream`，调用方可以边合成边排空（`tts.synthesize` RPC 处理器把它收进 base64 载荷，网关的自动 TTS 路径缓冲它）；异步迭代器到 Web 流的适配器只为 Edge TTS 而存在，因为 `node-edge-tts` 返回的是异步音频迭代器。

投递到"耳朵"这一层是另一个独立决定，而且它属于操作者而不是 provider：引擎行可以指定一个流式模式，合成结果便回答 PCM（`audio/pcm; rate=…; channels=…`）而不是引擎的容器，在出口顺路解码。用哪个解码器是配置（`defaults.tts.decoder`），理由和请求体一样：机器上可能有 ffmpeg 也可能没有，内置的 WASM 解码器则总是可用，而选择的 RPC 方法会拒绝这台机器跑不了的解码器——于是流式引擎永远不会应承一个没人能填的格式。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 引擎契约、Edge 引擎、通用 HTTP 引擎、preset 替换与它填的默认请求体、响应归一化、注册表服务与 `initTTS` |
| [`src/voice.ts`](src/voice.ts) | 音色接缝：`prepareSpokenText`、`synthesizeVoice` 与 `engineForPersona`——网关的语音回复走的投递路径 |
| [`src/voices.ts`](src/voices.ts) | 音色注册表：内置表、`defaults.tts.voices` 与 `defaults.tts.engineVoices` 背后的配置读取，以及 `voiceFor` |
| [`src/pcm.ts`](src/pcm.ts) | 流式接缝：`engineStream`、`pcmContentType`、`pcmStream`，以及 PCM 格式自身的默认值 |
| [`src/decoders.ts`](src/decoders.ts) | 解码器：wasm 的 MP3 解码器、ffmpeg 二进制的解析与管道，以及固定版本、校验 sha256 的安装 |

### 两个引擎

`EdgeTTSEngine` 动态导入 `node-edge-tts`（依赖，而不是我们自己发的 HTTP 调用），把输出格式钉在 24 kHz、48 kbit 单声道 MP3，把 `speed` 换算成相对 SSML 速率、从音色 id 推出 `lang`，并通过 Node 内置的 `Readable.from` / `Readable.toWeb` 把该库的异步音频迭代器转成 `ReadableStream`（含中止/取消清理）。它不需要凭据——该库驱动的是公开的 Edge 朗读端点。

`GenericHttpTTSEngine` 是所有 HTTP provider 共用的一个类，只持有身份（`id`、`providerId`、`modelId`、`url`）。密钥*不*保存在实例上：它在 `synthesize` 内部从有效 provider 存储读取，这正是轮换密钥无需重建即生效的原因——而 `url` 在构造时捕获，所以改 URL 需要一次重建。响应归一化为十六进制音频负载遍历三种信封形状（`data.data.audio`、`data.audio`、`audio`），覆盖了目前见过的厂商形状；无法识别的形状退化为原始字节，而不是报错。

### 注册表

`rebuild()` 以 `"<providerId>/<modelId>"` 为键注册引擎，挑选 `input` 含 `tts` 且声明了 `url` 的模型。`listEngines()` 在第一个 `/` 处切分 id，反推出 `providerId` / `modelId`；没有斜杠的 `edge` 两者都报自己。`synthesize` 解析引擎、转发，失败时先记 `TTS <id> failed: <message>` 再重新抛出，因此进程日志里留有 RPC 方法返回给客户端的原因。

`initTTS()` 就是挂载动作：重建，然后订阅配置变更。它由 serve 路径调用一次，因此 `dsh` 命令头运行永远不会构建一个自己无法服务的注册表。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [TTS 域](../README.md)——本包与 providers、usage、Live2D 域之间的关系。
- [`api/rpc/media.ts`](../../api/server/src/rpc/media.ts)——`tts.*` RPC 方法（`listEngines`、`createEngine`、`updateEngine`、`deleteEngine`、`listVoices`、`addVoice`、`updateVoice`、`deleteVoice`、`getDecoders`、`setDecoder`、`installFfmpeg`、`synthesize`）。
- [`providers/index.ts`](../../providers/providers/src/index.ts)——注册表遍历的合并 provider 视图，以及每次调用读取的密钥。
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts)——`Model` 行（`input`、`url`）、`Persona` 卡的 `ttsEngine` / `ttsVoice`，以及 `defaults.tts` 配置字段（`primary`、`voices`、`engineVoices`、`enginePresets`）。
- [`packages/client/runtime/src/apis/tts.ts`](../../client/runtime/src/apis/tts.ts)——发送文本并播放返回流的客户端。
- [`plugins/lucky-gateway/src/media.ts`](../../../plugins/lucky-gateway/src/media.ts)——投递前扫描回复中的媒体引用的地方。

-----

<a id="model-experience"></a>
## 模型体验

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了注册表何时不适用或需要运维上的留意。它们是当前的包约束，不是任务清单。

- **引擎列表恰好就是 provider 存储的 TTS 行**——不在存储里的 provider 无法被朗读，而给一个还没有引擎的 provider 登记音色，也要等它有引擎之后才用得上。
- **卡比它指名的引擎活得久**——删掉某个 engine 后，选过它的每张卡都留着那个 id，下一次合成会静默回退到 `defaults.tts.primary`；控制台的人设编辑器会一直显示这个失效 id，直到有人改它。音色同样没人校验：引擎拒绝的 id 会让合成失败，而它报告出来的是"没有音频"，而不是"音色不对"。卡上没写音色时改用引擎的音色，引擎也没写时用该 provider 的第一个内置音色；如果一个 provider 既没有内置表、用户也没加过音色，那就没有可用的音色，`tts.synthesize` 会以错误作答而不是静音。
- **preset 无法重命名扁平请求体已经带上的字段**——`text` / `voice` / `speed` / `volume` / `pitch` 会在顶层覆盖模板，`model` 由模型 id 注入，因此厂商若把朗读文本放在别的字段名下，只能把它嵌进去、不能改名。没有对应值的 `:name` 会原样发出，因此笔误暴露为 provider 自己的错误，而不是 lucky 侧的拒绝。
- **`url` 在构造时捕获**——原地修改模型端点需要重建；只有密钥是每次调用重新读取。
- **通用引擎的输出一律被合成结果标为 MP3**——没有 PCM/transcode 模式时，`tts.synthesize` 无论 provider 实际返回什么格式都报 `contentType: audio/mpeg`，因此提供其他音频格式的 provider 会被标错。
- **Edge TTS 未固定版本**——它跟随该库当前的公开端点与格式，端点变化时没有兜底。
- **没有重试、没有缓存、没有自己的并发上限**——合成失败直接报给客户端；重试是客户端的决定，而并发上限就是进程级的那个。
- **JSON 信封要多付一次完整缓冲**——十六进制信封的 provider 会先被读进内存一次，再作为单块重新发出；只有 `audio/*` 响应是端到端流式的。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确非权威——已发布的行为与限制以上文各节与代码为准。

- 注册表由配置派生，因此排查音色问题最省力的办法是先读合并 provider 视图：模型行的 `input` 是否含 `tts`、是否有 `url`，以及 provider 密钥能否解析。
- provider 的请求体是 `TTSRequest` 加上该引擎的 preset，而厂商自己的形状就写在 preset 里——先动它，再考虑改 `TTSRequest` 或通用引擎，因为过去由客户端拼装请求体的做法已经被这一行配置取代、不复存在。
- `initTTS` 位于 serve 路径而不是某个启动阶段，因为没有监听者的注册表对谁都没用——请让它远离 dsh 命令头。
- 音色接缝存在的意义，是让语音的产出方只解析一次而不各自推导优先级：缓冲整段回复用 `synthesizeVoice`，自己经注册表流式合成的调用方（`tts.synthesize` 处理器就是）用 `voiceFor`——不要出现第三种"用哪个音色"的答案。

</details>
