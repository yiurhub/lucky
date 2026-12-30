---
description: "The engine-neutral messaging gateway engine — per-instance platform adapters, inbound dispatch, delivery, streaming, media, the park mechanics every agent integration relays, the session-reset clock and voice modes, bound to an agent through GatewayHostPort."
kind: "package-reference"
---

# @lucky/gateway

English | [中文](README.zh.md)

## Summary

`@lucky/gateway` is the engine behind every messaging platform lucky talks through. Each configured **instance** is one bot — an adapter type (`telegram`, `discord`, `feishu`, `wecom`, `dingtalk`, `weixin`, `qqbot`, `webhook`) plus how that one bot behaves — and every instance drives one agent session. The package owns the adapter registry and its lifecycle, the inbound path (sender admission, voice transcription, attachment admission, one turn through the host), the outbound path (one instrumented `send` with one retry policy, media extraction, platform-sized chunking, progressive edits where the platform edits), the park mechanics an agent integration relays its approval and question waterfalls into, and the per-chat voice modes. It imports no agent engine: `createGateway(host)` binds it to a `GatewayHostPort` the integration implements, and the returned object is the contract's `AgentGatewayService`. For dsh the adapter is [`@lucky/dsh-gateway`](../../../plugins/lucky-gateway/src/index.ts), which publishes it as the `gateway` ctx service.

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

An agent integration calls `createGateway(host)` once per process and publishes the returned `GatewayEngine`. The engine starts when `initGateway()` runs — every enabled instance connects in the background, so a slow or broken platform delays nothing else — and `shutdownGateway()` disconnects them. The config is `~/.lucky/gateway.json`; a missing file connects nothing.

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

### The host port

| Method | Meaning |
|---|---|
| `createSession()` | Create the session an unbound instance's next conversation runs in; the id it returns is what the instance binds |
| `turn(sessionId, text, opts?)` | Drive one turn; `opts.onDelta` streams content deltas (an empty one marks the break between two assistant segments), `opts.images` / `opts.files` ride the turn |
| `lastActivity(sessionId)` | The final event time of that session's log (the idle-reset clock); null when it cannot be read |
| `resolveCredential(ref)` | One credential reference's current value, or null while unconfigured |
| `describeCredential(ref)` | Whether a reference is configured, without reading it |
| `setCredential(ref, value)` | Store one reference's value |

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
| `session_id` | unset | The session every chat of this instance talks in. Unset → the next inbound message creates one through the host's session seam and binds the id it returns |
| `credential_refs` | `{}` | Secret slot → credential reference. A stored value is never a reference: the slot's name is derived from the instance id, and the host's seam's environment layer answers to that same name |
| `home_channel` | — | Default destination (`chatId`) for a delivery or notice that names no chat |
| `reply_to_mode` | `first` | Reply threading where the platform has it: `off` / `first` / `all` |
| `gateway_restart_notification` | `false` | A cold (re)connect success announces itself in the chat the instance talks to; an automatic transport reconnect never does |
| `typing_indicator` / `typing_status_text` | `true` / — | Per-instance typing settings carried to the adapter; the platforms with a typing seam send their indicator while a turn runs |
| `auto_tts` | `false` | Answer a voice message with a voice message: the reply itself is synthesized through the session character's own engine (its card's `ttsEngine`, else the active one) in that card's `ttsVoice` and sent ahead of the text, which still goes out (Telegram carries it as the voice message's caption). A synthesis that cannot happen leaves the reply as ordinary text. The `/voice` mode outranks it |
| `voice_modes` | unset | Per-chat modes the `/voice` command set: chat id → `off` / `voice_only` / `all`. A chat absent from the map follows `auto_tts` |
| `stt_enabled` | `true` | Transcribe a voice message that arrives, so the agent reads what was said instead of a placeholder. The host's STT service callback does the recognition (the default provider caches models under `~/.lucky/voice-models/` and downloads a missing one on first use); a clip nothing can transcribe keeps its placeholder instead of a transcript |
| `stt_echo_transcripts` | `true` | Send the raw transcript back into the chat as its own short message, so the sender sees what was heard |
| `extra` | `{}` | Adapter-specific settings. `allow_from` lists the user ids admitted to drive the instance. Discord's voice channel reads two more: `voice_channel_inactivity_timeout_seconds` (default 300, `0` disables) and `voice_playback_timeout_seconds` (default 120) |

### What gateway gives you

- **Engine lifecycle.** `initGateway()`, `shutdownGateway()`, the live registry through `getAdapter(instanceId)` and `getConnectedInstances()`, and `registerPlatform(type, factory)` for a plugin-supplied adapter.
- **The inbound path.** `dispatchInbound(msg, onDelta?)` — sender admission, the pending park's verdict, then the turn (an empty delta marks the break between two assistant segments); `deliverReply(msg, reply, sink?)` — streaming finalize, media, then the text.
- **Delivery.** `deliver(target, content, replyTo?)` with `parseDeliveryTarget`'s `platform[:chat_id[:thread_id]]`, `origin` and `local`; `sendWithRetry` gives every send 3 attempts at 1s/2s backoff, skips retries on permanent failures and timeouts, and waits out a server-requested `retry after`.
- **The park mechanics.** `noteTurn` / `clearTurn` / `turnTargetOf` / `gatewayInstanceOf` (the turn claim), `parkTargetOf` (the chat a park on a session belongs to), `takeVerdict` (an inbound chat message consumed as an answer), `parkTimeoutOf`, `relay` / `relayQuestions`, the prompt rendering and the approval-choice grammar. An integration's waterfall listeners call these; the engine never installs one itself.
- **The snapshot, the config and the credentials.** `getGatewayStatus()`, `loadGatewayConfig()`, `gatewayConfigExists()`, `readGatewayConfigFile()`, `writeGatewayConfigDocument()`, `secretRef()`, `credentialRefsOf()`, `resolveSecrets(host, instanceId, config)` and `secretSlotsOf(platform)`.
- **The service fronting all of it.** `createGateway(host)` returns `status`, `logs`, `config`, `updateConfig`, `reconnect`, `setSessionBinding`, `resetSession`, `send`, `credentialRef`, `credentialValue`, `setCredential`, `turnTargetOf`, `voiceTargetOf`, `voiceModeOf`, `setVoiceMode`, `voiceChannelJoin`, `voiceChannelLeave`, `voiceChannelInfo`, `handleWebhook(request)`, `handleFeishu(request, instanceId?)` and `inbound(source, text, attachments?)`. The console face is the provider server's `gateway.*` RPC namespace; inbound stays HTTP: `/hooks/webhook/*`, `/hooks/feishu/webhook` and `/hooks/feishu/:instance/webhook`.

### Observable success and failures

One broken platform never blocks the others: every connect runs in its own try/catch and lands in the status map, so the gateway stays partially up and the console shows which instance failed and why. A declared credential with nothing behind it resolves as unset with a warning rather than failing the connect — but a host whose `resolveCredential` throws fails every instance that declares one, loud. An instance with the restart notice on sends one line to the chat it last talked to (else its home channel) each time a cold or manual connect succeeds; with neither chat known there is nothing to announce. An inbound message from a sender `allow_from` does not admit is refused with a logged warning and one message back to the sender; repeats inside a minute answer nothing. A message answering a pending park is consumed as the verdict (no turn); anything else starts one. A transport that dies on its own reports through `onTransportLost`, which drops the instance from the connected set — so a send fails loud instead of landing nowhere — and arms a reconnect: exponential with full jitter, 1s to 60s, silent by design. A manual `reconnect` replaces the armed chain. A connect still awaiting credentials or its transport when the gateway shuts down or a newer connect supersedes it is disconnected instead of published, so one instance never keeps two sockets and never dispatches one inbound twice. QQ's duplicate-message refusal is a permanent send failure, never retried. Media that cannot be loaded, or that the platform rejects, keeps its reference as text; the byte cap is 8 MB per item.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

- **Instances, not platforms.** The registry, the status map, the metrics and the session binding are all keyed by instance id; the adapter type lives inside the entry. That is why two Telegram bots are two rows everywhere, and why `SessionSource.platform` carries the instance id on the way back out.
- **The engine is engine-neutral.** Every fact it needs from the agent lives on `GatewayHostPort` — sessions, turns, log activity, credentials. The module holds no agent import; the integration's adapter supplies the port and owns the waterfall listeners, the `/voice` command and the routes.
- **The turn is the host's, and parks belong to the chat that raised them.** The engine never runs a loop: `dispatchInbound` binds the instance to a session (creating one through the host when unbound), notes the turn claim, transcribes voice, admits media and calls `host.turn`. The relay only answers for a session a gateway turn is currently driving, from the chat that turn came from; every other session falls through to the engine's own chain. That same claim — `turnTargetOf` — is published on the service, so every other surface asks it rather than keeping a copy.
- **Conversation state is not lucky's.** The bound session id is the whole durable state — a reset is dropping it, because the host's log is append-only and starting over is a new session.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The engine: adapter registry, connect/disconnect/reconnect, inbound dispatch, `deliver`/`deliverReply`, metrics, restart notice, session-reset policy, voice modes, and `createGateway(host)` |
| [`src/parks.ts`](src/parks.ts) | The park mechanics: the turn claim, the one-park-per-instance hold and its deadline, prompt rendering, reply parsing, the rule-free relay |
| [`src/types.ts`](src/types.ts) | The data model: `PlatformConfig`, `GatewayConfig`, `SessionResetPolicy`, `SessionSource`, `DeliveryTarget` and `parseDeliveryTarget`, `SendResult`, `InboundMessage` / `InboundAttachment` |
| [`src/config.ts`](src/config.ts) | `~/.lucky/gateway.json` load/save, the on-disk dialect, and the derived credential-reference name |
| [`src/secrets.ts`](src/secrets.ts) | The host credential seam's structural face, the per-platform slot list, and per-connect resolution |
| [`src/streaming.ts`](src/streaming.ts) | Progressive-edit sink: throttled edits of one platform message, one message per assistant segment (an empty delta seals the current one), per-type length caps, collapse to a single send on any edit failure |
| [`src/markdown.ts`](src/markdown.ts) | `chunkMarkdown` (fence-aware splitting with `(i/n)` indicators) and the Telegram MarkdownV2 converter and stripper |
| [`src/media.ts`](src/media.ts) | Outbound media extraction from reply text (`MEDIA:<path>` tags, markdown images, bare paths/URLs), the extension-to-sender partition, byte loading with the size cap, and the inbound attachment split into the turn's image/file inputs |
| [`src/base-adapter.ts`](src/base-adapter.ts) | `BasePlatformAdapter` — the connector contract every platform implements, its optional voice-channel half, and `PlatformAdapterFactory` |
| [`src/voice-audio.ts`](src/voice-audio.ts) | The voice-channel audio conversion: a synthesized clip decoded to 48 kHz stereo s16le, the one shape libopus encodes |
| [`src/transcribe.ts`](src/transcribe.ts) | Inbound voice → words through the host's STT service callback, with hermes' placeholder and dedup edges |
| [`src/crypto.ts`](src/crypto.ts) | `secretEquals` — constant-time comparison for callback and webhook signatures |
| [`src/logger.ts`](src/logger.ts) | The scoped logger: a 400-entry in-memory ring the console's log viewer reads, and every entry forwarded into the canonical process logger |
| [`src/platforms/telegram.ts`](src/platforms/telegram.ts) | Bot API long-polling, MarkdownV2 sends with a plain-text fallback, media upload, `editMessageText` streaming |
| [`src/platforms/discord.ts`](src/platforms/discord.ts) | Gateway WebSocket with heartbeat, REST sends, typing, message edits, and the voice channel (join / speak / leave / idle-disconnect through `@discordjs/voice`) |
| [`src/platforms/feishu.ts`](src/platforms/feishu.ts) | Webhook-mode callbacks with signature verification, `tenant_access_token` refresh, media pulls, message edits |
| [`src/platforms/qqbot.ts`](src/platforms/qqbot.ts) | OAuth + WebSocket gateway, markdown message type, passive-reply fallback, media upload |
| [`src/platforms/wecom.ts`](src/platforms/wecom.ts) | The WeCom AI Bot bidirectional socket, `req_id`-correlated sends |
| [`src/platforms/dingtalk.ts`](src/platforms/dingtalk.ts) | DingTalk Stream socket plus per-message `session_webhook` reply endpoints |
| [`src/platforms/weixin.ts`](src/platforms/weixin.ts) | iLink HTTP long-polling, per-peer `context_token` echo |
| [`src/platforms/webhook.ts`](src/platforms/webhook.ts) | The generic webhook router: `extra.routes` matching, HMAC-SHA256 over the raw body, prompt templates, agent or deliver-only |

### Dispatch, parks and reset

`dispatchInbound` is the funnel every adapter calls: it counts the message, admits or refuses the sender, gives a pending park the chance to consume the text as its verdict, and only then drives the turn. The turn binds the instance to a session *before* the first message runs — binding after would leave a second first-message running in a session the instance can never be on — and re-binds when the host answers with a different id because the bound session was deleted mid-flight. The integration's park listener is prepended on the agent's waterfalls and calls `parkTargetOf`; anything it cannot deliver delegates downstream. `instrumentOutbound` wraps the adapter's `send` (and its media senders) so every send — including the ones the adapters make themselves — gets the retry policy, the counters and the delivery log line.

The reset clock is the host's own: the bound session's log stamps every event, so its last event time is the last activity, and a restart reads it back rather than trusting a lucky-side clock a reload would lose. One absolute due instant per instance is computed and one timer is aimed at it, and an idle deadline that fires re-reads the log before acting; the daily mode arms at the next occurrence of the hour. A reset drops the binding and, when `notify` says so and the platform is not excluded, tells the chat the instance last talked to.
</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`plugins/lucky-gateway/src/index.ts`](../../../plugins/lucky-gateway/src/index.ts) — the dsh adapter: the ports, the `gateway` service and the boot gate.
- [`plugins/lucky-gateway/src/parks.ts`](../../../plugins/lucky-gateway/src/parks.ts) — dsh's `approval/request` and `user-questions/request` listeners over these mechanics.
- [`packages/dsh/core/src/gateway-bridge.ts`](../../dsh/core/src/gateway-bridge.ts) — `agentBridge`: the session creation and turn driver the dsh port calls.
- [`packages/api/server/src/routes/org/gateway.ts`](../../api/server/src/routes/org/gateway.ts) — the webhook and Feishu HTTP mounts that delegate to the service; the console `gateway.*` RPC handlers live in [`packages/api/server/src/rpc/org.ts`](../../api/server/src/rpc/org.ts).

-----

<a id="model-experience"></a>
## Model Experience

None from this package — the gateway registers no prompt section and no tool. The model still sees the conversation: an admitted message arrives as the turn's prompt text, and its attachments ride the same turn as attachment blocks — raster as native image blocks, everything else committed verbatim to the host's attachment store, whose handle names the saved path for the model's own file tools. Only an attachment whose bytes never arrived is named in a bracketed line. Nothing tells the model where the message came from. Parks are the agent's own requests either way — the model sees the verdict any other surface would have produced, not the chat traffic behind it.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No model-facing surface** — the agent cannot originate a chat message. A reply only ever answers the inbound message that started the turn, and `send` is a service/API call, not a tool.
- **Per instance, not per chat** — every chat an instance serves shares one conversation, so a second park, a park for an offline instance, or a park whose send is refused delegates to the agent's own chain, and only one park per instance can be in flight.
- **Automatic reconnect never announces** — only a cold boot or a manual reconnect can send the restart notice, because a flapping socket would otherwise turn it into spam; the notice also needs a known chat.
- **Streaming depends on the platform** — only the adapters with an edit seam (telegram, discord, feishu) show a progressive reply; qqbot, weixin, wecom, dingtalk and webhook deliver one final send, and the sink collapses to that path on the first failed edit.
- **A reset is not a delete, and its clock needs a readable log** — dropping the binding leaves the conversation listed, and an unbound instance or a host that cannot read the log leaves the idle clock unarmed.
- **Sender admission is opt-in** — an instance that lists nobody admits everyone, and the listed ids are compared to the platform's own user id.
- **`INSECURE_NO_AUTH` skips webhook HMAC** — the sentinel is accepted as-is, and the route is then open to anyone who can reach the API port.
- **Voice channels are outbound and Discord-only** — the bot speaks in a voice channel; it does not listen. Only the Discord adapter has voice at all, and the `off` guard on the inactivity timer is per chat.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The engine is a TypeScript port of a Python gateway of the same shape, and the file headers still name the counterpart each module was ported from. All engine state is module-level (the adapter map, status, metrics, reconnect timers, reset timers, the pending parks), set once by `createGateway(host)`; one engine per process, and an adapter that re-binds it (a host reboot) replaces the port without dropping the state. `index.ts` and `parks.ts` import each other — parks needs the live adapter registry, index needs the turn claim — and ESM handles the cycle because every cross-module call happens after module evaluation. The adapter package owns the waterfall listeners, the rule layer and the credential write; the engine only owns the mechanics they call, so nothing here may import an agent engine.
</details>
