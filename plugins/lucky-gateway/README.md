---
description: "Lucky's messaging gateway engine on the dsh side — per-instance platform adapters, inbound dispatch, chat delivery, the park relay, restart notices, and the luckyGateway service the console reads."
kind: "package-reference"
---

# @lucky/dsh-gateway

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-gateway` is the engine behind every messaging platform lucky talks through. Each configured **instance** is one bot — an adapter type (`telegram`, `discord`, `feishu`, `wecom`, `dingtalk`, `weixin`, `qqbot`, `webhook`) plus how that one bot behaves — and every instance drives one dsh session. The plugin owns the adapter registry and its lifecycle, the inbound path (an admitted message becomes a turn through the backend's `luckyAgentBridge`, the same seam the chat route uses), the outbound path (one instrumented `send` with one retry policy, media extraction and platform-sized chunking), the chat-side relay for dsh's approval and user-question parks, and the `luckyGateway` service the console reads. Discord is also the one adapter with voice channels: `/voice channel` sends the bot into the channel its caller sits in, where a spoken reply is played into the channel instead of sent as a voice message, and `/voice leave` — or the configured inactivity timeout — takes it out again. Inbound is deduplicated the way hermes' adapters do it: a message id is suppressed for 5 minutes (1000-entry cap), repeated voice transcripts for one chat/sender are suppressed over a 12-second window, and each instance keeps one live transport. Only a turn a gateway message starts relays its approval/ask parks into that chat; a park is answered in the chat it was shown in. Instances come from `~/.lucky/gateway.json`; secret values never do — an instance declares credential references, and the adapter resolves them at connect through the dsh credential seam.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The bundle patch declares the row (`lucky-gateway` → `@lucky/dsh-gateway`); this package is the engine it mounts. `apply()` publishes the `luckyGateway` service and, when `~/.lucky/gateway.json` exists, boots the engine: every enabled instance connects in the background, so a slow or broken platform delays nothing else. The boot waits on the credential provider (`ctx.inject(['credentials'])`) before its first config read, because the two rows apply concurrently and a strict read would see a still-initializing service as absent — the same seam every later connect resolves through.

### When to choose it

Use it when a conversation should arrive from a chat platform instead of a window; an instance with `enabled: false`, or a missing config file, connects nothing. It is not the place to add a platform: a new adapter is a class handed to the registry through `registerPlatform` — which is how the seven bundled ones arrive, each lazy-imported so a missing optional dependency only costs its own platform — and the `Platform` type's other names have no implementation, so an instance naming one reports `no adapter registered for "…"`.

### Instances

The file is keyed by **instance id**, never by adapter type, so several bots of one platform coexist; instance keys are the on-disk snake_case dialect, while `session_reset`'s fields are camelCase, which is what the console writes back. `session_reset` says when a conversation starts over: `mode` is `none` / `daily` / `idle` / `both`, `atHour` and `idleMinutes` the two thresholds, `notify` whether the chat is told, and `notifyExcludePlatforms` which platforms are never told (defaults `api_server` and `webhook`).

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

| Field | Default | Meaning |
|---|---|---|
| `platform` | required | Adapter type this instance runs; an entry without it fails the load loud |
| `enabled` | `false` | Connects the instance; a disabled one reports `disabled` and opens nothing |
| `session_id` | unset | The dsh session every chat of this instance talks in. Unset → the next inbound message creates one through dsh's session seam and binds the id it returns |
| `credential_refs` | `{}` | Secret slot → credential reference. A stored value is never a reference: the slot's name is derived from the instance id, and the seam's environment layer answers to that same name |
| `home_channel` | — | Default destination (`chatId`) for a delivery or notice that names no chat |
| `reply_to_mode` | `first` | Reply threading where the platform has it: `off` / `first` / `all` |
| `gateway_restart_notification` | `false` | A cold (re)connect success announces itself in the chat the instance talks to; an automatic transport reconnect never does |
| `typing_indicator` / `typing_status_text` | `true` / — | Per-instance typing settings carried to the adapter; the platforms with a typing seam send their indicator while a turn runs |
| `auto_tts` | `false` | Answer a voice message with a voice message: the reply itself is synthesized through the session character's own engine (`ttsEngine` on its card, else the active one) in that card's `ttsVoice` and sent ahead of the text, which still goes out (Telegram carries it as the voice message's caption). Hermes `voice.auto_tts`; a synthesis that cannot happen leaves the reply as ordinary text. The `/voice` mode below outranks it |
| `voice_modes` | unset | Per-chat modes the `/voice` command set: chat id → `off` / `voice_only` / `all` (voice in → voice out, or every reply spoken). A chat absent from the map follows `auto_tts`. Hermes `_voice_mode`, whose key is `<platform>:<chat_id>` — this entry supplies the instance half |
| `stt_enabled` | `true` | Transcribe a voice message that arrives, so the agent reads what was said instead of a placeholder. The recognizer is the desktop's own (`~/.lucky/voice-models/`), a model the machine has never fetched is downloaded on first use, and a clip nothing can transcribe keeps its placeholder instead of a transcript — deliberately without the reason, since a reason persisted in history has the model volunteering setup advice forever after. Hermes `stt_enabled` |
| `stt_echo_transcripts` | `true` | Send the raw transcript back into the chat as its own short message, so the sender sees what was heard. Hermes `stt_echo_transcripts` |
| `extra` | `{}` | Adapter-specific settings. `allow_from` lists the user ids admitted to drive the instance. Discord's voice channel reads two more: `voice_channel_inactivity_timeout_seconds` (default 300, `0` disables the auto-disconnect) and `voice_playback_timeout_seconds` (default 120, the floor for waiting out one clip) |

### What gateway gives you

- **Engine lifecycle.** `initGateway()`, `shutdownGateway()`, the live registry through `getAdapter(instanceId)` and `getConnectedInstances()`, and `registerPlatform(type, factory)` for a plugin-supplied adapter.
- **The inbound path.** `dispatchInbound(msg, onDelta?)` — sender admission, the pending park's verdict, then the turn (an empty delta marks the break between two assistant segments); `deliverReply(msg, reply, sink?)` — streaming finalize, media, then the text.
- **Delivery.** `deliver(target, content, replyTo?)` with `parseDeliveryTarget`'s `platform[:chat_id[:thread_id]]`, `origin` and `local`; `sendWithRetry` gives every send 3 attempts at 1s/2s backoff, skips retries on permanent failures and timeouts, and waits out a server-requested `retry after`.
- **The snapshot, the config and the credentials.** `getGatewayStatus()`, `getGatewayLogs()` (the in-memory ring), `loadGatewayConfig()`, `gatewayConfigExists()`, `readGatewayConfigFile()`, `writeGatewayConfigDocument()`, `secretRef()`, `credentialRefsOf()`, `resolveSecrets(seam, instanceId, config)` and `secretSlotsOf(platform)`.
- **The service fronting all of it.** `status`, `logs`, `config`, `updateConfig`, `reconnect`, `setSessionBinding`, `resetSession`, `send`, `credentialRef`, `credentialValue`, `inbound`, `handleWebhook`, `handleFeishu` — and the HTTP face is declared by the backend: `/api/v1/gateway/*` for the console, `/api/v1/webhook/*` and `/api/v1/feishu/webhook` (plus `/api/v1/feishu/:instance/webhook`) for inbound.

### Observable success and failures

One broken platform never blocks the others: every connect runs in its own try/catch and lands in the status map, so the gateway stays partially up and the console shows which instance failed and why. A declared credential with nothing behind it resolves as unset with a warning rather than failing the connect — but a host that composes no credential seam at all fails every instance that declares one, loud. An instance with the restart notice on sends one line to the chat it last talked to (else its home channel) each time a cold or manual connect succeeds; with neither chat known there is nothing to announce. An inbound message from a sender `allow_from` does not admit is refused with a logged warning and one message back to the sender; repeats inside a minute answer nothing, so a flood cannot turn the refusal itself into a relay. A message answering a pending park is consumed as the verdict (no turn); anything else starts one. A transport that dies on its own reports through `onTransportLost`, which drops the instance from the connected set — so a send fails loud instead of landing nowhere — and arms a reconnect: exponential with full jitter, 1s to 60s, silent by design. Nothing probes a live instance, so a silent death is noticed only when a send fails or the adapter reports it, and a manual `reconnect` replaces the armed chain. Media that cannot be loaded, or that the platform rejects, keeps its reference as text; the byte cap is 8 MB per item.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

- **Instances, not platforms.** The registry, the status map, the metrics and the session binding are all keyed by instance id; the adapter type lives inside the entry. That is why two Telegram bots are two rows everywhere, and why `SessionSource.platform` carries the instance id on the way back out.
- **The turn is dsh's, and parks belong to the chat that raised them.** The engine never runs a loop: it hands the text (and the admitted images) to the backend's `luckyAgentBridge`, which drives `invoke`, the same entry the chat route uses, and sessions are created through dsh's own session controller — so no lucky-side code mints an id that could return as a ghost after a delete. The relay answers only for a session a gateway turn is currently driving, from the chat that turn came from; every other session falls through to dsh's own chain. That same claim — `turnTargetOf`, the instance and inbound message a session's in-flight turn belongs to — is published on the service, so every other surface that has to know where a conversation is happening asks it rather than keeping a copy: the window that follows the session streams a platform's reply without voicing it.
- **Conversation state is not lucky's.** The bound session id is the whole durable state — a reset is dropping it, because dsh's log is append-only and starting over is a new session.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The engine: adapter registry, connect/disconnect/reconnect, inbound dispatch, `deliver`/`deliverReply`, metrics, restart notice, session-reset policy, and the `luckyGateway` service |
| [`src/types.ts`](src/types.ts) | The data model: `PlatformConfig`, `GatewayConfig`, `SessionResetPolicy`, `SessionSource`, `DeliveryTarget` and `parseDeliveryTarget`, `SendResult`, `InboundMessage` / `InboundAttachment` |
| [`src/config.ts`](src/config.ts) | `~/.lucky/gateway.json` load/save, the on-disk dialect, and the derived credential-reference name |
| [`src/secrets.ts`](src/secrets.ts) | The credential seam's structural face, the per-platform slot list, and per-connect resolution |
| [`src/parks.ts`](src/parks.ts) | The approval / user-question relay: prompt rendering, reply parsing, the one-park-per-instance hold and its deadline |
| [`src/streaming.ts`](src/streaming.ts) | Progressive-edit sink: throttled edits of one platform message, one message per assistant segment (an empty delta seals the current one), per-type length caps, collapse to a single send on any edit failure |
| [`src/markdown.ts`](src/markdown.ts) | `chunkMarkdown` (fence-aware splitting with `(i/n)` indicators) and the Telegram MarkdownV2 converter and stripper |
| [`src/media.ts`](src/media.ts) | Outbound media extraction from reply text (`MEDIA:<path>` tags, markdown images, bare paths/URLs), the extension-to-sender partition (image / voice / video / document), byte loading with the size cap, and the inbound attachment split into the bridge's image/file inputs |
| [`src/base-adapter.ts`](src/base-adapter.ts) | `BasePlatformAdapter` — the connector contract every platform implements, its optional voice-channel half (absent on a platform without voice channels), and `PlatformAdapterFactory` |
| [`src/voice-audio.ts`](src/voice-audio.ts) | The voice-channel audio conversion: a synthesized clip decoded to 48 kHz stereo s16le, the one shape libopus encodes |
| [`src/crypto.ts`](src/crypto.ts) | `secretEquals` — constant-time comparison for callback and webhook signatures |
| [`src/logger.ts`](src/logger.ts) | The scoped logger: a 400-entry in-memory ring the console's log viewer reads, and every entry forwarded into the canonical process logger |
| [`src/platforms/telegram.ts`](src/platforms/telegram.ts) | Bot API long-polling, MarkdownV2 sends with a plain-text fallback, media upload, `editMessageText` streaming |
| [`src/platforms/discord.ts`](src/platforms/discord.ts) | Gateway WebSocket with heartbeat, REST sends, typing, message edits, and the voice channel (join / speak / leave / idle-disconnect through `@discordjs/voice`, wired to this adapter's own Gateway socket) |
| [`src/platforms/feishu.ts`](src/platforms/feishu.ts) | Webhook-mode callbacks with signature verification, `tenant_access_token` refresh, media pulls, message edits |
| [`src/platforms/qqbot.ts`](src/platforms/qqbot.ts) | OAuth + WebSocket gateway, markdown message type, passive-reply fallback to an active send, media upload |
| [`src/platforms/wecom.ts`](src/platforms/wecom.ts) | The WeCom AI Bot bidirectional socket, `req_id`-correlated sends |
| [`src/platforms/dingtalk.ts`](src/platforms/dingtalk.ts) | DingTalk Stream socket plus per-message `session_webhook` reply endpoints |
| [`src/platforms/weixin.ts`](src/platforms/weixin.ts) | iLink HTTP long-polling, per-peer `context_token` echo |
| [`src/platforms/webhook.ts`](src/platforms/webhook.ts) | The generic webhook router: `extra.routes` matching, HMAC-SHA256 over the raw body, prompt templates, agent or deliver-only |

### Dispatch, parks and reset

`dispatchInbound` is the funnel every adapter calls: it counts the message, admits or refuses the sender, gives a pending park the chance to consume the text as its verdict, and only then drives the turn. The turn binds the instance to a session *before* the first message runs — binding after would leave a second first-message running in a session the instance can never be on — and re-binds when the bridge answers with a different id because the bound session was deleted mid-flight. `parks.ts` registers its two answerers **prepended** on dsh's `approval/request` and `user-questions/request` waterfalls, because dsh's api-remotes forwarder is composed ahead of every bundle plugin and would otherwise claim a chat-only park for a window nobody is looking at; anything the relay cannot deliver calls `next()`. The approval prompt offers the same three choices the window offers, a reply naming one becomes dsh's own outcome, `允许始终` persists a rule through the same `rememberApproval` the window uses, and a reply that is not a choice repeats the question. A question unanswered after ten minutes settles as unanswered; the rules layer is consulted first, so a denied call is never put to a human. On the way out, `instrumentOutbound` wraps the adapter's `send` (and `sendImage`) so every send — including the ones the adapters make themselves — gets the retry policy, the counters and the delivery log line.

The reset clock is dsh's own: the bound session's log stamps every event, so its last event time is the last activity, and a restart reads it back rather than trusting a lucky-side clock a reload would lose. One absolute due instant per instance is computed and one timer is aimed at it, and an idle deadline that fires re-reads the log before acting, since a turn under way may have moved the clock; the daily mode arms at the next occurrence of the hour. A reset drops the binding and, when `notify` says so and the platform is not excluded, tells the chat the instance last talked to — the same chat the restart notice uses.
</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`packages/boot/bootstrap/src/setup.ts`](../../packages/boot/bootstrap/src/setup.ts) — `luckyAgentBridge`: the session creation and turn driver the inbound path calls.
- [`packages/api/server/src/routes/org/gateway.ts`](../../packages/api/server/src/routes/org/gateway.ts) — the `/api/v1/gateway/*`, webhook and Feishu mounts that delegate to the service.
- [`packages/permissions/permissions/src/match.ts`](../../packages/permissions/permissions/src/match.ts) — `matchPermissionPattern` / `rememberApproval`, which the park relay consults before asking a human.
- [`packages/client/ui-settings/src/gateway/platform-form.tsx`](../../packages/client/ui-settings/src/gateway/platform-form.tsx) — the console form over the same config, restart notice included.

-----

<a id="model-experience"></a>
## Model Experience

None from this package — the gateway contributes no prompt section and registers no tools. The model still sees the conversation: an admitted message arrives as the turn's prompt text, and its attachments ride the same turn as dsh attachment blocks — raster as native image blocks, everything else committed verbatim to the attachment store, whose handle names the saved path for the model's own file tools. Only an attachment whose bytes never arrived is named in a bracketed line. It does not see the chat itself, and nothing tells it where the message came from (`SessionContext` is a type only — nothing composes it into a turn). Parks are dsh's own requests either way — the model sees the verdict any other surface would have produced, not the chat traffic behind it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what the gateway cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **No model-facing surface** — the agent cannot originate a chat message. A reply only ever answers the inbound message that started the turn, and `luckyGateway.send` is a service/API call, not a tool; a message to another chat has to come from the console.
- **Per instance, not per chat** — every chat an instance serves shares one conversation, so a second park, a park for an offline instance, or a park whose send is refused delegates to dsh's own chain (which for a chat-only session fails closed), and only one park per instance can be in flight.
- **Automatic reconnect never announces** — only a cold boot or a manual reconnect can send the restart notice, because a flapping socket would otherwise turn it into spam; the notice also needs a known chat (one the instance has talked to, or its home channel).
- **Streaming depends on the platform** — only the adapters with an edit seam (telegram, discord, feishu) show a progressive reply; qqbot, weixin, wecom, dingtalk and webhook deliver one final send, and the sink collapses to that path on the first failed edit.
- **A reset is not a delete, and its clock needs a readable log** — dropping the binding leaves the conversation listed (dsh's log is append-only, nothing here archives), and an unbound instance, a session the store no longer has, or a host with no session query engine leaves the idle clock unarmed (a warning is logged), so `idle` and `both` silently do nothing there.
- **Sender admission is opt-in** — an instance that lists nobody admits everyone, and the listed ids are compared to the platform's own user id, so a platform that reports none is unrestricted.
- **`INSECURE_NO_AUTH` skips webhook HMAC** — the sentinel is accepted as-is, and the route is then open to anyone who can reach the API port.
- **Voice channels are outbound and Discord-only** — the bot speaks in a voice channel; it does not listen. Lucky has no server-side STT, so nothing transcribes speech in the channel, mute/speaking state is not reported, and `/voice channel` has to be typed rather than spoken. Only the Discord adapter has voice at all, joining requires the caller's own presence in a voice channel (a member already there when the bot boots is found through the guild state Discord sends on connect), and the `off` guard on the inactivity timer is per chat — a chat that set `/voice off` stays in the channel instead of disconnecting on the timeout.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. The engine is a TypeScript port of a Python gateway of the same shape, and the file headers still name the counterpart each module was ported from. All engine state is module-level (the adapter map, status, metrics, the reconnect timers, the pending parks), so it is process-global and boot-scoped: nothing is keyed by host, and a host restart rebuilds it from the config. The park answerers must stay prepended, and each must call `next()` on every path where it cannot deliver — anything else quietly steals parks from sessions it does not own. Discord voice is the one place the gateway is not hand-rolled: `@discordjs/voice` owns the voice wire (its own WebSocket, UDP, RTP, and DAVE end-to-end encryption, which made that wire a protocol of its own rather than an API), with `opusscript` for the encoder and a WASM MP3 decoder for the audio — its only native piece is `@snazzah/davey`'s per-platform prebuild, which pnpm installs for the host platform alone.
</details>
