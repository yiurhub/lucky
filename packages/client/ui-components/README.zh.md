---
description: "桌面端的组合型组件：模态外壳、toast 栈、宠物窗口的动作面板、provider 图标与来源驱动的图标选择器。"
kind: "package-reference"
---

# @lucky/ui-components

[English](README.md) | 中文

## Summary

`@lucky/ui-components` 比 `@lucky/ui-primitives` 高一层：套件是按钮与字段，这里是窗口把它们组装成的组件。`form-modal/` 是每个编辑对话框都用的模态外壳，带保存阶段的外观；`toast.tsx` 是瞬时通知栈；`action-panel.tsx` 是宠物窗口的右键菜单，列出共享运行时注册表中由插件贡献的宠物动作；`provider-icon.tsx` 与 `icon-picker.tsx` 渲染来自已注册 provider 来源的图标；本包不内置图标资源。本包只做呈现（唯一例外是动作面板的动作经 `@lucky/client-runtime`），不持有状态。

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

<FormModal open={open} title="新建角色" phase={phase} onConfirm={() => void submit()} onOpenChange={setOpen}>…</FormModal>;
<ProviderIcon name={p.displayName} icon={p.icon} iconUrl={p.iconUrl} size={20} />;
```

每个 specifier 指向一个文件；本包不声明 barrel，因为这里的 barrel 会把全部组件拖进只需要一个 toast 的窗口。

### When to choose it

当某个组件被多个窗口需要，或被一个看不到应用树的包需要时用它。`form-modal`、`provider-icon`、`icon-picker`、`inspector-seal` 与 `heartbeat-dot` 是控制台依赖的五个；`action-panel`、`bubble-overlay`、`toast` 属于宠物窗口；`diff.js` 属于 approval 窗口。这里也没有任何原语；那些在下面一层的包里。

### What `@lucky/ui-components` gives you

- **`form-modal/`** —— `FormModal` 与 `Field`，以及再导出的 `useSaveAction`：带 idle/saving/success/error 外观的模态外壳，与让快速保存仍可感知的最短保持时长。`FormModal` 通过 `onOpenChange` 支持受控 `open` 与非受控 `defaultOpen`、可选 `description`，通过 `aria-labelledby` 命名对话框，在 `saving` 阶段忽略 Enter，并在保存期间阻止 Escape/遮罩/关闭按钮取消。`Field` 会把 `htmlFor` 与单个子控件关联，并用 `role="alert"` 的 `error` 取代 hint。
- **`toast.tsx`** —— `ToastItem`：单条瞬时通知，进出场有动效且尊重 reduced-motion。
- **`action-panel.tsx`** —— 宠物的右键菜单：每行都是 `ctx.petActions` 的贡献项；条目支持键盘导航（`menuitem` + ArrowUp/ArrowDown/Home/End），Escape 与点击外部关闭。内置功能固定显示，「退出」固定在底部；按条件触发的条目与新注册的插件动作在「退出」上方的「更多」按钮行左侧展开（底部与该行对齐）。槽位 40px、间距 4px，主列在宠物窗内垂直居中（8 行时上下各留 6px）；溢出列通过滚轮滚动且不显示滚动条、没有分页按钮，固定主列保持不动。按钮提示改用共享的 dsh `Tooltip` 原语（portal、视口感知定位、悬停延迟、键盘聚焦即时显示、遵循减弱动效），补齐指向锚点的箭头，锚点不再带原生 `title`，避免双重提示。
- **`bubble-overlay.tsx`** —— 气泡栈的动画呈现层。
- **`provider-icon.tsx` / `icon-picker.tsx`** —— 从本机来源目录取出 provider 图标，配一个基于 `SearchInput` 的可搜索选择器；`IconPicker` 支持受控 `value` 与非受控 `defaultValue`，通过 `onValueChange(icon, iconUrl)` 回传，加载本机图标目录时显示自适应中性骨架网格；字母徽章回退会大写化单词名，图片加载失败时回退徽章。
- **`inspector-seal.tsx`** —— manifest 模态使用的蜡封母题，及其 `InspectorSealState` 词汇（状态联合本身住在 `@lucky/client-runtime`，因此保存阶段机与蜡封不会漂移）。
- **`diff.ts`** —— `parseDiff`，approval 窗口文件头背后的 unified diff 解析器：一个文件的文件名、路径与增删行数。
- **Provider 图标** —— `ProviderIcon` 渲染服务端下发的 `iconUrl`（或自定义图片源），无图时回退字母徽章；`IconPicker` 过滤调用方传入的本机来源图标目录。

### Observable success and failures

`FormModal` 是带真实契约的组件：调用方持有 `useSaveAction` 并把 `phase` 传下来，因此不抛错地完成动作的调用方落到 `success`，抛错的落到 `error` 并带上所抛消息；模态在状态行与确认按钮上呈现该阶段。toast 栈相反 —— 通知是即发即忘，在突发中丢掉一条是被接受的，而不是排队。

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
| [`src/action-panel.tsx`](src/action-panel.tsx) | 宠物的右键菜单，读取 UI、角色与 chat store |
| [`src/bubble-overlay.tsx`](src/bubble-overlay.tsx) | 气泡栈的动画呈现 |
| [`src/toast.tsx`](src/toast.tsx) / [`src/heartbeat-dot.tsx`](src/heartbeat-dot.tsx) | 瞬时通知；后端存活指示点 |
| [`src/provider-icon.tsx`](src/provider-icon.tsx) / [`src/icon-picker.tsx`](src/icon-picker.tsx) | provider 图标与可搜索选择器 |
| [`src/inspector-seal.tsx`](src/inspector-seal.tsx) / [`src/diff.ts`](src/diff.ts) | 蜡封母题；unified diff 解析器 |

### 图标来自本机 provider 来源

本包不内置图标库。`IconPicker` 接收 `providers.providerIcons` RPC 返回的目录（由已注册的 provider 来源插件发布），`ProviderIcon` 渲染该 `iconUrl` 或自定义图片源，无法取图时回退字母徽章。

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

无。动作面板只是基于 `ctx.petActions` 贡献项的客户端界面，provider 图标渲染既有 provider 元数据；两者都不组装提示文本、不注册工具，也不向模型暴露状态。

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是任务清单。

- **没有 barrel 是必然的** —— 每个消费者导入一个文件路径；加 barrel 会把全部组件急切拖进只需要一个组件的窗口。
- **两个组件读状态，其余不读** —— 本包与套件之间的边界是按组件逐个判断，不是 linter 能检查的规则。
- **diff 解析器很小** —— `parseDiff` 把整份 diff 描述成一个文件，并按行首字符计增删；头部不被识别的 diff 会报 `Unknown file` 而不是抛错。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这些原本是 `apps/desktop/renderer/components/` 与 `renderer/icons/`，它们的文件在 `renderer/ui/components/` 下积了一层再导出 shim —— 每个都是两行、转发到真实文件的转发件，好让调用点能任选一个路径。抽离删掉了这些 shim，随后包边界回答了 shim 存在时被回避的问题：读应用状态的组件不是套件原语，`heartbeat-dot` 就凭这条测试从 `@lucky/ui-primitives` 搬到了这里。

</details>
