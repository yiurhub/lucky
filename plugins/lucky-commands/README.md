---
description: "Lucky's one registration point for slash commands on dsh's own command registry — /voice today — for anyone adding a command or changing how one resolves."
kind: "package-reference"
---

# @lucky/dsh-commands

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-commands` is where lucky's slash commands are registered on dsh's own `ctx.commands` registry. It is the commands counterpart of `@lucky/dsh-tools`: one package, one patch row, and each command a module inside it. `/voice` is its first and today only command. Adding another one is adding a module beside `voice.ts` that exports `register(ctx)`, and listing it in `COMMANDS` — never a plugin of its own, never another patch row. A command registered here resolves off-model: dsh parses the line, runs the handler, and appends the `command/run` / `command/done` lifecycle itself, so no caller parses a command and none opens a model turn.

The package also carries a browser half (`client.js`, loaded because the manifest declares `dsh.client`). dsh's host `CommandDescriptor` carries no label or glyph, and dsh's own command UI gives a face only to its built-in commands; the half wraps the menu's candidate synthesis and puts the Voice label plus the microphone glyph on the `voice` row. The Live2D chat trigger (`packages/client/chat/src/input-trigger.tsx`) supplies the same lucky-owned face because it reads the host catalog through lucky's RPC instead of dsh's `commandUi`. The host descriptor, argument claim and execution stay dsh's.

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

The bundle patch declares one row (`lucky-commands` → `@lucky/dsh-commands`). Tool plugins are mounted as children by `@lucky/dsh-tools`; a command is not a tool, so this package needs a row of its own — and every command after the first is a module inside it rather than another row. `Config` is an empty schema, and `inject = ['commands']` is what guarantees the registry exists before `apply` runs.

`apply` runs each entry of `COMMANDS` inside a try/catch: a registration that throws — the name already owned by dsh or by another plugin — is logged as a warning and the remaining commands still land, so one bad name never takes the package down.

### Where a command works

Both surfaces reach a handler through the backend's command gate (`packages/dsh/core/src/loop.ts`): the line is parsed against dsh's registry before a turn is opened, and the handler's result text is what the caller streams back. A chat message that is a command line arrives because the gateway's inbound path rides the same `invoke` (`packages/dsh/core/src/loop.ts`), and the console reaches the same registry — so no surface parses a command itself, and a command never opens a model turn.

### Adding a command

A module beside `voice.ts` exporting `register(ctx: Context): void`, imported into `COMMANDS` in `src/index.ts`. The module owns its grammar and its handler; anything stateful that the command switches belongs to the domain that already owns that state, resolved through `ctx.get` at call time the way `voice.ts` reaches the `gateway` service — not moved into this package. The name must be free in dsh's registry, which is global: `@lucky/dsh-commands` shares one CommandRuntime with dsh's own plugins.

### `/voice`

Covers voice replies on the messaging gateway: which messages get a voice reply, and the one platform with real voice channels — where the reply is spoken instead of sent. The mode belongs to the chat the line was typed in — hermes' own granularity, its `_voice_mode` keyed `<platform>:<chat_id>` — and is stored as that chat's entry in the instance's `voice_modes` in `~/.lucky/gateway.json`. The argument map, grammar and user-facing strings are hermes' (`gateway/slash_commands.py:57,656`, `locales/en.yaml:453-468`).

An argument is trimmed and lowercased first, so `/voice ON` reaches the same branch as `/voice on`.

| Input | Mode | Reply |
|---|---|---|
| `on`, `enable` | `voice_only` | `Voice mode enabled.` + voice-messages explanation + the `/voice tts` pointer |
| `off`, `disable` | `off` | `Voice mode disabled. Text-only replies.` |
| `tts` | `all` | `Auto-TTS enabled.` + all-replies-will-include-a-voice-message |
| `status` | — | `Voice mode: <label>`, where the label is `Off (text only)` / `On (voice reply to voice messages)` / `TTS (voice reply to all messages)`, plus the channel block (`Voice channel: #<name>`, `Participants: <n>` and one line per member) when the bot is in a voice channel |
| `channel`, `join` | `all` | Joins the voice channel the caller is in, or answers why it cannot: `Voice channels are not supported on this platform.`, `This command only works in a Discord server.`, `You need to be in a voice channel first.`, `Failed to join voice channel. Check bot permissions (Connect + Speak).` |
| `leave` | `off` | `Left voice channel.`, or `Not in a voice channel.` |
| anything else, including nothing | toggles | `Voice mode enabled./disabled.` followed by the `**How /voice works**` block, with the live-voice-channel segment appended where the adapter has voice channels |

The toggle reads the *current* mode: `off`, or unset (which reads as off), turns the voice on as `voice_only`; `voice_only` and `all` both turn it off.

`channel` and `leave` are hermes' own branches (`gateway/slash_commands.py:668`); the mode that decides whether the chat answers by voice stays untouched by them, except that a successful join sets `all` and a leave sets `off` — being in the channel is what makes the reply spoken at all (`run_voice.py:175`). The channel block here promises less than hermes' help does: lucky synthesizes and speaks, it does not listen, so there is no transcription to offer.

#### What `/voice` refuses

Error results carry text the user reads directly. Two are refusals: no composed gateway service (the plugin injects only the command registry, so a composition without the gateway row answers this rather than dropping the command), and no chat driving the session right now — `This session is not driven by a chat right now, so /voice has no chat to switch. Type it in the chat the bot is in.` The console is the surface that meets the second: a mode belongs to a chat, and a line with no chat behind it has nowhere to put one. A third is a join that did not complete — hermes answers every other `/voice channel` outcome as a reply, and only a failed handshake (a bot lacking Connect or Speak, a voice server that never came up) is an error the user has to act on.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

- **The registry is dsh's.** Nothing here invents a command mechanism: `ctx.commands.register` is the seam, the name is the whole identity, and dsh appends the `command/run` / `command/done` lifecycle itself.
- **One registration point, one row.** The package mirrors `@lucky/dsh-tools` deliberately: a command costs a module and a line in `COMMANDS`, not a package and a patch row, and every lucky command shares one context dependency (`commands`) instead of each carrying its own.
- **A command's state belongs to its domain.** `/voice` holds a structural face of the gateway's methods (`voiceTargetOf`, `voiceModeOf`, `setVoiceMode`, and the voice-channel pair `voiceChannelJoin` / `voiceChannelLeave` plus `voiceChannelInfo`) rather than a package edge — the same way the backend route reads that service — and writes nothing itself. The channel work itself is the adapter's: what it joins with, speaks through and disconnects from never passes through this package.
- **Parsing is separated from execution**, as `@deepseek-ai/dsh-command-goal` does it: `parseVoiceCommand` owns the grammar, `executeVoiceCommand` owns the writes.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The plugin: `name`/`inject`/`Config`, the `COMMANDS` list, the contained `apply` |
| [`src/voice.ts`](src/voice.ts) | The `/voice` command: `MODE_BY_ARG`/`CONFIRM`/`STATUS_LABEL`, `helpText` (with the voice-channel segment), `parseVoiceCommand`, `executeVoiceCommand`, `register` |

### Why an unknown argument toggles

Hermes' handler has no unknown-argument branch: after the `status` check it falls straight into the toggle (`gateway/slash_commands.py:699`), so `/voice foo` toggles there and does so here. Ported as-is rather than "fixed", because a chat already has a discoverability reply for a mistyped argument — the toggle's help block names every subcommand.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`../lucky-gateway/src/index.ts`](../lucky-gateway/src/index.ts) — the `gateway` service: `voiceTargetOf`, `voiceModeOf`, `setVoiceMode`, `voiceChannelJoin` / `voiceChannelLeave` / `voiceChannelInfo`, and the `voice_modes` field write behind them.
- [`../../packages/gateway/gateway/src/types.ts`](../../packages/gateway/gateway/src/types.ts) — `PlatformConfig.voiceModes` and the `VoiceMode` union `/voice` mirrors structurally.
- [`../lucky-gateway/src/parks.ts`](../lucky-gateway/src/parks.ts) — `noteTurn` / `clearTurn` / `turnTargetOf`, the in-flight turn claim `voiceTargetOf` answers from.
- [`../../packages/dsh/core/src/loop.ts`](../../packages/dsh/core/src/loop.ts) — `executeCommandGate` and the command reply stream, the throat both surfaces share.
- [`../lucky-tools/src/index.ts`](../lucky-tools/src/index.ts) — the same single-entry shape for tools, which this package mirrors.
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) — the composition row that mounts this plugin.

-----

<a id="model-experience"></a>
## Model Experience

None. A resolved command executes off-model — the registry runs the handler without opening a turn — so the model never sees a command line, its reply, or the state it switched. dsh records `command/run` and `command/done` as log-only session events, which is what a session's event log carries either way. The package contributes no prompt section and registers no tools.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits describe what this package does not do today.

- **A taken name is skipped, not reported to the user** — the `apply` catch logs the failure and moves on, so a plugin that claimed a lucky command's name leaves the command missing from the registry while the boot stays healthy. The log line is the only signal.
- **No enable/disable store** — unlike `@lucky/dsh-tools`, which stores tool switches on its own dsh profile row, nothing here toggles a command: every entry in `COMMANDS` registers whenever the row is composed.
- **The catalog is dsh's** — descriptors and their discovery UI come from dsh's registry; this package ships no listing surface of its own.
- **Registration is one-shot** — commands register at `apply` and leave with the fiber (a host restart or a re-mount); nothing unregisters one at runtime.

### `/voice`

- **A line with no chat behind it is refused** — the mode belongs to a chat, as in hermes, so `/voice` typed in the console answers the no-chat error and stores nothing; typing it in the chat is the whole interaction.
- **Voice channels are Discord-only** — `/voice channel` and `/voice leave` go through the gateway service's `voiceChannelJoin` / `voiceChannelLeave`; other platforms answer that voice channels are unsupported, and only Discord has an adapter that joins and speaks in a channel.
- **The command only sets the mode** — hermes' `_set_mode` also flips the adapter's per-chat auto-TTS flags; here the stored mode is the whole state and the gateway's reply path reads it.
- **The reply is text on every platform** — the help block is markdown, and a platform that strips markdown shows the asterisks.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`name` must equal the package name (`@lucky/dsh-commands`) or dsh never loads the plugin, and `inject = ['commands']` is the whole dependency list — `voice.ts` resolves the `gateway` service through `ctx.get` at call time, which is why the gateway row can be absent without the command disappearing. The registration carries `definitionId` (`@lucky/dsh-commands`) as its stable command identity alongside name, description, input hint and handler; that fact and the next two belong to `src/voice.ts`. The command reads the session id off `invocation.agent.session.header.id` — the same accessor the tool plugins use off their run context — because the lookup is keyed by session. That lookup is `voiceTargetOf`, which answers with the instance and chat of the session's in-flight gateway turn — the claim `noteTurn` writes and the park relay reads — rather than with the config's session binding: a mode is a chat's, and a chat is only knowable from a session while its turn is in flight. `MODE_BY_ARG` is typed `Record<string, VoiceMode | undefined>` on purpose: an index signature that admits `undefined` is what keeps the unknown-argument fall-through honest under `typescript/no-unnecessary-condition`, which the plugin lint profile enforces. The string tables are declared in hermes' key order so a diff against `locales/en.yaml` stays mechanical.

</details>
