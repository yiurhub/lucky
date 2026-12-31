---
description: "lucky 桌面宠物的 Live2D 工具契约与磁盘模型解析器，供追踪舞台工具如何到达模型、或 ~/.lucky/live2d 下的模型从何而来的维护者阅读。"
kind: "package-reference"
---

# @lucky/live2d

[English](README.md) | 中文

## 概述

本包承载宠物身上宿主与 web 应用都需要的那两样东西：Live2D 工具契约——由 dsh 工具注册表发布的声明，以及由 web 应用执行的实体——和 `~/.lucky/live2d/` 下模型树的解析器。web 应用挂上舞台时工具实体会驱动它，没有舞台时则返回宿主侧的存根文本，正因如此本模块不携带任何 DOM 与 PIXI，宿主也能在完全没有舞台的情况下注册这些工具。模型由用户安装在 `~/.lucky/live2d/` 下：本包不携带任何模型，也不解包或安装模型。舞台本身、其控制器实现、动作、点击反应与逐模型显示配置都留在 web 应用里：本包不提供运行时，也不注册服务。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

工具契约是宿主发布的东西：`@lucky/dsh-tools` 从导出的常量构建每一行 `ctx.tools`，而宠物窗口的 `client-tool:<name>` 分发器（[`apps/web/src/app.tsx`](../../../apps/web/src/app.tsx)）在同一份 `LIVE2D_TOOLS` 列表里查找到转发过来的调用，并用同一个实体对着自己的舞台执行。两侧都按包名导入——指向桌面应用树内部的相对路径已不再是契约的一部分。包入口（`@lucky/live2d`）再导出工具契约与角色 → 已安装模型匹配规则；仅限 Node 的模型解析器从 `@lucky/live2d/models.js` 导入。

### 何时选择

当宿主需要把舞台工具暴露给模型、当 web 应用需要执行从 chat 流收到的调用、当后端需要解析磁盘上的模型树、或当角色需要匹配到已安装模型时，选择本包。不要用它渲染模型（舞台及其实现属于 `@lucky/live2d-stage`），也不要用它保存逐模型的显示配置（`live2d-config.json` 与 `persona.json` 的 `live2d_model` 在别处）。没有模型树的部署依然有效：`~/.lucky/live2d/` 缺失时只会列出空列表。

### 本包提供什么

- **`LIVE2D_TOOLS`。** 按声明顺序排列的全部舞台工具——`live2d_expression`、`live2d_expression_stack_control`、`live2d_set_param`、`play_motion`——均为 `defineTool` 构建、并用 `ToolMeta` 包上卡片提示（`displayKeys`）的 `ToolDecl` 行。
- **各个工具常量。** 每个工具也单独导出，消费方无需遍历列表即可注册或解析其中一个。声明（名称、描述、参数 schema）与实体同处一个常量：不存在第二处描述工具的地方。
- **`attachStage(stage | null)`。** 实体所驱动的模块本地句柄。`@lucky/live2d-stage` 在控制器挂载时用它挂上控制器、卸载时传 `null`；它为 null 时每个实体都跳过舞台调用并返回存根文本。
- **舞台类型面。** `StageController`——模型加载/卸载、口型同步参数、表情与表情栈、动作播放、参数读/写/blip、部位命中测试，以及供选择器渲染的各类清单（动作、表情、部位）——以及 `RuntimeModel`（`Live2DModel<Cubism4InternalModel>`），即工具与舞台实现共同书写所依据的类型。
- **模型解析器。** `models.js` 上的 `resolveModel`、`listModels`、`readModelFile` 与 `modelResources`——`~/.lucky/live2d/` 下磁盘目录树的唯一解析器，`live2d.*` RPC 方法与 `/media/live2d/files/*` 路由经它向两侧宿主提供模型。
- **角色 → 模型匹配。** `persona-model.js` 上的 `personaModelId` 与 `personaHasLive2dModel`——两侧宿主共用的纯规则：角色按其 `live2d_model` 解析，否则按自身 id，并在该目录本身或其下命中已安装模型（与 `resolveModel` 遍历的子树一致）。`models.js` 上的 `watchModelTree` 与 `invalidateModelList` 让后端在模型树变化时广播 `live2d:changed`。

### 可观测的成功与失败

挂上舞台时工具调用会驱动舞台并返回 `<参数>: executed client-side by the Live2D renderer`；没有挂上舞台时，同一个实体会跳过它的舞台调用并返回同样的文本，因此只有宿主的一侧运行在模型看来是空操作而不是错误。`live2d_set_param` 是唯一检查输入的实体（写入前先看 `Number.isFinite`）；未知的表情名、动作组或参数 id 属于运行时应忽略的内容，而不是本包应校验的内容。

磁盘上的模型树是唯一的目录。`~/.lucky/live2d/` 不存在时 `listModels` 返回空列表，`resolveModel` 对未知 id 或任何逃出根目录的路径返回 null，`readModelFile` 拒绝模型目录之外的文件。只要一个含有 `*.model3.json` 清单的目录落到根目录下，模型就变得可见；它被移除且缓存列表失效后便消失。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

本节解释契约与模型解析器为何是现在这个形状；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

一份契约，两个运行时。工具声明必须对宿主可见（宿主把它发布进 `ctx.tools`，而宿主没有舞台），工具实体必须能在 web 应用中执行（web 应用才有舞台）。与其复制声明，两者同处一个常量——而实体是通过模块本地句柄而非导入舞台模块来触达舞台的，这正是本文件能在没有 DOM、没有 PIXI、也没有应用别名的树里编译的原因。在宿主里该句柄始终为 null，实体因此退化为存根文本而不是失败。

第二个决定是类型面与它所描述的实现分开存放。`stage-types.ts` 声明 `StageController` 与 `RuntimeModel`；它从 `pixi-live2d-display` 的唯一导入是类型导入，构建时被擦除，这也是该依赖能作为本包的 devDependency 而非运行时依赖的原因。

模型解析以文件系统为先：`models.ts` 按需遍历 `~/.lucky/live2d/`，并以目录 mtime 作为缓存键，因此文件系统始终是目录，本包也不会长出第二份、与之分叉的「模型是什么」视图。本包不携带任何模型。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/tools.ts`](src/tools.ts) | 各工具常量、`LIVE2D_TOOLS`、舞台句柄与 `attachStage`、存根文本 |
| [`src/stage-types.ts`](src/stage-types.ts) | `StageController` 与 `RuntimeModel`——工具与舞台共享的类型面 |
| [`src/models.ts`](src/models.ts) | `~/.lucky/live2d/` 下磁盘目录树的模型解析器 |
| [`src/persona-model.ts`](src/persona-model.ts) | 浏览器安全的角色 → 已安装模型匹配辅助函数（Node 调用方经 `models.js` 再导出） |
| [`src/index.ts`](src/index.ts) | 浏览器安全的入口：工具契约与角色 → 模型匹配规则 |

### 工具契约

每个工具都是 `ToolMeta({ displayKeys })(defineTool(body, declaration))`：`defineTool` 承载实体与身份（名称、描述、参数 Zod schema），`ToolMeta` 承载设置卡片渲染所需的内容。每个实体都通过可选链走模块本地句柄调用舞台，并返回一行结果，因此在宿主侧或无舞台的执行是一次成功的空操作，而不是抛错。`LIVE2D_TOOLS` 是两侧共同遍历的声明顺序列表——宿主据此注册，web 应用据此分发。

### 舞台类型面

该接口是按舞台的契约而非其实现书写的：它命名调用方可以做的一切（加载模型、为画布快照同步绘制、驱动口型同步参数、注册表情名或精确的 name/file 定义、播放动作组、读/写/blip 参数、命中测试部位、列出模型暴露的内容），并有意排除 `pixi-live2d-display` 运行时自己拥有的部分——眨眼、呼吸、鼠标跟踪与物理都不是这里的可配置面。`RuntimeModel` 固定 Cubism 4 变体，使 `internalModel.coreModel` 与动作管理器无需强制转型链即可获得类型。

### 模型解析器

模型是 `~/.lucky/live2d/` 下持有 `*.model3.json` 清单的目录；`resolveModel` 从角色所指目录开始深度优先遍历，拒绝解析到根目录之外的 id，并按目录 mtime 记住清单。`listModels` 把根目录遍历成相对的正斜杠 id，并按根目录 mtime 缓存列表；`modelResources` 读取清单中的 `FileReferences`（缺失时回退到散落的 `.exp3.json` / `.motion3.json` 文件）；`watchModelTree` 监听模型树变化，在目录缺失时创建空根目录，从而观察到之后落下的模型。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Live2D 域](../README.md)——本包与 providers、TTS、usage 域之间的关系。
- [`plugins/lucky-tools/src/live2d.ts`](../../../plugins/lucky-tools/src/live2d.ts)——把 `LIVE2D_TOOLS` 投影进 `ctx.tools` 的 dsh 插件。
- [`packages/client/live2d-stage/src/stage.ts`](../../client/live2d-stage/src/stage.ts)——`StageController` 的实现与 `attachStage` 的调用点。
- [`apps/web/src/app.tsx`](../../../apps/web/src/app.tsx)——执行转发调用的 `client-tool:<name>` 分发器。
- [`api/rpc/media.ts`](../../api/server/src/rpc/media.ts)——`live2d.*` RPC 方法（`listModels`、`model`、`getPrompt`、`setPrompt`、`dispatch`），以及 [`api/routes/capability/live2d.ts`](../../api/server/src/routes/capability/live2d.ts)——`/media/live2d/files/*` 模型字节（控制台下拉框经上面的 `models.js` 绑定的磁盘模型树）。
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts)——桌面端驱动的 `live2d-config` schema。
- [`packages/client/live2d-stage/`](../../client/live2d-stage/README.md)——拥有舞台、运行时与播放的客户端包。

-----

<a id="model-experience"></a>
## 模型体验

间接地，经由本包声明的四个工具：`@lucky/dsh-tools` 把它们注册进 `ctx.tools`——在控制台里禁用的工具（保存在 tools 行自己的 dsh profile 设置中）根本不会被注册——因此它们的名称、描述与参数 schema 会随每轮的工具目录到达模型，而调用会在 web 应用中运行其实体，并以返回的存根行作为工具结果。

#### KV Cache 影响

工具定义属于请求前缀的一部分：修改工具的`名称`、描述或 schema 会使每个 session 的已缓存前缀失效，与其他任何目录变更一样。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了契约与模型解析器做什么、不做什么。它们是当前的包约束，不是任务清单。

- **没有挂上舞台时工具实体是惰性的**——模块本地句柄按模块实例存在，因此注册了工具却没挂上舞台的宿主对每次调用都返回存根文本；这里没有任何东西能分辨两者的差别。
- **工具结果不说明实际发生了什么**——存根行是固定文本加参数，因此模型无法区分「舞台已执行」与「无舞台的空操作」，运行时静默忽略未知 id 也与真正执行了看起来一模一样。
- **舞台类型面仅类型且以开发依赖安装**——`pixi-live2d-display` 是 devDependency，其类型导入会被从构建后的 lib 中擦除，因此这些类型依赖工作区的提升安装来解析，而不是消费方自己的依赖。
- **不携带内置模型**——模型由用户安装在 `~/.lucky/live2d/` 下；目录树缺失时列表为空，舞台在安装模型之前会显示其「找不到模型」错误。
- **目录树即目录**——任何持有 `*.model3.json` 清单的目录都会被报告为模型；格式错误的清单在舞台加载时暴露，而不是在这里校验。
- **嵌套改动依赖外部失效**——在已有模型目录内增删清单不会改变根目录 mtime，因此 `listModels` 依赖 `invalidateModelList`（由模型监听器调用）才能看到变化。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确非权威——已发布的行为与限制以上文各节与代码为准。

- 这份契约由「没有舞台的宿主」与「有舞台的 web 应用」共用：新增工作请保持声明/句柄的切分，绝不要从 `tools.ts` 导入舞台模块，否则宿主的构建会直接编不过。
- 包入口保持浏览器安全（只再导出 `tools.ts` 与 `persona-model.ts`）；`models.ts` 等仅限 Node 的模块留在各自的子路径后，客户端 bundle 因此永远不会引入 `node:fs`。
- 模型只由用户安装：不要再往本包里加回内置种子或默认模型安装路径。

</details>
