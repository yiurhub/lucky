---
description: "幸运的听写与入站语音消息背后的离线语音识别：sherpa-onnx 模型缓存，以及其上的流式与 Whisper 两个识别器。"
kind: "package-reference"
---

# @lucky/stt

[English](README.md) | 中文

## 概述

这个包把 16 kHz 单声道 PCM 变成文本，不联网、不经过云端。它把 sherpa-onnx 模型缓存在 `~/.lucky/voice-models/<id>/`，首次使用时下载（可续传、可暂停、可取消），并用用户选定的模型解码音频：流式 Zipformer 会在有人听写时输出实时片段，Whisper 模型则一次性批量解码整段音频。它只跑在 Node 上、不依赖 Electron，所以两棵树跑的是同一个识别器——桌面端主进程用它驱动听写并把每个事件转发给渲染进程窗口，后端用一次调用转写入站语音消息。它还拥有这件事的两种形态：流式会话（`startVoice` / `feedVoice` / `stopVoice`，含实时片段）与一次性的 `transcribePcm`。模型目录本身是 `@lucky/contracts/app-config` 的、与设置面板共用，所以在那里加一个模型就等于在所有地方都能下载、都能选中。这个包只做识别：它不采集音频、不拥有麦克风、没有端点检测（VAD），也不说话。

## 目录

- [使用这个包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用这个包

### 事件接收端（sink）

每一次运行都向 `VoiceSink` 汇报：一个事件一次调用，携带的正是桌面渲染进程已经在监听的那些频道名。

```ts
type VoiceChannel = 'voice:status' | 'voice:listening' | 'voice:transcript' | 'voice:download-done'
type VoiceSink = (channel: VoiceChannel, payload?: unknown) => void
```

这就是 Electron 接缝的全部——桌面端的 sink 就是 `(channel, payload) => sender.send(channel, payload)`，仅此一行，因此渲染进程收到的字节和以前完全一样。抛异常的 sink（窗口已销毁）由本包吞掉：已经离开的消费者不能把一次听写搞崩。没有汇报对象的调用方可以不传，`transcribePcm` 默认就不传。

唯一带类型的是 `voice:status` 的载荷 `VoiceStatus`——`{ phase, progress?, message?, modelId? }`，`phase` 取自 `StatusPhase`（`'downloading' | 'paused' | 'loading' | 'ready' | 'error'`）；另外三个频道就是名字所说的形状（`voice:listening` 是布尔，`voice:transcript` 是 `{text, isFinal}`，`voice:download-done` 是 `{modelId}`）。

### 听写（流式会话）

- **`startVoice(sink, opts)`**——`opts.modelId` 默认是流式 Zipformer。识别器就绪后 resolve；此前存在的会话（或还在途中的启动）会先被拆掉。`voice:listening` 在模型下载/加载之前就发 `true`，这样输入框能在快捷键按下的瞬间锁定并亮起光晕，而不是等加载完。
- **`feedVoice(buf)`**——一个 16 kHz 单声道 16 位 PCM 缓冲区，长度任意。流式模型立刻解码该块，并以不超过每 100 ms 一次的频率发 `voice:transcript` `{isFinal:false}`；Whisper 模型只做累积。这里没有会话参数、也没有 sink 参数：活动会话持有 `startVoice` 装上的那个 sink。
- **`stopVoice(sink)`**——冲刷并结束。流式：发出输入结束信号、抽干解码器、发最终 `{isFinal:true}` 文本。Whisper：把累积的全部解码一次并发出。没有活动会话时调用是安全的（除了推动活动会话标志之外什么也不做）。最终文本发给会话自己的 sink；`voice:listening` 的 `false` 发给这里传入的 sink。

### 一次性（一条入站语音消息）

**`transcribePcm(pcm, opts?)`**——整段音频在内存里进，去掉首尾空白的文本出（没有语音时是 `''`）。`opts.modelId` 默认流式模型；`opts.sink` 可选。它复用已缓存的识别器，所以一次听写已经加载过的模型只花一个流的代价、不重新加载。磁盘上还没有的模型会先下载，并像听写流程一样把进度汇报给 sink。

### 模型管理

| 调用 | 作用 |
|---|---|
| `listVoiceModels()` | 目录里每个模型加上它的 `downloaded` 标记与总 `sizeBytes`。只读；设置面板可以放心轮询 |
| `downloadVoiceModel(sink, modelId)` | 预下载而不武装识别器；除下载被暂停外都会发 `voice:download-done`。网络失败会以 `friendlyError` 的消息 reject，而不是抛出原始错误 |
| `pauseVoiceDownload(modelId)` / `cancelVoiceDownload(modelId)` | 翻转正在运行的下载状态；没有下载在跑时返回 `false`。取消会等写句柄释放后才返回，调用方因此可以放心删掉半成品 |
| `removeVoiceModel(modelId)` | 删除模型目录并丢掉缓存的识别器 |
| `supported()` | x64 上的 `win32`/`linux`。其他平台上两个入口点都会在碰到原生插件之前抛错 |

| 位置 | 作用 |
|---|---|
| `~/.lucky/voice-models/<modelId>/` | 模型文件本身，以及下载中的每个文件一个 `.part`；根目录来自 `getLuckyDir()` |
| `LUCKY_HF_MIRROR`（环境变量） | 首次失败重试时替换掉 `huggingface.co` 的主机名；留空则禁用镜像回退 |
| `~/.lucky/voice-models/<modelId>/<file>.part` | 是续传点而不是垃圾：下一次下载用 `Range: bytes=N-` 接着写 |

### 可观察的成功与失败

一次运行的各个阶段在 sink 上可见：构造识别器时是 `loading`，会话武装好是 `ready`，下载中是 `downloading` 并带 0-1 的累计 `progress`（按整个模型算，不按单文件），下载中途停下是 `paused`，武装失败是带消息的 `error`。`downloadVoiceModel` 从不发错误状态——它改为 reject promise，因为设置面板在 await 它，再来一个状态事件就会把同一个失败弹两次。

`transcribePcm` 在不支持的平台、模型文件不符合目录布局、以及下载失败时抛错；解码抛异常时返回空文本而不是错误文本。`stopVoice` 吞掉解码错误、不发文本，这就是"什么都没听到"的样子。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内情——点击展开</summary>

本节解释这个包为什么长这样；可观察行为已在[使用这个包](#use-this-package)里写全。

### 设计概念

这个包是从桌面端主进程里抬出来的，所以形状就是桌面端的：一个模块、一个模块级 `session`、一个按模型缓存的识别器表。抬出来改变的只有唯一那处 Electron——`WebContents` 变成了 `VoiceSink`，而且频道名原样保留，这样桌面端那一半只是适配器、不是翻译层。

两种识别器只在一个地方决定：`getRecognizer` 把识别器和它所服务的种类一起返回（`LoadedRecognizer`）。之后每个分支都按 `kind` 收窄，而不是重新推导模型是什么；两者都按角色（文件名匹配 `encoder`/`decoder`/`joiner`/`token`）从同一份模型规格里取文件，所以规格里的文件名改了也不用动加载器。

识别器按模型 id 缓存且从不释放——模型加载才是贵的一步，建流很便宜，所以第二次听写、以及第一次之后的每次 `transcribePcm`，几乎不花代价。只有 `removeVoiceModel` 会丢掉一个。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | sink 契约、模型层（`listVoiceModels`、`downloadVoiceModel`、`removeVoiceModel`、`ensureModel`、`download`）、两个识别器、流式会话与 `transcribePcm` |
| [`src/sherpa-onnx-node.d.ts`](src/sherpa-onnx-node.d.ts) | 纯 JS 插件的环境类型声明。`index.ts` 会引用它，因为编译这个包的程序只能靠这份声明解析 `sherpa-onnx-node`，没有别的东西会把它拉进来 |

### 两个识别器

**流式**路径是 `OnlineRecognizer` 加 Zipformer transducer，并开启端点规则（`rule1` 2.4 秒 / `rule2` 1.2 秒静音，`rule3` 20 秒语句）。每次 `feedVoice` 接收波形、抽干 `isReady`，并在 `committedText + partial` 变化时发出它；到达端点时把片段并入 `committedText` 并重置解码器，让下一段从干净状态开始。一次性音频走同样的流但从不重置，整段因此是一次连续解码——这也是它适合短音频的原因。

**Whisper** 路径是 `OfflineRecognizer`：整场听写的块都以 Float32 累积，停止时解码一次，`language: ''`（自动检测）除非规格里钉死了某个语言。没有实时片段——一段文本，多语言。

两条路径之前，`feedVoice` 都把 s16le 转成 Float32 `[-1,1]`：这个除以 32768 就是全部输入契约，这里缩放写错不会报错、只会静默产出垃圾。

### 模型层

`ensureModel` 是模型目录唯一的写入者。它先逐个检查文件（快路径就是一堆 `stat` 加一次陈旧 `.part` 清理），然后一个文件一个文件地下载，进度按整个模型的比例汇报。每个文件都经过 `download`：跟随重定向、用 `Range` 头从已有的 `.part` 续传、写入后改名——而失败的抓取在错误冒出去之前会用镜像主机重试一次。

暂停与取消是下载循环在两次块写入之间观察的每模型标志，而不是套接字层的 abort：暂停时循环关闭写流（不是 destroy——Windows 会在那个回调之前释放文件句柄，这正是下一次写入不会撞上 `EPERM` 的原因）并保留 `.part`；取消时删掉半成品并抛 `已取消`。`downloadDone` 是取消所 await 的 promise，保证调用方去删的目录没有人在写。

### `transcribePcm`

一次性调用是在缓存识别器上建的一条流，而不是会话：它完全不碰模块级 `session`，所以后端转写和桌面端听写可以同时在途。它会先确保文件在位，走的就是听写流程那条下载路径——全新安装下第一条入站语音消息要付模型下载的代价。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [STT 域](../README.md)——这个包所处的位置。
- [`apps/desktop/src/stt.ts`](../../../apps/desktop/src/stt.ts)——Electron 那一半：main.ts 注册的面向 IPC 的流程，以及那一行 `sinkFor(sender)` 适配器。
- [`client/contracts/src/app-config.ts`](../../client/contracts/src/app-config.ts)——`VOICE_MODELS`、`resolveVoiceModel`、`HF_MIRROR_HOST` 与 `hfMirrorUrl`：本包读取而从不复制的目录。
- [`client/ui-settings/src/general/voice-model-row.tsx`](../../client/ui-settings/src/general/voice-model-row.tsx)——通过 `window.lucky.voice` 列出、下载、暂停与删除这些模型的设置面板。
- [`api/routes/capability/tts.ts`](../../api/server/src/routes/capability/tts.ts)——同族能力，也是识别路由会采用的形状。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词面。没有任何工具把识别暴露给模型；这个模块由桌面端主进程和某个转写入站语音消息的后端路径导入。

#### KV Cache 影响

无——这里没有任何东西进入请求前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了这个包何时不合适、何时需要运维上的注意。它们是当前的约束，不是任务清单。

- **没有端点检测、也不切片**——`transcribePcm` 一趟解码一整个缓冲区，长音频怎么切是调用方的事。流式模型在一条语音消息那样的几秒钟上表现最好。
- **每种类型一次一个模型，每个模型 id 一个识别器**——缓存按 id 键存放且从不淘汰；只有 `removeVoiceModel` 会移除条目，所以在四个模型之间来回切换的用户会在内存里留着四个识别器，直到进程重启。
- **Whisper 要另下一份模型**——它是目录里的另一个模型，不是流式模型的某种模式，所以多语言批量识别在首次使用前需要自己那份下载。
- **首次使用是带内下载**——包括后端第一次 `transcribePcm`；全新安装下它可能让一个回合挂着，直到约 200 MB 下完。
- **下载一次只开一条连接**——文件用各自一次 `https.get` 顺序抓取；卡住的抓取不会被超时重试，只会等错误之后换成镜像那一次尝试。
- **准确率是模型的事**——没有标点恢复、没有热词/上下文偏置、没有置信度输出；`getResult().text` 里是什么，调用方就拿什么。
- **`~/.lucky/voice-models` 是进程全局的**——两个 lucky 进程共用这个目录和里面的 `.part` 文件，彼此之间没有加锁。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

这份开发备注是维护者的工作上下文，明确不具权威性——已发布的行为与限制以上面各节和代码为准。

- 原生插件不带 `.d.ts`，而且是动态导入的：`loadLib` 之所以存在，是因为求值这个模块会加载本地二进制，在 CI 会跑到的某些平台上会让进程启动就崩。保持导入是惰性的，并保持在 `supported()` 后面。
- 环境声明是被**引用**的，不只是放在源码旁边——不进程序里的 `.d.ts` 不给任何东西提供类型，而这个包会被多个程序编译（桌面端检查程序、host 程序、plugins 程序），它们各自 include 的树不同。
- `sherpa-onnx-node` 在这里声明，**也**在 `apps/desktop/package.json` 里声明：桌面端的打包器会把 `@lucky/stt` 内联进主进程 bundle、并让原生插件保持外部，所以打包后的应用仍然要在 bundle 旁边放好它。把它从桌面端依赖里删掉会坏掉安装包，而不是 typecheck。
- 目录留在 `@lucky/contracts`——渲染进程的设置面板读的是同一批行，在这里复制一份就会让"模型 id 是什么意思"出现第二个事实来源。
- 频道名刻意就是桌面渲染进程的那几个，而不是一套中立的词汇：这正是 sink 契约换来的东西（一行的适配器），也是改写会付出的代价。

</details>
