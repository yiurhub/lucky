---
description: "引擎中立的消息网关引擎 —— 按实例的平台适配器、入站分发、投递、流式编辑、媒体、各 agent 集成都要中继的停泊机制、会话重置时钟与语音模式，通过 GatewayHostPort 绑定到具体 agent。"
kind: "package-reference"
---

# @lucky/gateway

[English](README.md) | 中文

## Summary

`@lucky/gateway` 是 lucky 所有消息平台背后的引擎。每个配置好的**实例**就是一台机器人 —— 一个适配器类型（`telegram`、`discord`、`feishu`、`wecom`、`dingtalk`、`weixin`、`qqbot`、`webhook`）加上这台机器人自己的行为方式 —— 而每个实例驱动一个 agent 会话。本包拥有适配器注册表及其生命周期、入站路径（发送者准入、语音转写、附件准入、经宿主驱动一个回合）、出站路径（一个被包装过的 `send`，统一重试策略、媒体抽取、按平台切分、平台支持时就地编辑）、agent 集成把审批与提问瀑布中继进聊天时调用的停泊机制，以及按聊天记录的语音模式。它不导入任何 agent 引擎：`createGateway(host)` 通过集成方实现的 `GatewayHostPort` 完成绑定，返回对象即契约里的 `AgentGatewayService`。dsh 的适配器是 [`@lucky/dsh-gateway`](../../../plugins/lucky-gateway/src/index.ts)，把它发布为 `gateway` ctx 服务。

## Table of Contents

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者注记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

agent 集成每个进程调用一次 `createGateway(host)` 并发布返回的 `GatewayEngine`。调用 `initGateway()` 时引擎启动 —— 每个启用的实例在后台连接，因此慢的或坏掉的平台不会拖住别的任何东西 —— `shutdownGateway()` 断开它们。配置在 `~/.lucky/gateway.json`；文件不存在则不连接任何东西。

```ts
import { createGateway, initGateway, type GatewayHostPort } from '@lucky/gateway'

const host: GatewayHostPort = {
  createSession: () => agent.createSession(),
  turn: (sessionId, text, opts) => agent.turn(sessionId, text, opts),
  lastActivity: sessionId => readLastEventTime(sessionId),
  resolveCredential: ref => credentials.resolve(ref),
  describeCredential: ref => credentials.describe(ref),
  setCredential: (ref, value) => credentials.set(ref, value),
}
const gateway = createGateway(host)
await initGateway()
```

### 宿主端口

| 方法 | 含义 |
|---|---|
| `createSession()` | 为未绑定实例的下一次对话创建会话；返回的 id 就是实例要绑定的 id |
| `turn(sessionId, text, opts?)` | 驱动一个回合；`opts.onDelta` 流式送出内容增量（空增量表示两个 assistant 段落之间的断点），`opts.images` / `opts.files` 随回合携带 |
| `lastActivity(sessionId)` | 该会话日志最后一个事件的时间（空闲重置时钟）；读不到时为 null |
| `resolveCredential(ref)` | 某个凭据引用当前的值；未配置时为 null |
| `describeCredential(ref)` | 某个引用是否已配置，且不读取值 |
| `setCredential(ref, value)` | 存储某个引用的值 |

### 实例

文件以**实例 id** 为键，永不按适配器类型为键，因此同一平台的多台机器人可以共存；实例的键是磁盘上的 snake_case 方言，而 `session_reset` 的字段是 camelCase，也就是控制台写回的形状。`session_reset` 决定一段对话何时重新开始：`mode` 取 `none` / `daily` / `idle` / `both`，`atHour` 与 `idleMinutes` 是两个阈值，`notify` 决定是否告知聊天，`notifyExcludePlatforms` 列出永不告知的平台（默认 `api_server` 与 `webhook`）。

```json
{
  "platforms": {
    "support": {
      "platform": "telegram", "enabled": true, "session_id": "main",
      "credential_refs": { "token": "LUCKY_GATEWAY_SUPPORT_TOKEN" },
      "home_channel": { "platform": "support", "chatId": "-1001234567890", "name": "support" },
      "reply_to_mode": "first", "extra": { "allow_from": "12345,67890" }
    }
  },
  "session_reset": { "mode": "idle", "atHour": 4, "idleMinutes": 1440, "notify": true, "notifyExcludePlatforms": ["api_server", "webhook"] }
}
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `platform` | 必填 | 本实例运行的适配器类型；缺少它的条目会让加载大声失败 |
| `enabled` | `false` | 是否连接本实例；禁用时报告 `disabled`，不打开任何连接 |
| `session_id` | 未设 | 本实例所有聊天共用的会话。未设 → 下一条入站消息经宿主的会话接缝创建一个，并把返回的 id 绑定到这里 |
| `credential_refs` | `{}` | 密钥槽 → 凭据引用。存储值永远不会是一个引用：槽名由实例 id 推导，宿主接缝的环境层也对同一个名字作答 |
| `home_channel` | — | 未指名聊天的投递或通知的默认目的地（`chatId`） |
| `reply_to_mode` | `first` | 平台支持时的回复线程：`off` / `first` / `all` |
| `gateway_restart_notification` | `false` | 冷启动或手动重连成功时，在该实例对话的聊天里发一条通知；自动的传输重连永不通知 |
| `typing_indicator` / `typing_status_text` | `true` / — | 传给适配器的按实例输入状态设置；有输入状态接缝的平台会在回合运行期间发送提示 |
| `auto_tts` | `false` | 用语音消息回复语音消息：回复本身经会话角色自己的引擎（角色卡的 `ttsEngine`，否则当前引擎）用角色卡的 `ttsVoice` 合成，先于文本发出，文本仍然会发（Telegram 把它作为语音消息的说明文字）。无法合成时回复保持普通文本。`/voice` 模式优先于它 |
| `voice_modes` | 未设 | `/voice` 命令按聊天设置的模式：chat id → `off` / `voice_only` / `all`。不在表中的聊天跟随 `auto_tts` |
| `stt_enabled` | `true` | 转写入站语音消息，让 agent 读到内容而不是占位符。识别由宿主的 STT 服务回调完成（默认提供方把模型缓存在 `~/.lucky/voice-models/`，首次使用时下载缺失模型）；无法转写的片段保留占位符而不是转写 |
| `stt_echo_transcripts` | `true` | 把原始转写作为一条短消息回显到聊天，让发送者看到被听到的内容 |
| `extra` | `{}` | 适配器专属设置。`allow_from` 列出允许驱动本实例的用户 id。Discord 的语音频道还读两个：`voice_channel_inactivity_timeout_seconds`（默认 300，`0` 关闭）与 `voice_playback_timeout_seconds`（默认 120） |

### 本包提供什么

- **引擎生命周期。** `initGateway()`、`shutdownGateway()`、`getAdapter(instanceId)` / `getConnectedInstances()` 的实时注册表，以及供插件提供适配器的 `registerPlatform(type, factory)`。
- **入站路径。** `dispatchInbound(msg, onDelta?)` —— 发送者准入、待决停泊的裁决、然后驱动回合（空增量标记两个 assistant 段落的断点）；`deliverReply(msg, reply, sink?)` —— 流式收尾、媒体、然后是文本。
- **投递。** `deliver(target, content, replyTo?)` 配合 `parseDeliveryTarget` 的 `platform[:chat_id[:thread_id]]`、`origin` 与 `local`；`sendWithRetry` 给每次发送 3 次尝试（1s/2s 退避），永久失败与超时不重试，并等待服务器要求的 `retry after`。
- **停泊机制。** `noteTurn` / `clearTurn` / `turnTargetOf` / `gatewayInstanceOf`（回合归属）、`parkTargetOf`（会话上的停泊属于哪个聊天）、`takeVerdict`（把一条入站聊天消息吃成答案）、`parkTimeoutOf`、`relay` / `relayQuestions`、提示渲染与审批选项语法。集成的瀑布监听器调用这些；引擎自己从不安装监听器。
- **快照、配置与凭据。** `getGatewayStatus()`、`loadGatewayConfig()`、`gatewayConfigExists()`、`readGatewayConfigFile()`、`writeGatewayConfigDocument()`、`secretRef()`、`credentialRefsOf()`、`resolveSecrets(host, instanceId, config)` 与 `secretSlotsOf(platform)`。
- **承载一切的服务。** `createGateway(host)` 返回 `status`、`logs`、`config`、`updateConfig`、`reconnect`、`setSessionBinding`、`resetSession`、`send`、`credentialRef`、`credentialValue`、`setCredential`、`turnTargetOf`、`voiceTargetOf`、`voiceModeOf`、`setVoiceMode`、`voiceChannelJoin`、`voiceChannelLeave`、`voiceChannelInfo`、`handleWebhook(request)`、`handleFeishu(request, instanceId?)` 与 `inbound(source, text, attachments?)`。控制台面是 provider 服务端的 `gateway.*` RPC 命名空间；入站仍是 HTTP：`/hooks/webhook/*`、`/hooks/feishu/webhook` 与 `/hooks/feishu/:instance/webhook`。

### 可观察的成功与失败

一台坏掉的平台从不阻塞其它平台：每次连接在自己的 try/catch 里运行并落进状态表，网关因此保持部分在线，控制台显示哪个实例失败以及原因。声明了引用却没有值的凭据会以警告解析为未设置，而不是让连接失败 —— 但 `resolveCredential` 抛错的宿主会让每个声明了凭据的实例大声失败。开了重启通知的实例在每次冷启动或手动连接成功时，向它最后对话的聊天（否则 home channel）发一行通知；两个聊天都不知道时没有可通知的地方。`allow_from` 不放行的发送者会被记警告并收到一条回绝消息；一分钟内的重复不再作答。回答待决停泊的消息会被吃成裁决（不开启回合）；其它消息开启回合。自行死亡的传输经 `onTransportLost` 上报，把实例从已连接集合中移除 —— 发送因此大声失败而不是落空 —— 并安排重连：指数退避加全抖动，1s 到 60s，刻意静默。手动 `reconnect` 会替换已安排的重连链。仍在等待凭据或传输的连接，如果遇到网关关闭或被更新的连接取代，会被断开而不是发布，因此一个实例不会保留两条 socket，也不会把同一条入站分发两次。QQ 的重复消息拒绝属于永久发送失败，永不再重试。无法加载或被平台拒绝的媒体保留文本引用；单条上限 8 MB。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

### 设计理念

- **按实例，不按平台。** 注册表、状态表、指标与会话绑定全部以实例 id 为键；适配器类型藏在条目内部。因此两台 Telegram 机器人处处是两行，`SessionSource.platform` 回传的也是实例 id。
- **引擎是引擎中立的。** 它需要 agent 提供的每个事实都在 `GatewayHostPort` 上 —— 会话、回合、日志活动、凭据。模块不导入任何 agent；集成方的适配器提供端口，并拥有瀑布监听器、`/voice` 命令与路由。
- **回合是宿主的，停泊属于发起它的聊天。** 引擎从不运行循环：`dispatchInbound` 把实例绑定到会话（未绑定时经宿主创建一个）、记录回合归属、转写语音、准入媒体并调用 `host.turn`。中继只回答当前由 gateway 回合驱动的会话，且来自该回合发起的聊天；其它会话一律落回 agent 自己的链路。同一份归属 —— `turnTargetOf` —— 发布在服务上，其它表面来问它而不是各存一份。
- **对话状态不是 lucky 的。** 绑定的会话 id 就是全部持久状态 —— 重置就是丢掉它，因为宿主的日志只追加，重新开始就是一个新会话。

### 源文件地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 引擎：适配器注册表、连接/断开/重连、入站分发、`deliver`/`deliverReply`、指标、重启通知、会话重置策略、语音模式，以及 `createGateway(host)` |
| [`src/parks.ts`](src/parks.ts) | 停泊机制：回合归属、每实例一个停泊的保持与截止时间、提示渲染、回复解析、无规则层的中继 |
| [`src/types.ts`](src/types.ts) | 数据模型：`PlatformConfig`、`GatewayConfig`、`SessionResetPolicy`、`SessionSource`、`DeliveryTarget` 与 `parseDeliveryTarget`、`SendResult`、`InboundMessage` / `InboundAttachment` |
| [`src/config.ts`](src/config.ts) | `~/.lucky/gateway.json` 加载/保存、磁盘方言、凭据引用名推导 |
| [`src/secrets.ts`](src/secrets.ts) | 宿主凭据接缝的结构面、按平台的槽位表、每次连接时的解析 |
| [`src/streaming.ts`](src/streaming.ts) | 渐进编辑 sink：一条平台消息的节流编辑、一个 assistant 段落一条消息（空增量封口）、按类型长度上限、任何编辑失败时折叠为单次发送 |
| [`src/markdown.ts`](src/markdown.ts) | `chunkMarkdown`（感知围栏的切分与 `(i/n)` 指示）与 Telegram MarkdownV2 转换/剥离 |
| [`src/media.ts`](src/media.ts) | 从回复文本抽取媒体（`MEDIA:<path>` 标签、markdown 图片、裸路径/URL）、扩展名到发送器的划分、带大小上限的字节加载、入站附件拆成回合的 image/file 输入 |
| [`src/base-adapter.ts`](src/base-adapter.ts) | `BasePlatformAdapter` —— 每个平台实现的连接器契约、可选的语音频道半边、`PlatformAdapterFactory` |
| [`src/voice-audio.ts`](src/voice-audio.ts) | 语音频道音频转换：合成片段解码为 48 kHz 立体声 s16le，libopus 编码的唯一形状 |
| [`src/transcribe.ts`](src/transcribe.ts) | 入站语音 → 文字，走宿主的 STT 服务回调，含 hermes 的占位与去重边界 |
| [`src/crypto.ts`](src/crypto.ts) | `secretEquals` —— 回调与 webhook 签名的常量时间比较 |
| [`src/logger.ts`](src/logger.ts) | 作用域日志：控制台日志查看器读取的 400 条内存环，每条同时转发给规范进程日志 |
| [`src/platforms/telegram.ts`](src/platforms/telegram.ts) | Bot API 长轮询、带纯文本回退的 MarkdownV2 发送、媒体上传、`editMessageText` 流式编辑 |
| [`src/platforms/discord.ts`](src/platforms/discord.ts) | Gateway WebSocket 与心跳、REST 发送、输入状态、消息编辑，以及语音频道（经 `@discordjs/voice` 加入/朗读/离开/空闲断开） |
| [`src/platforms/feishu.ts`](src/platforms/feishu.ts) | Webhook 模式回调与签名校验、`tenant_access_token` 刷新、媒体拉取、消息编辑 |
| [`src/platforms/qqbot.ts`](src/platforms/qqbot.ts) | OAuth + WebSocket 网关、markdown 消息类型、被动回复回退、媒体上传 |
| [`src/platforms/wecom.ts`](src/platforms/wecom.ts) | 企业微信 AI Bot 双向 socket、`req_id` 关联发送 |
| [`src/platforms/dingtalk.ts`](src/platforms/dingtalk.ts) | 钉钉 Stream socket 加每条消息的 `session_webhook` 回复端点 |
| [`src/platforms/weixin.ts`](src/platforms/weixin.ts) | iLink HTTP 长轮询、按对端的 `context_token` 回显 |
| [`src/platforms/webhook.ts`](src/platforms/webhook.ts) | 通用 webhook 路由：`extra.routes` 匹配、对原始 body 的 HMAC-SHA256、提示模板、agent 或仅投递 |

### 分发、停泊与重置

`dispatchInbound` 是每个适配器调用的漏斗：计数消息、准入或回绝发送者、给待决停泊吃掉文本作为裁决的机会，然后才驱动回合。回合在第一条消息运行**之前**把实例绑定到会话 —— 事后再绑会让第二条首消息跑在它永远无法所在的另一个会话里 —— 当宿主因为绑定会话中途被删而返回不同 id 时重新绑定。集成的停泊监听器前置在 agent 的瀑布上并调用 `parkTargetOf`；它送不到的一律下放。`instrumentOutbound` 包装适配器的 `send`（及其媒体发送器），因此每次发送 —— 包括适配器自己发的 —— 都获得重试策略、计数与投递日志行。

重置时钟是宿主自己的：绑定会话的日志给每个事件打时间戳，因此最后事件时间就是最后活动时间，重启后读回来而不是相信一个重载就会丢失的 lucky 侧时钟。每个实例算出一个绝对到期时刻、对准一个定时器，触发的空闲截止会先重读日志再行动；每日模式对准配置小时的下一次出现。重置丢掉绑定，并在 `notify` 允许且平台未被排除时，告知实例最后对话的聊天。
</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`plugins/lucky-gateway/src/index.ts`](../../../plugins/lucky-gateway/src/index.ts) —— dsh 适配器：端口、`gateway` 服务与启动门。
- [`plugins/lucky-gateway/src/parks.ts`](../../../plugins/lucky-gateway/src/parks.ts) —— dsh 的 `approval/request` 与 `user-questions/request` 监听器。
- [`packages/dsh/core/src/gateway-bridge.ts`](../../dsh/core/src/gateway-bridge.ts) —— `agentBridge`：dsh 端口调用的会话创建与回合驱动。
- [`packages/api/server/src/routes/org/gateway.ts`](../../api/server/src/routes/org/gateway.ts) —— 委托给服务的 webhook 与飞书 HTTP 挂载；控制台 `gateway.*` RPC 处理器在 [`packages/api/server/src/rpc/org.ts`](../../api/server/src/rpc/org.ts)。

-----

<a id="model-experience"></a>
## 模型体验

本包不贡献任何提示词段落、不注册任何工具。模型仍然看到对话：被放行的消息作为回合的提示文本到达，其附件作为附件块随同一回合 —— 位图作为原生 image 块，其它内容逐字提交到宿主的附件存储，其句柄给出保存路径供模型自己的文件工具读取。只有字节从未到达的附件才会以方括号行命名。没有任何东西告诉模型消息来自哪里。停泊无论走哪条路都是 agent 自己的请求 —— 模型看到的是任何其它表面都会产生的裁决，而不是背后的聊天流量。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **没有面向模型的表面** —— agent 无法主动发起聊天消息。回复只回答开启回合的入站消息，`send` 是服务/API 调用而不是工具。
- **按实例，不按聊天** —— 每个实例服务的所有聊天共用一个对话，因此第二个停泊、离线实例的停泊、发送被拒的停泊都下放给 agent 自己的链路，且每个实例同时只有一个停泊。
- **自动重连永不通知** —— 只有冷启动或手动重连能发重启通知，因为抖动的 socket 会把它变成垃圾消息；通知还需要知道一个聊天。
- **流式取决于平台** —— 只有带编辑接缝的适配器（telegram、discord、feishu）显示渐进回复；qqbot、weixin、wecom、dingtalk 与 webhook 只发一次最终消息，第一次编辑失败时 sink 也折叠到该路径。
- **重置不是删除，其时钟需要可读日志** —— 丢掉绑定后对话仍在列表里；未绑定的实例或读不到日志的宿主会让空闲时钟保持未武装。
- **发送者准入是可选开启的** —— 不列任何人的实例放行所有人，列出的 id 与平台自己的用户 id 比较。
- **`INSECURE_NO_AUTH` 跳过 webhook HMAC** —— 该哨兵值被原样接受，路由对任何能访问 API 端口的人开放。
- **语音频道只有出站且仅限 Discord** —— 机器人在语音频道里说话，不收听。只有 Discord 适配器有语音，空闲计时器的 `off` 保护按聊天生效。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>供维护者参考的工作上下文 —— 点击展开</summary>

引擎是同一形状的 Python 网关的 TypeScript 移植，文件头仍写着每个模块移植自哪个对应物。所有引擎状态都是模块级的（适配器表、状态、指标、重连定时器、重置定时器、待决停泊），由 `createGateway(host)` 一次性设定；每个进程一个引擎，重新绑定它的适配器（宿主重启）只替换端口而不丢状态。`index.ts` 与 `parks.ts` 互相导入 —— parks 需要实时适配器注册表，index 需要回合归属 —— ESM 能处理这个环，因为所有跨模块调用都发生在模块求值之后。适配器包拥有瀑布监听器、规则层与凭据写入；引擎只拥有它们调用的机制，因此这里不得导入任何 agent 引擎。
</details>
