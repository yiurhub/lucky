---
description: "宠物窗口的 Live2D 运行时：模型 stage 控制器 —— 资源加载、动作与表情派发、命中测试 —— 以及挂载它的 React 绑定。"
kind: "package-reference"
---

# @lucky/live2d-stage

[English](README.md) | 中文

## Summary

`@lucky/live2d-stage` 拥有宠物窗口里的 Live2D 模型。`stage.ts` 在一个容器元素上创建 stage、加载模型及其资源，并暴露应用其余部分驱动的 `StageController` —— 播放动作、设置表情、把被点击的部位解析回已配置的动作、上报模型锚点供气泡定位。`stage-component.tsx` 是 React 绑定：为某个 persona 挂载 stage、跟随 persona 切换，并向上报告就绪与锚点变化。控制器接口本身属于 `@lucky/live2d` —— 由后端包声明，这样模型调用的 stage 工具与执行它们的 stage 不会漂移。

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

```tsx
import { Stage } from '@lucky/live2d-stage/stage-component.js';
import { activeStage, createStage, setActiveStage } from '@lucky/live2d-stage/stage.js';

<Stage personaId={current.id} persona={current} onReady={onStageReady} onAnchor={placeBubbles} />;

// React 之外 —— 渲染层执行的工具调用，或全局热键：
activeStage?.playMotion('Tap');
```

`activeStage` 是窗口事件处理器伸手去拿的文档级句柄。挂载前是 `null`，卸载后又是 `null`，因此每个读取方都必须容忍这一点。

### When to choose it

从宠物窗口使用它，或从任何需要驱动宠物窗口所拥有的模型的地方 —— 热键处理器、渲染层执行的 stage 工具、动作面板的动作列表。**不**属于这里的是*显示哪个* persona、*何时*显示：persona 三元组住在 `@lucky/client-runtime` 的 store 里，由窗口决定。本包渲染递到它手上的模型。

### What `@lucky/live2d-stage` gives you

- **`stage-component.js`** —— `Stage`：挂载容器、为给定 persona 创建 stage、切换时拆除，并上报 `onReady`（模型已显示）与 `onAnchor`（模型头部位置，使气泡栈能坐落在其上方）。
- **`stage.js`** —— `createStage(container)`、带 `setActiveStage` 的 `activeStage` 句柄。
- **`StageController`** —— 从 `@lucky/live2d/stage-types.js` 再导出：动作/表情派发、部位命中测试、锚点上报。

### Observable success and failures

加载失败的模型会让 stage 保持未挂载、窗口显示其背景 —— 失败被记录而非抛出，因为宠物窗口没有可回退的东西，那里的异常会把整个窗口带下去。除宠物窗口外，`activeStage` 为 `null` 是所有窗口的正常状态，这正是调用方守卫而非假定的原因。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在 [Use this package](#use-this-package) 完整覆盖；本节说明它是如何产生的。

### Design concept

模块刻意切成单例句柄与 React 绑定两半。句柄存在是因为模型的消费者并非都是 React —— 全局热键在任何组件树之外触发，渲染层执行的工具调用从流上到达 —— 而绑定存在是因为挂载是一个生命周期。`activeStage` 是模块状态而非 context，两者因此能拿到同一个控制器而不必互相包裹。

### Source map

| File | Role |
|---|---|
| [`src/stage.ts`](src/stage.ts) | `createStage`、`activeStage` 句柄 |
| [`src/resolvers.ts`](src/resolvers.ts) | 纯函数：表情定义与动作目标的解析规则 |
| [`src/stage-component.tsx`](src/stage-component.tsx) | `Stage` 组件：挂载、persona 切换、就绪与锚点上报 |

### Where the model comes from

资源经 provider 层的 `live2d.*` RPC 方法（模型元数据与提示词）以及后端的 `/media/live2d/files/*` 字节路由解析，因此浏览器与桌面壳加载的是同一个 URL。persona 的 `live2d_config` —— 表情、点击动作、待机组 —— 叠加在模型文件之上，这就是 persona 切换是整体重挂载而非改参数的原因。模型可调用的 stage 工具声明在 `@lucky/live2d/tools.js`，而**在此处执行**：宿主机侧的工具体返回桩，调用以 `client-tool:` 帧到达聊天流，窗口把它派发进 `activeStage`。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ 家族](../README.md) —— 本域。
- [live2d 包](../../live2d/live2d/README.md) —— `StageController` 接口与 stage 工具声明的归属方，使模型的调用与本包的执行保持一致。
- [chat 包](../chat/README.md) —— 渲染层执行的 stage 工具调用所到达的流。

-----

<a id="model-experience"></a>
## Model Experience

直接影响，经由 stage 工具：`live2d_*`、`play_motion` 与表情设置器都声明为普通工具，模型像调用其他工具一样调用它们。调用在**这里**执行而非宿主机 —— 宠物渲染层在聊天流上收到它并驱动 `activeStage`。

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是任务清单。

- **每个文档一个 stage** —— `activeStage` 是模块状态，挂载两个模型的窗口会让后者静默胜出。
- **加载失败不会被呈现** —— 窗口显示背景并记录日志；没有任何东西告诉用户模型缺失，而 persona 仍显示为已选中。
- **控制器接口在另一个包里** —— `StageController` 声明于 `@lucky/live2d` 并在此再导出，那里的改动就是本包公开类型的改动。
- **Pixi 与 Cubism 运行时很重** —— 本包同时拉入两者，Web 应用的构建把它们隔离进 vendor chunk，正是为了让从不显示模型的窗口不必付这份代价。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这原本是 `apps/desktop/renderer/live2d/`，通过 `@renderer/live2d/stage` 访问的两个文件。控制台移出时它变成了一个包：persona 编辑器的 Live2D 头部预览需要同一个 stage 控制器，没有包的话控制台就得回伸手进应用树 —— 那将是唯一一个让 `@lucky/ui-settings` 无法抽离的依赖。

</details>
