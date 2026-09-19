---
description: "桌面客户端唯一的契约面：Electron 主进程、沙箱 preload 与浏览器渲染层共同遵守的窗口尺寸、IPC 信封形状、config schema 与 dsh host 状态通道。"
kind: "package-reference"
---

# @lucky/contracts

[English](README.md) | 中文

## Summary

`@lucky/contracts` 承载 `apps/desktop` 三个运行时上下文必须共享的值。主进程打成 node 产物，渲染层打成浏览器产物，preload 沙箱化地跑在两者之间 —— 三张互不可见的模块图，因此任何它们必须达成一致的常量、schema 或类型都在这里声明一次，再按包名导入。本包是纯粹的数据与推导：窗口尺寸边界、渲染层解包的 `BackendEnvelope`、ask/approval IPC 两端共同校验的 Zod schema、以及 dsh host 桥使用的两个 IPC 通道名。它不注册任何东西、不持有状态、不做任何 I/O。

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

```ts
import { WINDOW_LIMITS, WINDOW_DEFAULTS } from '@lucky/contracts/app-config.js';
import { AskRequestSchema, ASK_DEFAULTS, askConfigToCssVars } from '@lucky/contracts/ask-config.js';
import { DSH_HOST_STATE_CHANNEL } from '@lucky/contracts/dsh-host.js';
import type { BackendEnvelope, MessageCursorPage } from '@lucky/contracts/types.js';

const ask = AskRequestSchema.parse(payload);          // IPC 两端用同一个 schema 校验
document.body.style.cssText = askConfigToCssVars(ask.config);   // 渲染层自行推导样式
ipcRenderer.on(DSH_HOST_STATE_CHANNEL, (_e, state: DshHostState) => { /* … */ });
```

每个 specifier 都带 `.js` 扩展名，并通过包的 `exports` 映射解析 —— 类型走源码，运行走构建出的 `lib/`。

### When to choose it

当某个形状必须跨越 main/preload/renderer 边界时用它。只被一个上下文使用的形状不要放这里，行为也不要放这里：本包会推导值（缩放后的窗口几何、CSS 变量映射），但绝不触碰窗口、IPC 通道或文件系统。已有归属的领域形状 —— `@lucky/settings` 的 `Live2DConfig`、`McpServerSpec`、`Persona`，`@lucky/session` 的 `SessionMessage`、`MessagePage`，以及 `@lucky/registry` 的形状 —— 一律再导出而非重述，归属方始终是唯一定义。

### What `@lucky/contracts` gives you

- **`app-config.ts`** —— `WINDOW_LIMITS`、`WINDOW_DEFAULTS`、主进程扫描用的模型文件 glob、`TTS_DEFAULTS`、`VOICE_INPUT_DEFAULTS` 与 `CHAT_INPUT_DEFAULTS`。
- **`voices.ts`** —— 语音输入模型目录：`VOICE_MODELS`、带默认回退的 `resolveVoiceModel(id)`，以及把 Hugging Face 链接改走已配置镜像的 `hfMirrorUrl(url, host)`。
- **`ask-config.ts`** —— ask 窗口的整套契约：Zod 请求/回复 schema、几何与锚点策略、文案与样式 token 形状、`ASK_DEFAULTS`、`mergeAskConfig(base, override)`，以及让窗口配色来自数据而非样式表的 `askConfigToCssVars(c)`。
- **`approval-config.ts`** —— approval 窗口的 Zod 请求/回复 schema、选项与目标联合类型，以及 `APPROVAL_DEFAULTS`。
- **`dsh-host.ts`** —— dsh 桥使用的两个 IPC 通道名（`DSH_HOST_STATE_CHANNEL`、`AGENTS_TITLEBAR_CHANNEL`）与主进程推送的 `DshHostState`。
- **`types.ts`** —— 结构性词汇：expression 与 click-action 注册表、`BackendEnvelope<T>`、`MessageCursorPage`、persona/session/registry 的再导出，以及 `ManageableSource`。

### Observable success and failures

Zod schema 是强制点：格式错误的 ask 或 approval 载荷会在 IPC 边界被解析它的那一端拒绝，因此只改了一端的形状变化会大声失败，而不是渲染出一个空窗口。`resolveVoiceModel` 永不返回 undefined —— 未知或缺失的 id 回退到目录默认项。本包没有运行时副作用，导入某个子路径只加载该模块。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在 [Use this package](#use-this-package) 完整覆盖；本节说明它是如何产生的。

### Design concept

本包不持有状态、不做 I/O，因此每个模块要么是常量表，要么是 Zod schema，要么是对其的纯推导。它真正编码的决策是**归属**：已有领域包的形状按导入再导出而非复制，因此 `Live2DConfig` 只有一个定义，本包无法与它漂移。它自己声明的只有无其他归属者 —— IPC 信封、窗口尺寸与 ask/approval 窗口词汇。

### Source map

| File | Role |
|---|---|
| [`src/types.ts`](src/types.ts) | 结构性词汇，以及 settings/session/registry 的再导出 |
| [`src/app-config.ts`](src/app-config.ts) | 窗口尺寸限值与默认值、模型 glob、TTS/voice/chat 输入默认值 |
| [`src/voices.ts`](src/voices.ts) | 语音模型目录、`resolveVoiceModel`、`hfMirrorUrl` |
| [`src/ask-config.ts`](src/ask-config.ts) | ask schema、几何/锚点/文案/样式类型、`ASK_DEFAULTS`、`mergeAskConfig`、`askConfigToCssVars` |
| [`src/approval-config.ts`](src/approval-config.ts) | approval schema、选项/目标联合类型、`APPROVAL_DEFAULTS` |
| [`src/dsh-host.ts`](src/dsh-host.ts) | dsh host IPC 通道名与 `DshHostState` |

### Build shape

本包遵循仓库唯一的约定：`exports` 把每个子路径映射到类型的 `src/*.ts` 与运行的 `lib/*.js`，`pnpm build:plugins` 产出 `lib/` 一侧。消费者是三个不同的打包器 —— 渲染层的 vite、主进程的 tsdown，以及 preload 自己的 CJS 通道 —— 它们都不解析本包源码，真正运行的是构建出的 `lib/`。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ 家族](../README.md) —— 本包是其全部的域，以及旁边的 `tsdown.client.ts` 预设。
- [settings/ 家族](../../settings/README.md) —— 本包再导出的 `Live2DConfig`、`McpServerSpec` 与 persona schema 的归属方。
- [session/ 包](../../session/session/README.md) —— `SessionMessage` 与 `MessageCursorPage` 所特化的分页形状的归属方。

-----

<a id="model-experience"></a>
## Model Experience

没有直接影响 —— 本包不组装任何提示文本、不注册任何工具。它只通过再导出的 persona 与 session 类型间接影响模型，那些类型由其他包组装进提示。

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是任务清单。

- **它是一个集合包，不是单一 seam** —— 各模块消费者互不相关、没有共享契约；导入 barrel 会把 Zod schema 与语音目录一起拉进来。只需要一个常量的消费者应使用子路径。
- **其中三个模块是窗口词汇而非应用词汇** —— `ask-config`、`approval-config` 以及 `app-config` 中 ask/approval 的那部分描述的是两个 MPA 窗口。将来不需要它们的窗口仍会带上它们。
- **再导出面会掩盖漂移** —— `types.ts` 从三个包再导出，那里的一次破坏性改动会以桌面端的类型错误呈现，而非在源头。
- **这里没有任何构建期校验** —— 一个消费者不再使用的常量不会留下痕迹；只有 typecheck 关卡会发现不再存在的形状。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这 1,042 行原本是 `apps/desktop/src/shared/*`，直到桌面端被切成 dsh 的形状。此前渲染层通过 `@shared` 别名引用它们，意味着浏览器产物会编译主进程的源文件 —— 而当外壳迁到 ESM 包 + CJS preload 之后，这个别名在运行时报出 `ERR_REQUIRE_ESM`，同时所有 typecheck 都是绿的。迁到一个带显式 `exports` 映射的包，正是让 preload 的模块格式从巧合变成构建期属性的那一步。

</details>
