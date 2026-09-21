---
description: "桌面端的组合型组件与图标集：模态外壳、toast 栈、宠物窗口的动作面板、provider 图标，以及精选的图标索引。"
kind: "package-reference"
---

# @lucky/ui-components

[English](README.md) | 中文

## Summary

`@lucky/ui-components` 比 `@lucky/ui-primitives` 高一层：套件是按钮与字段，这里是窗口把它们组装成的组件。`form-modal/` 是每个编辑对话框都用的模态外壳，带保存阶段的外观；`toast.tsx` 是瞬时通知栈；`action-panel.tsx` 是宠物窗口的右键菜单，它读 chat store 拿到被操作的消息、读 stage 拿到模型动作；`provider-icon.tsx` 与 `icon-picker.tsx` 从 `icons/` 下的精选索引渲染。本包只做呈现（唯一例外是动作面板的动作经 `@lucky/client-runtime`），不持有状态。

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
import { FormModal, Field } from '@lucky/ui-components/form-modal/index.js';
import { ToastItem } from '@lucky/ui-components/toast.js';
import { ProviderIcon } from '@lucky/ui-components/provider-icon.js';
import { parseDiff } from '@lucky/ui-components/diff.js';

<FormModal title="新建角色" phase={phase} onSubmit={save}>…</FormModal>;
<ProviderIcon provider={p} size={20} />;
```

每个 specifier 指向一个文件；本包不声明 barrel，因为这里的 barrel 会把图标索引（111 个资源）拖进每个只想要一个 toast 的窗口。

### When to choose it

当某个组件被多个窗口需要，或被一个看不到应用树的包需要时用它。`form-modal`、`provider-icon`、`icon-picker`、`inspector-seal` 与 `heartbeat-dot` 是控制台依赖的五个；`action-panel`、`bubble-overlay`、`toast` 属于宠物窗口；`diff.js` 属于 approval 窗口。这里也没有任何原语；那些在下面一层的包里。

### What `@lucky/ui-components` gives you

- **`form-modal/`** —— `FormModal` 与 `Field`，以及再导出的 `useSaveAction`：带 idle/saving/success/error 外观的模态外壳，与让快速保存仍可感知的最短保持时长。
- **`toast.tsx`** —— `ToastItem`：单条瞬时通知，进出场有动效且尊重 reduced-motion。
- **`action-panel.tsx`** —— 宠物的右键菜单：复制、重新生成、朗读、播放动作 —— 这些动作读 chat store 与活的 stage。
- **`bubble-overlay.tsx`** —— 气泡栈的动画呈现层。
- **`provider-icon.tsx` / `icon-picker.tsx`** —— 从精选索引取出 provider 图标，配一个可搜索的选择器。
- **`inspector-seal.tsx`** —— manifest 模态使用的蜡封母题，及其 `InspectorSealState` 词汇（状态联合本身住在 `@lucky/client-runtime`，因此保存阶段机与蜡封不会漂移）。
- **`diff.ts`** —— `parseDiff`，approval 窗口文件头背后的 unified diff 解析器：一个文件的文件名、路径与增删行数。
- **`icons/`** —— 精选图标索引及其元数据表，手工维护而非生成。

### Observable success and failures

`FormModal` 是带真实契约的组件：它驱动 `useSaveAction` 的阶段机，因此不抛错地完成动作的调用方落到 `success`，抛错的落到 `error` 并带上所抛消息。toast 栈相反 —— 通知是即发即忘，在突发中丢掉一条是被接受的，而不是排队。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在 [Use this package](#use-this-package) 完整覆盖；本节说明它是如何产生的。

### Design concept

本包持有介于**套件与窗口之间**的组件：它们组合 `@lucky/ui-primitives`、读运行时、且形状跨窗口稳定。它编码的唯一架构判断是：读应用状态的组件仍然被允许 —— 与作为叶子的 `@lucky/ui-primitives` 不同 —— 只要它读的状态是共享的而非某个窗口私有的。`heartbeat-dot.tsx` 正是原本在套件里、因这条判断被推过来的那个。

### Source map

| File | Role |
|---|---|
| [`src/form-modal/`](src/form-modal) | `FormModal`、`Field` 与 `useSaveAction` 的再导出 |
| [`src/action-panel.tsx`](src/action-panel.tsx) | 宠物的右键菜单，建立在 chat store 与活的 stage 之上 |
| [`src/bubble-overlay.tsx`](src/bubble-overlay.tsx) | 气泡栈的动画呈现 |
| [`src/toast.tsx`](src/toast.tsx) / [`src/heartbeat-dot.tsx`](src/heartbeat-dot.tsx) | 瞬时通知；后端存活指示点 |
| [`src/provider-icon.tsx`](src/provider-icon.tsx) / [`src/icon-picker.tsx`](src/icon-picker.tsx) | provider 图标与可搜索选择器 |
| [`src/inspector-seal.tsx`](src/inspector-seal.tsx) / [`src/diff.ts`](src/diff.ts) | 蜡封母题；unified diff 解析器 |
| [`src/icons/`](src/icons) | 精选索引及其元数据 |

### The icon index is the package's weight

`icons/extracted/index.ts` 导入它列出的每一个资源 —— SVG 内联，PNG/WebP 走 URL —— 且该表手工维护，重新生成被刻意不支持，因为那些名字就是 API。这也是本包没有 barrel 的原因：导入一个组件不该加载 111 个资源，而两个需要该索引的消费者（`provider-icon`、`icon-picker`）直接导入它。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ 家族](../README.md) —— 本域。
- [ui-primitives 包](../ui-primitives/README.md) —— 这些组件所组合的套件。
- [client-runtime 包](../runtime/README.md) —— 动作面板与指示点读取的 store。

-----

<a id="model-experience"></a>
## Model Experience

间接影响。动作面板暴露用户对模型回复可做的消息级动作，provider 图标渲染在产生该回复的模型旁边 —— 两者都不组装提示文本、不注册工具。

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是任务清单。

- **没有 barrel 是必然的** —— 每个消费者导入一个文件路径。加 barrel 会把图标索引拖进不需要它的窗口；代价是导入面无法从一个地方被发现。
- **图标索引手工维护** —— 新的 provider 图标在有人把它加进表之前不会出现；没有生成器，也不打算有。
- **两个组件读状态，其余不读** —— 本包与套件之间的边界是按组件逐个判断，不是 linter 能检查的规则。
- **diff 解析器很小** —— `parseDiff` 把整份 diff 描述成一个文件，并按行首字符计增删；头部不被识别的 diff 会报 `Unknown file` 而不是抛错。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这些原本是 `apps/desktop/renderer/components/` 与 `renderer/icons/`，它们的文件在 `renderer/ui/components/` 下积了一层再导出 shim —— 每个都是两行、转发到真实文件的转发件，好让调用点能任选一个路径。抽离删掉了这些 shim，随后包边界回答了 shim 存在时被回避的问题：读应用状态的组件不是套件原语，`heartbeat-dot` 就凭这条测试从 `@lucky/ui-primitives` 搬到了这里。

</details>
