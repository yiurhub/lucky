---
description: "lucky 斜杠命令在 dsh 自己命令注册表上的唯一注册点 —— 今天是 /voice —— 供添加命令或改动命令解析方式的人阅读。"
kind: "package-reference"
---

# @lucky/dsh-commands

[English](README.md) | 中文

## Summary

`@lucky/dsh-commands` 是 lucky 所有斜杠命令在 dsh 自己的 `ctx.commands` 注册表上的注册点。它刻意做成 `@lucky/dsh-tools` 的命令版：一个包、一行 patch，命令则是包里的模块。`/voice` 是它的第一条、也是今天唯一一条命令。再加一条命令，就是在 `voice.ts` 旁边加一个导出 `register(ctx)` 的模块并把它列进 `COMMANDS` —— 永远不是自己一个插件，也永远不是再加一行 patch。这里注册的命令都在模型之外解析：dsh 解析这一行、运行处理函数并自己追加 `command/run` / `command/done` 生命周期，因此没有任何调用方自己解析命令，也没有命令会开启模型回合。

这个包还带一个浏览器半（`client.js`，因为 manifest 声明了 `dsh.client` 而被加载）。dsh 主机的 `CommandDescriptor` 不带 label 或图标，dsh 自己的命令 UI 也只给内置命令提供外观；这个半包住菜单的候选项合成，给 `voice` 行补上「语音」和麦克风图标。Live2D 聊天输入触发（`packages/client/chat/src/input-trigger.tsx`）经 lucky RPC 而不是 dsh `commandUi` 读取主机目录，因此也提供同一份 lucky 自有命令外观。主机描述符、参数认领和执行仍然是 dsh 的。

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

bundle patch 只声明一行（`lucky-commands` → `@lucky/dsh-commands`）。工具插件由 `@lucky/dsh-tools` 作为子插件挂载；命令不是工具，因此本包需要自己的一行 —— 而第一条之后的每条命令都是包内的模块，而不是新的一行。`Config` 是空 schema，`inject = ['commands']` 保证了 `apply` 运行时注册表已存在。

`apply` 把 `COMMANDS` 的每一项都跑在自己的 try/catch 里：抛错的注册 —— 名字已被 dsh 或别的插件占用 —— 记一条 warn 后继续，其余命令照常落地，因此一个坏名字永远拖不垮整个包。

### 命令在哪两个界面生效

两个界面都经后端的命令闸门（`packages/dsh/core/src/loop.ts:888`）抵达处理函数：这一行在回合开启之前先拿 dsh 的注册表解析，处理函数返回的文本就是调用方回流的文本。聊天里的一句命令能抵达，是因为网关的入站路径走的正是同一个 `invoke`（`packages/dsh/core/src/loop.ts:827`），而控制台走的是同一张注册表 —— 因此没有任何界面自己解析命令，命令也永不开启模型回合。

### 添加一条命令

在 `voice.ts` 旁边加一个导出 `register(ctx: Context): void` 的模块，并在 `src/index.ts` 的 `COMMANDS` 里引入它。模块拥有自己的语法与处理函数；命令要切换的任何状态都属于本来拥有该状态的域，像 `voice.ts` 用 `ctx.get` 在调用时取到 `luckyGateway` 那样去取 —— 而不是搬进本包。名字必须在 dsh 注册表里空着，而这张表是全局的：`@lucky/dsh-commands` 与 dsh 自己的插件共用一个 CommandRuntime。

### `/voice`

管的是消息网关的语音回复：哪些消息会得到语音回复，以及唯一带真实语音频道的那个平台 —— 在那里回复是被说出来的，而不是发出去的。模式属于输入这一行所在的那个聊天 —— 也就是 hermes 自己的粒度，它的 `_voice_mode` 以 `<platform>:<chat_id>` 为键 —— 并作为该聊天的条目存进实例 `~/.lucky/gateway.json` 里的 `voice_modes`。参数表、语法与面向用户的文案都来自 hermes（`gateway/slash_commands.py:57,656`、`locales/en.yaml:453-468`）。

参数先被 trim 再转小写，因此 `/voice ON` 与 `/voice on` 走同一分支。

| 输入 | 模式 | 回复 |
|---|---|---|
| `on`、`enable` | `voice_only` | `Voice mode enabled.` + 语音消息说明 + `/voice tts` 指引 |
| `off`、`disable` | `off` | `Voice mode disabled. Text-only replies.` |
| `tts` | `all` | `Auto-TTS enabled.` + 所有回复都会带语音消息 |
| `status` | — | `Voice mode: <label>`，label 为 `Off (text only)` / `On (voice reply to voice messages)` / `TTS (voice reply to all messages)`；机器人已在语音频道里时再附频道块（`Voice channel: #<名字>`、`Participants: <n>`，以及每个成员一行） |
| `channel`、`join` | `all` | 加入调用者所在的语音频道，否则回答为何不行：`Voice channels are not supported on this platform.`、`This command only works in a Discord server.`、`You need to be in a voice channel first.`、`Failed to join voice channel. Check bot permissions (Connect + Speak).` |
| `leave` | `off` | `Left voice channel.`，或 `Not in a voice channel.` |
| 其它任何输入，包括空 | 切换 | `Voice mode enabled./disabled.` 后接 `**How /voice works**` 说明块；适配器有语音频道时再追加"实时语音频道"那一段 |

切换读的是*当前*模式：`off`、或未设（按 off 读）会把语音打开为 `voice_only`；`voice_only` 与 `all` 都把它关掉。

`channel` 与 `leave` 是 hermes 自己的分支（`gateway/slash_commands.py:668`）；决定这个聊天是否用语音作答的模式不受它们影响，只有一点例外：加入成功会设为 `all`，离开会设为 `off` —— 人在频道里，回复才是被说出来的（`run_voice.py:175`）。这里的频道说明比 hermes 的承诺更少：lucky 会合成、会说话，但不会听，因此没有转写可以承诺。

#### `/voice` 拒绝什么

错误结果里的文本都由用户直接读到。其中两种是拒绝：没有组合出的网关服务（本插件只注入命令注册表，因此没有网关行的组合会得到这个错误，而不是命令消失），以及当下没有任何聊天在驱动这个会话 —— `This session is not driven by a chat right now, so /voice has no chat to switch. Type it in the chat the bot is in.` 控制台正是会撞上第二种的界面：模式属于某个聊天，而一行背后没有聊天的命令没有地方存它。第三种是没能完成的加入 —— hermes 把 `/voice channel` 的其它所有结果都当作回复，只有握手失败（机器人缺 Connect 或 Speak 权限、语音服务器始终没起来）才是需要用户动手的错误。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

### 设计理念

- **注册表是 dsh 的。** 这里不发明任何命令机制：`ctx.commands.register` 就是接缝，名字就是全部身份，而 `command/run` / `command/done` 生命周期由 dsh 自己追加。
- **一个注册点，一行 patch。** 本包刻意镜像 `@lucky/dsh-tools`：一条命令的代价是一个模块加 `COMMANDS` 里一行，而不是一个新包加一行 patch，且所有 lucky 命令共用同一个上下文依赖（`commands`），不必各自背着。
- **命令的状态属于它的域。** `/voice` 持有网关若干方法（`voiceTargetOf`、`voiceModeOf`、`setVoiceMode`，以及语音频道那对 `voiceChannelJoin` / `voiceChannelLeave` 加 `voiceChannelInfo`）的结构化接口而不是一条包依赖边 —— 与后端路由读取该服务的方式相同 —— 并且自己什么都不写。频道那件事本身属于适配器：用什么加入、经什么说话、从什么断开，都不过本包的手。
- **解析与执行分离**，与 `@deepseek-ai/dsh-command-goal` 一致：`parseVoiceCommand` 拥有语法，`executeVoiceCommand` 拥有写入。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件：`name`/`inject`/`Config`、`COMMANDS` 列表、带隔离的 `apply` |
| [`src/voice.ts`](src/voice.ts) | `/voice` 命令：`MODE_BY_ARG`/`CONFIRM`/`STATUS_LABEL`、`helpText`（含语音频道那一段）、`parseVoiceCommand`、`executeVoiceCommand`、`register` |

### 未知参数为什么是切换

hermes 的处理函数没有未知参数分支：`status` 判断之后它直接落进切换分支（`gateway/slash_commands.py:699`），因此 `/voice foo` 在那边是切换，在这里也是。按原样移植而不是"修好"它，因为聊天对打错的参数已经有一个可发现性回复 —— 切换的说明块会把每个子命令都列出来。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [`../lucky-gateway/src/index.ts`](../lucky-gateway/src/index.ts) —— `luckyGateway` 服务：`voiceTargetOf`、`voiceModeOf`、`setVoiceMode`、`voiceChannelJoin` / `voiceChannelLeave` / `voiceChannelInfo`，以及它们背后的 `voice_modes` 字段写入。
- [`../lucky-gateway/src/types.ts`](../lucky-gateway/src/types.ts) —— `PlatformConfig.voiceModes` 与 `/voice` 以结构化接口镜像的 `VoiceMode` 联合。
- [`../lucky-gateway/src/parks.ts`](../lucky-gateway/src/parks.ts) —— `noteTurn` / `clearTurn` / `turnTargetOf`，`voiceTargetOf` 据以作答的那份在途回合声明。
- [`../../packages/dsh/core/src/loop.ts`](../../packages/dsh/core/src/loop.ts) —— `executeCommandGate` 与命令回复流，两个界面共用的咽喉。
- [`../lucky-tools/src/index.ts`](../lucky-tools/src/index.ts) —— 工具的同一套单入口形状，本包正是镜像它。
- [`../lucky-bundle/cordis.patch.yml`](../lucky-bundle/cordis.patch.yml) —— 挂载本插件的组合行。

-----

<a id="model-experience"></a>
## 模型体验

没有。被解析出的命令在模型之外执行 —— 注册表直接跑处理函数，不开启回合 —— 因此模型永远看不到命令这一行、它的回复，以及它切换的状态。dsh 把 `command/run` 与 `command/done` 记为只入日志的会话事件，而会话事件日志本来就会带上它们。本包不贡献提示词段，也不注册工具。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制描述本包今天不做的事。

- **名字被占用时只是跳过，不会告诉用户** —— `apply` 里的 catch 记下失败后继续，因此某个插件抢走 lucky 某条命令的名字时，命令从注册表里缺失而启动依然健康，日志行是唯一信号。
- **没有启用/禁用存储** —— 与把工具开关存在自己 dsh profile 行上的 `@lucky/dsh-tools` 不同，这里没有任何开关：只要该行被组合，`COMMANDS` 里每一项都会注册。
- **目录是 dsh 的** —— 描述符及其发现界面来自 dsh 的注册表，本包不自带任何列表界面。
- **注册只有一次** —— 命令在 `apply` 时注册，随 fiber 一起离开（宿主重启或重新挂载）；没有任何东西在运行时注销一条命令。

### `/voice`

- **背后没有聊天的一行会被拒绝** —— 模式属于某个聊天（与 hermes 相同），因此控制台里输入的 `/voice` 会得到无聊天可切换的错误并且什么都不存；在聊天里输入才是完整的交互。
- **`channel` 与 `leave` 未移植** —— hermes 的 Discord 语音频道加入/离开，以及其帮助块里的 `**Live voice channels (Discord)**` 段，都没有对应物：lucky 的适配器不加入任何语音频道。
- **命令只设置模式** —— hermes 的 `_set_mode` 还会翻动适配器按聊天的自动 TTS 标志；这里存下来的模式就是全部状态，由网关的回复路径读取。
- **回复在每个平台都是文本** —— 说明块是 markdown，会剥离 markdown 的平台会显示出星号。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>维护者的工作上下文 —— 点击展开</summary>

`name` 必须等于包名（`@lucky/dsh-commands`），否则 dsh 永不加载该插件；`inject = ['commands']` 就是全部依赖 —— `voice.ts` 在调用时经 `ctx.get` 解析 `luckyGateway`，这正是网关行缺席时命令也不会消失的原因。已安装的 dsh rc 线上，`CommandDefinition` 没有 `definitionId` 字段 —— 工作区 HEAD 才加了它 —— 因此注册只声明 name、description、input 提示与 handler，身份就是名字；这条以及接下来两条都属于 `src/voice.ts`。命令从 `invocation.agent.session.header.id` 读会话 id —— 与工具插件从自己的运行上下文读的是同一个访问器 —— 因为查找以会话为键。那个查找是 `voiceTargetOf`，它回答的是该会话在途网关回合所属的实例与聊天 —— 即 `noteTurn` 写入、停泊中继读取的那份声明 —— 而不是配置里的会话绑定：模式是聊天的，而一个会话只有当它的回合在途时才谈得上对应哪个聊天。`MODE_BY_ARG` 刻意声明为 `Record<string, VoiceMode | undefined>`：一个允许 `undefined` 的索引签名，才让未知参数的回退分支在插件 lint 档案强制的 `typescript/no-unnecessary-condition` 下仍然诚实。几张文案表按 hermes 的键序声明，这样与 `locales/en.yaml` 做 diff 时保持机械可比。

</details>
