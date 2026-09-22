---
name: lucky-gateway
description: Send a message to a chat platform (QQ, Feishu, Telegram, Discord, WeCom, DingTalk, Weixin, webhook) through the configured gateway instances, and read what they are doing. Use when the user asks you to message someone on a platform, to push a notification, a file, or a voice message to a chat, to check whether a bot is connected, or to reconnect or rebind one.
---

# Gateway

The gateway runs platform bots. Each configured bot is an **instance**: an id
chosen by the operator, a platform type, its own credentials, and the session it
talks in. You never touch the credentials — they live in the dsh credential
store — you address the instance by id and send through the backend API.

An instance answers the chat it is bound to, and a message you send comes back
in as that instance's next turn. Tell the user when you have sent something, and
send one message per thought rather than a burst.

## Find where to send

```
curl -sS http://127.0.0.1:14521/api/v1/gateway/status
```

`platforms[]` carries one entry per instance: `platform` (the instance id you
address), `type` (the adapter), `state` (`connected` / `error` / `disabled`),
and `homeChannel` — the chat the operator marked as the instance's own. The same
response carries `metrics` and the recent `logs` ring.

`503` with `available: false` means the dsh host has not finished booting.
Nothing is wrong with the configuration; ask again shortly.

## Send a message

```
curl -sS -X POST http://127.0.0.1:14521/api/v1/gateway/platforms/<instance>/send \
  -H 'Content-Type: application/json' \
  -d '{"text":"你好，这是一条测试消息","chatId":"<optional target>"}'
```

`text` is required and Markdown is rendered: `**bold**`, `*italic*`, `` `code` ``,
fenced blocks, and `> quote` all arrive as such on platforms that support them.
Each platform gets the dialect it understands — write plain Markdown and do not
hand-escape anything.

`chatId` picks the target. Omit it and the message goes to the instance's
`homeChannel` — the usual choice. Pass one when the user names a different chat;
`chatId` is the platform's own id, and the one to use is the value on the
instance's home channel or the origin of a message you were shown.

The response is `{ok: true, messageId?}` on success, or `{error}` with `502`.
A `502` is the platform refusing — the text is fine, the transport is not. Read
the instance's state before retrying, and tell the user rather than looping.

### Pictures and files

Put the reference on its own line in `text` — a Markdown image, or a bare path
or URL — and it is delivered as media where the adapter supports it, with the
rest of the text as its caption:

```
curl -sS -X POST http://127.0.0.1:14521/api/v1/gateway/platforms/<instance>/send \
  -H 'Content-Type: application/json' \
  -d '{"text":"今天的图表 ![chart](https://example.com/chart.png)"}'
```

Sources the backend resolves: an `http(s)://` URL it fetches, or a **local
path** it opens itself — `/…`, `~/…`, or `C:\…`, from the machine the backend
runs on. The file's own kind picks the sender: audio (`.ogg .opus .mp3 .wav
.m4a .flac`) arrives as a voice message, video (`.mp4 .mov .avi .mkv .webm
.3gp`) as a video, raster images (`.png .jpg .jpeg .gif .webp .bmp`) as
pictures, and everything else as a document. Add `[[audio_as_voice]]` to send
audio of any format through the voice sender — the adapter transcodes where the
platform needs it — and `[[as_document]]` to keep audio as a plain file; both
markers are stripped before the text goes out. One item is capped at 8 MB, and
an oversized or unreadable source leaves its reference as plain text rather
than failing the send.

An image the adapter cannot deliver falls back to its link in the text; any
other kind that fails is answered with a short "couldn't deliver" notice, so a
dropped attachment is never silent. On an adapter with no media support at all,
the reference simply stays in the text as a link — that is the honest fallback,
not an error.

### Speaking a message

Send `tts` instead of (or beside) `text` and the backend synthesizes it as a
voice message — the active TTS engine from the settings console, speaking in
the voice on the session's character card — and delivers it ahead of any
text:

```
curl -sS -X POST http://127.0.0.1:14521/api/v1/gateway/platforms/<instance>/send   -H 'Content-Type: application/json'   -d '{"tts":"今晚八点开会，记得准时。","text":"顺便 reminder"}'
```

`tts` is the words to speak (plain prose — markup is stripped before
synthesis); `text` rides along as the voice message's caption or follow-up,
and may be omitted. A `502` naming the synthesis means no engine is
configured or the persona has no voice — say that to the user; the message
did not go out. This is the proactive half; the reactive half (answering a
voice message in voice) is the per-instance switch below.

### Voice replies

An instance can answer a voice message with a voice message. Turn it on per
instance — `auto_tts` in `gateway.json`, or the 「语音回复语音」 switch in the
console — and it is off until you do. Once on, a voice message that arrives is
answered by synthesizing the reply through lucky's own TTS: the active engine
from the settings console, speaking in the voice on the session's character
card. The text still goes out alongside, except on Telegram, where the whole
reply rides as the voice message's caption when it fits. A synthesis that fails,
or a character with no voice set, leaves the reply as ordinary text.

A long reply is split at paragraph boundaries and delivered as successive
messages, each carrying an `(i/n)` tail, so one call may produce several. Do not
pre-split your own text and do not add your own numbering — the split does it.

## What arrives from a chat

A picture a user sends reaches you as a real image you can look at. Voice
notes, videos and other files do not: they arrive as a one-line note in the
message (`[voice: name]`, `[file: report.pdf]`), sometimes with a link. That
is the platform's media as lucky can admit it — say so when asked, rather
than claiming to have heard or watched something you only saw named.

## Operational moves

```
# Reconnect one instance (credentials changed, transport dropped)
curl -sS -X POST http://127.0.0.1:14521/api/v1/gateway/platforms/<instance>/reconnect

# Rebind which session the instance talks in
curl -sS -X PUT http://127.0.0.1:14521/api/v1/gateway/platforms/<instance>/session \
  -H 'Content-Type: application/json' -d '{"sessionId":"<id>"}'

# Clear every instance's session binding
curl -sS -X POST http://127.0.0.1:14521/api/v1/gateway/sessions/reset
```

Rebinding and resetting change which conversation the bot is in — confirm with
the user before doing either.

## When something is wrong

Read `logs` from the status call first: every instance logs its connection
lifecycle there, and the ring is the fastest answer to "why is the bot silent".

- `state: disabled` — the operator turned the instance off. Not a fault.
- `state: error` — the last connect failed. The reason is in `logs`.
- Instance missing from `platforms` — no such instance id; list them and use the
  exact one.
- Sending works but nothing arrives — the target `chatId` belongs to a
  different instance. Each instance is its own bot account; a chat is reachable
  only through the instance that is in it.
- A sender's messages are ignored (they may see 抱歉，我还没有被授权与你对话) —
  the operator listed allowed senders (`allow_from` in gateway.json) and this
  sender is not among them. That is a configuration choice, not a fault; the
  operator adds them or removes the list.

An approval or a question the bot raises in a chat waits for a human reply, and
a long-running turn is normal. A bot the operator configured as unattended never
asks at all — it answers from the session's own rules.
