---
name: lucky-gateway
description: Send a message to a chat platform (QQ, Feishu, Telegram, Discord, WeCom, DingTalk, Weixin, webhook) through the configured gateway instances, and read what they are doing. Use when the user asks you to message someone on a platform, to push a notification, a file, or a voice message to a chat, to put a Discord bot into a voice channel and have it speak there, to check whether a bot is connected, or to reconnect or rebind one.
---

# Gateway

The gateway runs platform bots. Each configured bot is an **instance**: an id
chosen by the operator, a platform type, its own credentials, and the session it
talks in. The credentials are the operator's — they live in the dsh credential
store and have methods of their own below — while you address the instance by id
and send through the backend API.

An instance answers the chat it is bound to, and a message you send comes back
in as that instance's next turn. Tell the user when you have sent something, and
send one message per thought rather than a burst.

Every call below is a provider-layer method RPC: `POST
http://127.0.0.1:14521/api/<namespace>/<method>` with the Typert wire envelope
`{"rpcId":"","payload":{"args":{"input":{...}}}}`. A successful answer is
`{"type":"server-response","rpcId":"","result":{"ok":true,"value":...}}`; a
refusal still answers HTTP 200, with `result.ok: false` and the reason in
`result.error.message`.

## Find where to send

```
curl -sS -X POST http://127.0.0.1:14521/api/gateway/status \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{}}}}'
```

`result.value` carries `platforms[]`, one entry per instance: `id` — the
instance id you address — `platform` (the adapter type running it), `state`
(`connected` / `error` / `disabled`) and `error?` (why the last connect failed).
The same value carries `connected` (the instance ids that are up), `metrics`
(per instance: `inbound`, `outbound`, `failed`) and the recent `logs` ring.

`available: false` (with empty lists) means the dsh host has not finished
booting — it is a normal successful answer, not an error. Nothing is wrong with
the configuration; ask again shortly.

`POST /api/gateway/logs` (input `{}`) is the same ring on its own —
`result.value = {logs}`, the last 200 lines rather than the snapshot's 100.

The status snapshot carries no chat. `gateway.getConfig` (`POST
/api/gateway/getConfig`, input `{}`) is where an instance's `homeChannel`, its
`sessionId` and its credential *references* live — never a secret value, only
`credentialConfigured` per slot. That document is also the only way to add or
remove an instance.

**The two directions speak different dialects.** `getConfig` answers camelCase
(`sessionId`, `credentialRefs`, `homeChannel`, `autoTts`, `voiceModes`…);
`gateway.setConfig` (`POST /api/gateway/setConfig`, whose input is the config
document itself) is stored verbatim as the on-disk document, whose keys are
snake_case — `session_id`, `credential_refs`, `home_channel`, `auto_tts`,
`voice_modes` and the rest of what the file carries. So a `getConfig` body
written straight back is not a no-op: every camelCase key reads as absent, which
costs the instance its session binding and its credential references, and the
reconnect that follows fails. Read `~/.lucky/gateway.json` itself, change that
document, and pass it as the input — the console converts on the way in, and
you have to as well. Every instance reconnects on a write, so confirm before
making one.

## Send a message

```
curl -sS -X POST http://127.0.0.1:14521/api/gateway/send \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"id":"<instance>","text":"你好，这是一条测试消息"}}}}'
```

`text` is required and Markdown is rendered: `**bold**`, `*italic*`, `` `code` ``,
fenced blocks, and `> quote` all arrive as such on platforms that support them.
Each platform gets the dialect it understands — write plain Markdown and do not
hand-escape anything.

`chatId` picks the target. Omit it and the message goes to the chat the instance
last talked to, else to its configured `homeChannel` — the usual choice. Pass
one when the user names a different chat; `chatId` is the platform's own id, and
the one to use is the value on the instance's home channel or the origin of a
message you were shown.

The answer's `result.value` is `{ok: true, messageId?}` on success; a platform
refusal arrives as `result.ok: false` with the reason in `result.error.message`
(an empty `text` is refused before anything is sent, with `text required`). A
refusal is the platform refusing — the text is fine, the transport is not. Read
the instance's state before retrying, and tell the user rather than looping.

### Pictures and files

Put the reference on its own line in `text` — a `MEDIA:<path>` tag (hermes'
own form), a Markdown image, or a bare path or URL — and it is delivered as
media where the adapter supports it. The text rides as that media's caption
when the message references exactly one captionable file (a picture, a video or
a document — never a voice note) and it fits the platform's caption cap;
otherwise it goes out as its own message. That caption form belongs to the
*reply* leg; on a `send` the text always goes as its own message and the media
follows it:

```
curl -sS -X POST http://127.0.0.1:14521/api/gateway/send \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"id":"<instance>","text":"今天的图表\nMEDIA:C:\\Users\\me\\chart.png"}}}}'
```

Sources the backend resolves: an `http(s)://` URL it fetches, or a **local
path** it opens itself — `/…`, `~/…`, or `C:\…`, from the machine the backend
runs on. The file's own kind picks the sender: audio (`.ogg .opus .mp3 .m2a .wav
.m4a .flac`) arrives as a voice message, video (`.mp4 .mov .avi .mkv .webm
.3gp`) as a video, raster images (`.png .jpg .jpeg .gif .webp .bmp`) as
pictures, and everything else as a document — `.amr`, `.silk`, `.aac` and the
like are outside the audio set and stay documents whatever the markers say. Add
`[[audio_as_voice]]` to put any listed audio format through the voice sender —
the adapter transcodes where the platform needs it — and `[[as_document]]` to
keep audio as a plain file; both markers are stripped before the text goes out.
One item is capped at 8 MB, but that cap only bounds what the backend loads
itself: past it the item goes to the adapter as the reference you wrote, which
resolves it again — an oversized file is still attempted, and only the send's
own answer says whether it landed.

An image the adapter cannot deliver falls back to its link in the text; any
other kind that fails is answered with a short "couldn't deliver" notice, so a
dropped attachment is never silent. On an adapter with no media support at all,
the reference simply stays in the text as a link — that is the honest fallback,
not an error.

### Speaking a message

There is no "speak this text" switch on the send call, and no tool that
synthesizes one: speech is a property of the conversation, not of a single
message. A chat that wants voice gets it through `/voice` below — the reply
itself is synthesized through the engine the session's character card names
(its `ttsEngine`, else the active one), in that card's `ttsVoice`. An instance
sitting in a Discord voice channel speaks there instead of sending the audio,
the same synthesis either way.

An audio file you already have is ordinary media: send its reference the way
any other file goes out, and the `.ogg`/`.mp3`/… extension routes it to the
platform's voice sender as a native voice message.

### Voice replies — the `/voice` command

Whoever talks to an instance can type `/voice` in the chat. It never reaches the
model: the command runs on its own and its answer comes back as the reply.

```
/voice on      answer voice messages with voice
/voice tts     speak every reply, voice message or not
/voice off     text only
/voice status  which mode is in force
/voice channel join the voice channel the sender is in (Discord)
/voice leave   disconnect from the voice channel
/voice         no argument: toggles (enable / disable are the explicit pair,
               and join is channel's other spelling)
```

Anything else toggles rather than erroring, so a typo flips the mode silently —
read the answer back rather than assuming the word was understood.

The mode belongs to the chat it is typed in, so two chats one bot serves keep
separate modes; it is stored in `gateway.json` as that instance's `voice_modes`.
A chat with no mode of its own follows the instance's `auto_tts` switch — the
「语音回复语音」 toggle in the console — which is the same as `/voice on` but only
ever answers a voice message.

`/voice channel` is only on Discord, and it is the sender who has to be in a
voice channel first — tell them that rather than trying to join an empty one.
While the bot is in a channel its spoken replies are played into the channel
instead of sent as voice messages, and the text reply still arrives in the chat.
It leaves on `/voice leave`, when the instance's gateway reconnects, or by
itself after the configured inactivity timeout; a chat set to `/voice off` keeps
it in the channel instead. Nothing about this is audible to you: the Discord
adapter has no audio receiver, so nothing said in the channel reaches you — the
bot's own replies are played silently from your side too, so say what was sent,
not what was "said in the call".

A spoken reply is synthesized through lucky's own TTS: the engine the session's
character card names (its `ttsEngine`, else the active one), speaking in that
card's `ttsVoice`. The text still goes out alongside, except on Telegram, where
the whole reply rides as the voice message's caption when it fits. A synthesis
that fails, or a character with no voice set, leaves the reply as ordinary text.

A long reply is split at paragraph boundaries and delivered as successive
messages, each carrying an `(i/n)` tail, so one call may produce several. Do not
pre-split your own text and do not add your own numbering — the split does it.

## What arrives from a chat

A picture a user sends reaches you as a real image you can look at. A voice note
reaches you as its transcript in quoted lines above the rest of the message —
the gateway transcribes it through the host's STT service (`ctx.stt`, whose
default provider plugin is the offline sherpa-onnx recognizer the desktop's
dictation uses), when the instance transcribes at all and the note carries no
text of its own (one sent with a caption arrives as a file instead). Treat a
transcript as what they said, and never answer as if you had heard the audio
itself.

Every other file arrives too, as an attachment riding the same turn. No provider
receives the bytes: the gateway saves them, and what you read is a handle naming
the saved read-only copy and its path. When the message refers to one — a PDF, a
spreadsheet, a video clip — read that path with your own file tools rather than
claiming you only saw it named, and copy it somewhere writable before you change
it.

Two attachments do not come through as words or as content. A clip nothing could
turn into words (silence, an audio format this machine cannot decode, or
transcription switched off for the instance) still rides the turn as a file, and
a bracketed note stands in for its transcript: either
`[voice message could not be transcribed automatically]` or, when the recognizer
heard nothing at all, a note telling you so and asking the sender to resend. An
attachment whose bytes never arrived at all has nothing to open and is named in
the message text instead — `[file: report.pdf](https://…)`, or
`[image: photo.jpg could not be downloaded]` when not even a link came. A line
like that is a real loss, not a placeholder for something you have.

## Operational moves

```
# Reconnect one instance (credentials changed, transport dropped)
curl -sS -X POST http://127.0.0.1:14521/api/gateway/reconnect \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"id":"<instance>"}}}}'

# Rebind which session the instance talks in (`null` clears it, so the next
# message creates a session of its own)
curl -sS -X POST http://127.0.0.1:14521/api/gateway/setSession \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"id":"<instance>","sessionId":"<id>"}}}}'

# Start one instance's conversation over — clears its binding, archives nothing
curl -sS -X POST http://127.0.0.1:14521/api/gateway/resetSession \
  -H 'Content-Type: application/json' \
  -d '{"rpcId":"","payload":{"args":{"input":{"platform":"<instance>"}}}}'
```

Each answers `result.value = {ok: true}` on success; a refusal surfaces as
`result.ok: false` with the reason in `result.error.message`. Rebinding and
resetting change which conversation the bot is in — confirm with the user
before doing either.

Credentials are the operator's, and the console's: `gateway.getCredential`
(`POST /api/gateway/getCredential` with input `{id, slot}`) answers a slot's
secret as `result.value = {value}`, and `gateway.setCredential` (`POST
/api/gateway/setCredential` with input `{id, slot, value}`) writes it through
the host credential store. A slot the instance's platform does not take — or an
instance the config lacks — has no reference and is refused rather than written
where nothing reads it (`instance "<id>" has no "<slot>" credential slot`); an
empty value is refused with `value required`. Take the value from the user, and
never print the `getCredential` answer back — it is the secret itself.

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
- A sender's messages are ignored (they may see 抱歉，我还没有被授权与你对话。) —
  the operator listed allowed senders (`allow_from`, under that instance's
  `extra` in gateway.json) and this sender is not among them. That is a
  configuration choice, not a fault; the operator adds them or removes the list.

An approval or a question the bot raises in a chat waits for a human reply, and
a long-running turn is normal. A bot the operator configured as unattended does
not ask there at all: the session runs under dsh's `never` policy, which refuses
an approval-needing call outright before any rule or relay is consulted, so the
turn answers without it rather than parking — an `allow` rule does not rescue it.
