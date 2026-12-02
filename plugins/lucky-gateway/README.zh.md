---
description: "Lucky 在 dsh 侧的消息网关引擎 —— 按实例的平台适配器、入站分发、投递、停泊中继、重启通知，以及控制台读取的 luckyGateway 服务。"
kind: "package-reference"
---

# @lucky/dsh-gateway

[English](README.md) | 中文

## Summary

`@lucky/dsh-gateway` 是 lucky 所有消息平台背后的引擎。每个配置好的**实例**就是一台机器人 —— 一个适配器类型（`telegram`、`discord`、`feishu`、`wecom`、`dingtalk`、`weixin`、`qqbot`、`webhook`）加上这台机器人自己的行为方式 —— 而每个实例驱动一个 dsh 会话。本包拥有适配器注册表及其生命周期、入站路径（被放行的消息经后端的 `luckyAgentBridge` 变成一个回合，与聊天路由同一条接缝）、出站路径（一个被包装过的 `send`，统一的重试策略、媒体抽取与按平台切分）、dsh 审批与提问两类停泊在聊天侧的中继，以及控制台读取的 `luckyGateway` 服务。Discord 也是唯一带语音频道的适配器：`/voice channel` 让机器人进入调用者所在的频道，此后朗读的回复直接播进频道而不再作为语音消息发出；`/voice leave` 或配置的空闲超时把它请出来。入站按 hermes 适配器的方式去重：消息 id 抑制 5 分钟（1000 条上限），同一 chat/发送者的重复语音转写按 12 秒窗口抑制，每个实例只保留一条活连接。只有 gateway 消息真正发起的回合，其审批/ask 才中继到该聊天；问题在哪个 chat 展示，回复就在哪里被认作裁决。实例来自 `~/.lucky/gateway.json`；密钥值从不落在那里 —— 实例只声明凭据引用，适配器在连接时通过 dsh 凭据接缝解析它们。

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

该行由 bundle patch 声明（`lucky-gateway` → `@lucky/dsh-gateway`），本包是它挂载的引擎。`apply()` 发布 `luckyGateway` 服务；当 `~/.lucky/gateway.json` 存在时启动引擎：每个启用的实例在后台连接，因此慢的或坏掉的平台不会拖住别的任何东西。启动会先等凭据提供方（`ctx.inject(['credentials'])`）再做第一次配置读取 —— 两行是并发生效的，严格读取会把仍在初始化的服务看成不存在；之后的每一次连接也都走这条接缝。

### 何时选用

当一段对话应该来自聊天平台而不是窗口时，就该用它；`enabled: false` 的实例、或根本不存在配置文件时，不连接任何东西。这里不是添加平台的地方：新适配器是一个经 `registerPlatform` 交给注册表的类 —— 内置的七个正是这样到来的，各自惰性导入，因此缺少某个可选依赖只让它自己不可用 —— 而 `Platform` 类型里的其它名字没有实现，实例若指名它们会报告 `no adapter registered for "…"`。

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
| `session_id` | 未设 | 本实例所有聊天共用的 dsh 会话。未设 → 下一条入站消息经 dsh 的会话接缝创建一个，并把返回的 id 绑定到这里 |
| `credential_refs` | `{}` | 密钥槽 → 凭据引用。存储值永远不会是一个引用：槽名由实例 id 推导，接缝的环境层也对同一个名字作答 |
| `home_channel` | — | 未指名聊天的投递或通知的默认目的地（`chatId`） |
| `reply_to_mode` | `first` | 平台支持时的回复线程：`off` / `first` / `all` |
| `gateway_restart_notification` | `false` | 冷启动或手动重连成功时，在该实例对话的聊天里发一条通知；自动的传输重连永不通知 |
| `typing_indicator` / `typing_status_text` | `true` / — | 按实例的输入状态设置，随实例带到适配器；有输入状态接缝的平台会在回合进行中发送提示 |
| `auto_tts` | `false` | 用语音消息回复语音消息：回复本身经该会话角色自己的引擎（卡上的 `ttsEngine`，没有则用当前激活引擎）、以卡上的 `ttsVoice` 合成后先于文本发出，文本照发（Telegram 上文本作为语音消息的 caption）。对应 hermes 的 `voice.auto_tts`；合成无法完成时回复仍以普通文本发出。下面的 `/voice` 模式优先于它 |
| `voice_modes` | 未设 | `/voice` 命令设定的按聊天模式：聊天 id → `off` / `voice_only` / `all`（语音进→语音出，或每条回复都朗读）。不在表里的聊天由 `auto_tts` 决定。对应 hermes 的 `_voice_mode`，其键是 `<platform>:<chat_id>` —— 本条目提供其中的实例那一半 |
| `stt_enabled` | `true` | 转写入站的语音消息，让 agent 读到说了什么，而不是拿到一个占位。识别器就是桌面那套（模型在 `~/.lucky/voice-models/`），本机没下过的模型会在首次使用时下载；转写不了的片段保留占位符而不是转写结果——有意不写原因，因为写进历史的理由会让模型从此一直主动提供配置建议。对应 hermes 的 `stt_enabled` |
| `stt_echo_transcripts` | `true` | 把原始转写作为一条短消息回显到聊天里，让发送者看到自己被听成了什么。对应 hermes 的 `stt_echo_transcripts` |
| `extra` | `{}` | 适配器专属设置。`allow_from` 列出被放行驱动本实例的用户 id。Discord 的语音频道另读两项：`voice_channel_inactivity_timeout_seconds`（默认 300，`0` 关闭自动断开）与 `voice_playback_timeout_seconds`（默认 120，等待一段音频播完的下限） |

### gateway 提供的能力

- **引擎生命周期。** `initGateway()`、`shutdownGateway()`、经 `getAdapter(instanceId)` 与 `getConnectedInstances()` 读取的连接注册表，以及给插件自带适配器用的 `registerPlatform(type, factory)`。
- **入站路径。** `dispatchInbound(msg, onDelta?)` —— 发送者放行、在途停泊的裁定，然后是回合（空增量即两段助手回复之间的断点）；`deliverReply(msg, reply, sink?)` —— 流的收尾、媒体，然后是文本。
- **投递。** `deliver(target, content, replyTo?)` 配合 `parseDeliveryTarget` 的 `platform[:chat_id[:thread_id]]`、`origin` 与 `local`；`sendWithRetry` 给每次发送 3 次尝试（1s/2s 退避），对永久性失败与超时不重试，遇到服务端要求的 `retry after` 就等它。
- **快照、配置与凭据。** `getGatewayStatus()`、`getGatewayLogs()`（内存环）、`loadGatewayConfig()`、`gatewayConfigExists()`、`readGatewayConfigFile()`、`writeGatewayConfigDocument()`、`secretRef()`、`credentialRefsOf()`、`resolveSecrets(seam, instanceId, config)` 与 `secretSlotsOf(platform)`。
- **统辖以上一切的服务。** `status`、`logs`、`config`、`updateConfig`、`reconnect`、`setSessionBinding`、`resetSession`、`send`、`credentialRef`、`credentialValue`、`inbound`、`handleWebhook`、`handleFeishu` —— HTTP 面则由后端声明：控制台用的 `/api/v1/gateway/*`，入站用的 `/api/v1/webhook/*` 与 `/api/v1/feishu/webhook`（以及 `/api/v1/feishu/:instance/webhook`）。

### 可观测的成功与失败

一个坏平台永远不阻塞其它平台：每次连接都跑在自己的 try/catch 里并落进状态表，因此网关保持部分可用，控制台能显示哪个实例失败、为什么。声明了却背后没有值的凭据会以"未设 + 一条 warn"收场，而不是让连接失败 —— 但若宿主完全没有组合凭据接缝，每个声明了凭据的实例都会大声失败。开启重启通知的实例，每次冷启动或手动连接成功时会往它最后对话过的聊天（否则是 home channel）发一行 `◐ 网关已重启，连接已恢复。`；两者都不知道时就没有东西可通知。`allow_from` 不放行的发送者会被拒绝：记一条 warn，并回一条消息告诉发送者本人 —— 一分钟内的重复不作答，因此刷屏无法把拒绝本身变成中继。应答在途停泊的消息会被当作裁定消费掉（不开启回合），其它任何消息都开启一个回合。自行死亡的传输经 `onTransportLost` 上报，该实例随即从已连接集合中摘除 —— 于是发送会大声失败而不是石沉大海 —— 并安排一次重连：指数退避加满抖动，1 秒到 60 秒，按设计保持静默。没有任何东西探测活着的实例，因此静默死亡只有在发送失败或适配器上报时才被发现，而手动 `reconnect` 会替换掉已安排的重连链。加载不了、或被平台拒绝的媒体会以文本形式保留其引用；单项字节上限 8 MB。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

### 设计理念

- **按实例，而不是按平台。** 注册表、状态表、计数与会话绑定全部以实例 id 为键，适配器类型只存在于条目内部。这正是两台 Telegram 机器人在各处都是两行的原因，也是 `SessionSource.platform` 在回程上携带实例 id 的原因。
- **回合是 dsh 的，停泊属于提出它的聊天。** 引擎从不自己跑循环：它把文本（以及被准入的图片）交给后端的 `luckyAgentBridge`，由后者驱动 `invoke` —— 与聊天路由同一个入口 —— 而会话经 dsh 自己的会话控制器创建，因此没有任何 lucky 侧代码会铸造出删除后还能借尸还魂的 id。中继只为一个当前正被网关回合驱动的会话作答，并且从该回合来源的那个聊天作答；其它会话一律落回 dsh 自己的链。同一个主张 —— `turnTargetOf`，某个会话在途回合所属的实例与入站消息 —— 也发布在服务上，因此其他任何需要知道"这段对话发生在哪里"的表面都向它询问、而不是各自留一份：跟随该会话的窗口会把平台的回复流式显示，但不会出声。
- **对话状态不是 lucky 的。** 绑定的会话 id 就是全部持久状态 —— 重置就是丢掉它，因为 dsh 的日志只追加，重新开始就是新开一个会话。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 引擎：适配器注册表、连接/断开/重连、入站分发、`deliver`/`deliverReply`、计数、重启通知、会话重置策略，以及 `luckyGateway` 服务 |
| [`src/types.ts`](src/types.ts) | 数据模型：`PlatformConfig`、`GatewayConfig`、`SessionResetPolicy`、`SessionSource`、`DeliveryTarget` 与 `parseDeliveryTarget`、`SendResult`、`InboundMessage` / `InboundAttachment` |
| [`src/config.ts`](src/config.ts) | `~/.lucky/gateway.json` 的读写、磁盘方言，以及推导出的凭据引用名 |
| [`src/secrets.ts`](src/secrets.ts) | 凭据接缝的结构化接口、按平台的槽列表，以及按连接解析 |
| [`src/parks.ts`](src/parks.ts) | 审批 / 提问中继：提示渲染、回复解析、每实例单停泊的持有与其截止时间 |
| [`src/streaming.ts`](src/streaming.ts) | 渐进式编辑槽：对同一条平台消息做节流编辑、一段助手回复一条消息（空增量即封段）、按类型的长度上限、任何编辑失败即退化为一次普通发送 |
| [`src/markdown.ts`](src/markdown.ts) | `chunkMarkdown`（感知代码围栏的切分，带 `(i/n)` 指示）与 Telegram MarkdownV2 的转换与还原 |
| [`src/media.ts`](src/media.ts) | 从回复文本抽取出站媒体（`MEDIA:<path>` 标签、markdown 图片、裸路径/URL）、按扩展名分派发送器（图片 / 语音 / 视频 / 文件）、带大小上限的字节加载，以及入站附件拆成 bridge 的 image/file 输入 |
| [`src/base-adapter.ts`](src/base-adapter.ts) | `BasePlatformAdapter` —— 每个平台都要实现的连接器契约、其中可选的语音频道部分（没有语音频道的平台不实现），以及 `PlatformAdapterFactory` |
| [`src/voice-audio.ts`](src/voice-audio.ts) | 语音频道的音频转换：把合成好的音频解码成 48 kHz 立体声 s16le —— libopus 唯一接受的形状 |
| [`src/crypto.ts`](src/crypto.ts) | `secretEquals` —— 用于回调与 webhook 签名的常量时间比较 |
| [`src/logger.ts`](src/logger.ts) | 带作用域的日志器：控制台日志查看器读的 400 条内存环，且每条都转发进规范进程日志 |
| [`src/platforms/telegram.ts`](src/platforms/telegram.ts) | Bot API 长轮询、带纯文本回退的 MarkdownV2 发送、媒体上传、`editMessageText` 流式编辑 |
| [`src/platforms/discord.ts`](src/platforms/discord.ts) | 带心跳的 Gateway WebSocket、REST 发送、输入状态、消息编辑，以及语音频道（经 `@discordjs/voice` 加入 / 朗读 / 离开 / 空闲断开，接在本适配器自己的 Gateway socket 上） |
| [`src/platforms/feishu.ts`](src/platforms/feishu.ts) | webhook 模式回调与签名校验、`tenant_access_token` 刷新、媒体拉取、消息编辑 |
| [`src/platforms/qqbot.ts`](src/platforms/qqbot.ts) | OAuth + WebSocket 网关、markdown 消息类型、被动回复失效时退化为主动发送、媒体上传 |
| [`src/platforms/wecom.ts`](src/platforms/wecom.ts) | 企业微信 AI Bot 的双向 socket，按 `req_id` 关联的发送 |
| [`src/platforms/dingtalk.ts`](src/platforms/dingtalk.ts) | 钉钉 Stream socket，加上每条消息自带的 `session_webhook` 回复端点 |
| [`src/platforms/weixin.ts`](src/platforms/weixin.ts) | iLink HTTP 长轮询、按对端回显 `context_token` |
| [`src/platforms/webhook.ts`](src/platforms/webhook.ts) | 通用 webhook 路由：`extra.routes` 匹配、对原始报文做 HMAC-SHA256、提示词模板、走 agent 或仅投递 |

### 分发、停泊与重置

`dispatchInbound` 是每个适配器都会调用的漏斗：计入消息、放行或拒绝发送者、给在途停泊一次把该文本当作裁定的机会，然后才驱动回合。回合会在第一条消息运行**之前**把实例绑定到会话 —— 绑定晚了会留下第二条"首条消息"跑在实例永远到不了的另一个会话里 —— 并在桥因绑定的会话被删除而返回了另一个 id 时重新绑定。`parks.ts` 把两个应答器**前置**注册在 dsh 的 `approval/request` 与 `user-questions/request` 瀑布上，因为 dsh 的 api-remotes 转发器组合在每一个 bundle 插件之前，否则它会为一个没人看的窗口抢走纯聊天会话的停泊；任何投递不出去的中继都会调用 `next()`。审批提示给出与窗口相同的三个选项，回复其中一项即成为 dsh 自己的裁定，`允许始终` 经窗口用的同一个 `rememberApproval` 持久化规则，而回复不是任何一个选项时问题会被重复。问题在十分钟内无人作答即按未作答收场；规则层先被查询，因此被拒绝的调用永远不会拿去问人。出站方向，`instrumentOutbound` 包装适配器的 `send`（以及 `sendImage`），使每一次发送 —— 包括适配器自己发出的那些 —— 都得到同一套重试策略、计数与投递日志行。

重置时钟用的是 dsh 自己的：绑定会话的日志为每个事件打时间戳，因此最后一个事件的时间就是最后一次活动，重启后读回它，而不是相信一份 reload 就会丢失的 lucky 侧时钟。每个实例只计算一个绝对到期时刻，并让一个定时器瞄准它；空闲期限触发时会先重读日志再行动，因为进行中的回合可能已经把时钟推后了；每日模式则在配置小时的下一次到来时布防。重置就是丢掉绑定，并在 `notify` 允许、平台未被排除时告知该实例最后对话过的聊天 —— 与重启通知用的是同一个聊天。
</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`packages/boot/bootstrap/src/setup.ts`](../../packages/boot/bootstrap/src/setup.ts) —— `luckyAgentBridge`：入站路径调用的会话创建与回合驱动。
- [`packages/api/server/src/routes/org/gateway.ts`](../../packages/api/server/src/routes/org/gateway.ts) —— 委托给该服务的 `/api/v1/gateway/*`、webhook 与飞书挂载。
- [`packages/permissions/permissions/src/match.ts`](../../packages/permissions/permissions/src/match.ts) —— 停泊中继在问人之前先查询的 `matchPermissionPattern` / `rememberApproval`。
- [`packages/client/ui-settings/src/gateway/platform-form.tsx`](../../packages/client/ui-settings/src/gateway/platform-form.tsx) —— 面向同一份配置的控制台表单，含重启通知开关。

-----

<a id="model-experience"></a>
## 模型体验

本包不贡献任何东西 —— 网关不提供提示词段，也不注册任何工具。模型仍然看得到对话：被放行的消息作为回合的提示词文本抵达，附件随同一个回合以 dsh 附件块同行 —— 位图是原生 image 块，其余按原样提交进附件存储，其句柄给出保存路径供模型自己的文件工具读取；只有字节根本没拿到的附件才留一行方括号说明。模型看不到聊天本身，也没有任何东西告诉它消息来自哪里（`SessionContext` 只是被导出的一个类型，没有东西把它组合进回合）。停泊无论如何都是 dsh 自己的请求 —— 模型看到的是任何其它界面都会产生的裁定，而不是产生该裁定的聊天往来。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制描述网关今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **没有面向模型的接口** —— agent 无法主动发起聊天消息。回复永远只回答开启该回合的那条入站消息，而 `luckyGateway.send` 是服务/API 调用而非工具；发往另一个聊天的消息只能来自控制台。
- **按实例，而非按聊天** —— 一个实例服务的所有聊天共用同一段对话，因此第二个停泊、离线实例的停泊、或发送被拒的停泊都会委托给 dsh 自己的链（对纯聊天会话即失败关闭），且每实例同时只能有一个停泊在途。
- **自动重连永不通知** —— 只有冷启动或手动重连成功才会发重启通知，因为抖动的 socket 否则会把通知变成刷屏；通知还必须先有一个已知聊天（实例对话过的，或它的 home channel）。
- **流式取决于平台** —— 只有带编辑接缝的适配器（telegram、discord、feishu）会显示渐进式回复；qqbot、weixin、wecom、dingtalk 与 webhook 都只做一次最终发送，而槽在第一次编辑失败时就退化为这条路。
- **重置不是删除，且它的时钟需要可读的日志** —— 丢掉绑定之后那段对话仍然列出（dsh 的日志只追加，这里不做任何归档）；未绑定的实例、存储里已不存在的会话，或没有会话查询引擎的宿主，都会让空闲时钟无法布防（记一条 warn），`idle` 与 `both` 在那里就静默地什么也不做。
- **发送者放行是选择加入的** —— 谁都不列的实例放行所有人；列表里的 id 与该平台自报的用户 id 比较，因此平台不上报用户 id 时即不受限。
- **`INSECURE_NO_AUTH` 会跳过 webhook HMAC** —— 该哨兵值被原样接受，此后只要能连上 API 端口，谁都能打这条路由。
- **语音频道只有出站、且只有 Discord** —— 机器人在语音频道里说话，但不听：lucky 没有服务端 STT，所以频道里的语音没有任何转写路径、静音/正在说话的状态也不上报，`/voice channel` 只能手打而不能靠嘴说。只有 Discord 适配器有语音；加入还要求调用者本人就在某个语音频道里（机器人启动时已在频道里的成员，靠连接时 Discord 下发的服务器状态找到）；空闲超时的 `off` 守卫按聊天生效 —— 设过 `/voice off` 的聊天会一直留在频道里，不因超时断开。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是面向维护者的工作上下文，明确不具备权威性 —— 已发布的行为与限制以上文各节及代码为准。引擎是同形状 Python 网关的 TypeScript 移植，各文件头部至今仍写着自己移植自哪个对应物。所有引擎状态都是模块级的（适配器映射、状态、计数、重连定时器、在途停泊），因此是进程全局、随启动而生的：没有任何东西按宿主分键，宿主重启会从配置重建它。停泊应答器必须保持前置，并且每一条投不出去的路径都必须 `next()` —— 否则会悄悄抢走它并不拥有的会话的停泊。Discord 语音是网关唯一没有手写的一处：语音那条线由 `@discordjs/voice` 拥有（它自己的 WebSocket、UDP、RTP，以及 DAVE 端到端加密 —— 正是后者让那条线成了一门协议而不只是一套 API），编码器用 `opusscript`、音频解码用 WASM 版 MP3 解码器 —— 它唯一的原生件是 `@snazzah/davey` 的按平台预编译包，pnpm 只为宿主平台安装。

</details>
