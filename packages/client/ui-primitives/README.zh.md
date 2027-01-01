---
description: "共用的 UI 套件：每个窗口都从它组合的控件、布局原语、浮层、窗口外框与图标集 —— 面板不必再重写按钮样式。"
kind: "package-reference"
---

# @lucky/ui-primitives

[English](README.md) | 中文

## Summary

`@lucky/ui-primitives` 是每个 Lucky 窗口的构建基件 —— 宠物浮层、控制台、ask、approval、flyout 与 agents 外壳渲染的都是同一套控件、卡片、模态框与标题栏。它存在的意义是让面板去**组合** `Button`、`Section`、`Modal`，而不是重新给它们写样式：dsh 的 token 词汇（`--lucky-*`，由 `@lucky/ui-theme/dsh-theme.css` 映射到 Lucky 的名称）在这里被消费一次，所有调用点自动继承主题、焦点环与动效。本包只做呈现 —— 不持有应用状态，不访问后端，不拥有任何路由；它唯一伸手去够的是外壳的 `window` API，用于它绘制的窗口外框。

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
import { Button, Section, TextInput, SearchInput, Modal, Tabs, EmptyState, Icon } from '@lucky/ui-primitives';
import { CodeEditor } from '@lucky/ui-primitives/code-editor.js';

<Section index={1} title="模型">
  <TextInput defaultValue="default" clearable onValueChange={onName} />
  <SearchInput placeholder="搜索模型" onValueChange={setQuery} />
  <Button variant="primary" onClick={save}>保存</Button>
</Section>
<Icon name="settings" size={16} />
```

### When to choose it

在写任何别的窗口已经渲染过的元素之前，先用套件。新的视觉处理属于原语本身，而不是调用方：手写按钮的面板，就是下一次 token 变更时会与主题漂移的面板。**不**属于这里的是任何绑定应用状态的东西 —— `HeartbeatDot` 会读健康 store，所以它住在上一层包里，`@lucky/ui-components/heartbeat-dot.js`，而不是把 store 拖进套件。

`CodeEditor` 刻意不在 barrel 中：它会拉入 CodeMirror，而 barrel 再导出会让每个导入了任意原语的窗口 —— 包括经由窗口外壳的 ask 与 approval —— 都下载它。请用子路径导入（`@lucky/ui-primitives/code-editor.js`）。

### What `@lucky/ui-primitives` gives you

- **控件** —— `TextInput`、`TextArea`、`Toggle`、`Slider`、`Button`、`Link`（`controls.tsx`），以及用于从集合中选择/搜索的 `Dropdown`、`SearchableSelect`、`ChipInput`、`SearchInput`。所有表单控件通过导出的 `useControllableState` 同时支持受控（`value`/`checked`/`values`/`open`）与非受控（`defaultValue`/`defaultChecked`/`defaultValues`/`defaultOpen`）；值变更通过 `onValueChange` 直接回传（字符串/数字/id/数组），`Toggle` 使用 `onCheckedChange`；原生输入转发 ref，接受 `id`/`name`/`required`/`disabled`/`readOnly`，并在适用处提供 `size`（`sm`/`md`）与 `invalid`。控件高度遵循同一套尺度：`Button` 为 `sm` 28px（行内/工具栏默认）、`field` 32px（与 32px `dsh-field` 同排的表单动作）或 `md` 36px（对话框主操作）；`Dropdown` 除 36px 胶囊与 28px `sm` 紧凑尺寸外，还提供 32px 的 `field` 表单外观（`variant="field"`）。`TextInput` 的清除/显隐按钮在 disabled 或 read-only 时隐藏。barrel 也导出各组件 prop 类型（`ButtonProps`、`TextInputProps`、`SearchInputProps` 等）。
- **布局** —— 带标题分组的 `Section`/`Field`、`Card`、`DataRow`、`ChannelStrip` 与其条头状态标签 `ChannelStatusTag`、支持受控/非受控选择（`value`/`defaultValue`/`onValueChange`）及左右方向键/Home/End 导航的 `NavTabs`/`Tabs`，以及支持 `renderItem`/`label` 自定义自适应网格的 `AdaptiveGridSkeleton` 与 `useAdaptiveCount` 钩子。`Field` 会把 `htmlFor` 与单个子控件的 `id`/`aria-describedby`/`aria-invalid`/`aria-required` 关联起来，并用 `role="alert"` 呈现校验错误。
- **浮层** —— 负责进出场过渡的 `Modal`、`ModalShell`、`useModalPresence`。`Modal`/`ModalShell` 支持 `open`/`defaultOpen`/`onOpenChange`，把 Tab 焦点锁在最顶层对话框内、关闭时把焦点还给打开者、挂载期间锁定页面滚动，通过 `aria-labelledby`/`aria-label` 命名对话框，支持 `description` 与 `confirmLoading`/`confirmDisabled`；内部控件已处理或输入法组合中的按键不会被越过，嵌套下拉框与编辑器可以保留自己的 Enter/Escape。
- **下拉与搜索** —— `Dropdown`（单选/多选、可搜索、自定义值、portal 定位且视口内翻转、供表单提交的隐藏 input）与 `SearchableSelect` 支持受控/非受控选择与展开状态，将 `aria-expanded`/`aria-controls`/`aria-activedescendant` 关联到 listbox，支持方向键/Enter/Escape 键盘导航（跳过禁用项）、点击外部关闭，并把高亮项滚动到可视区域。`SearchInput` 是共享搜索框（前置图标、可选 `LoadingIndicator` 圆环、清除按钮，以及固定在最右端的尾部 `actions`，`aria-busy`、`sm`/`md` 尺寸）。`LoadingIndicator` 是共享圆环加载指示器（合成器旋转、reduced-motion 下静止），供按钮、加载占位与行内状态标签复用。
- **窗口外框** —— `Titlebar` 与 `WindowControls`（无边框窗口按钮，走 `shell.window.windowControls`）、用于拖动移动区域的 `useDragWindow`，以及 `TITLEBAR_HEIGHT_VAR` —— 挂载中的标题栏把实测高度发布到 `--ui-titlebar-h` 自定义属性下，供任何需要避开外框的布局读取，而不是假定一个偏移量。
- **状态占位** —— `EmptyState`、`Skeleton`、`AsyncContent`（一个包装里同时给 loading/error/empty）以及只读标签 `Badge`。`variant` 选择填充式 `success` / `warn` / `error` / `info` / `neutral` / `accent`、细边线 `outline` / `outline-success` / `outline-warn` / `outline-error` / `outline-business`、`solid-error`、等宽 `code` 或媒体上的 `overlay`；`dot` 加前置状态点，`mono` 改用等宽字体，`pill` 让 outline 变体呈胶囊形，span 属性（`title`、`role`、`aria-*`）原样透传。错误占位使用 `role="alert"` 播报；加载占位设置 `aria-busy`。
- **`markdown-labels.js`** —— `useMarkdownLabels()`：供 dsh `MarkdownText` 使用的本地化界面文案（复制/已复制、代码/换行/不换行、脚注），按语言版本 memo 化；barrel 也导出。
- **图标集** —— `Icon` 与 `IconName` 联合类型，基于 `icon.tsx` 里内联的 `paths` 映射；也可通过子路径 `@lucky/ui-primitives/icon.js` 导入，让轻量窗口跳过整个套件 barrel。
- **`code-editor.js`** —— CodeMirror 编辑器，仅子路径可用；支持受控 `value` / 非受控 `defaultValue`，编辑通过 `onValueChange` 回传。

### Observable success and failures

套件从 token 渲染，因此窗口显示异常意味着 `--lucky-*` token 缺失或拼错，而不是 class 缺失。`WindowControls` 与 `useDragWindow` 是两个带运行时契约的组件：它们驱动外壳的窗口 API，在 `shell` 为 `null` 的浏览器里是 no-op —— 这正是同一批组件能在普通浏览器标签页里复用的原因。这里没有组件会因为缺少 prop 而抛错：没有 children 的组件照样渲染它的外框。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在 [Use this package](#use-this-package) 完整覆盖；本节说明它是如何产生的。

### Design concept

套件是叶子节点：它只导入 `react` 与 `@lucky/client-runtime/host.js` 那个空安全的 `shell`，不导入任何携带应用状态的东西。正是这个属性让每个窗口 —— 包括两个轻量 MPA 入口 —— 都能依赖它而不把应用图一起拉进来，也正是那个绑定状态的组件被推回去的原因。样式是 token 优先的：组件携带解析为 `--lucky-*` 变量的类名，主题通过层叠而非 props 到达，社区 dsh 主题覆写别名 token 后无需改动即可影响这些组件。

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | barrel —— 除 CodeMirror 编辑器外的全部 |
| [`src/controls.tsx`](src/controls.tsx) | `TextInput`、`TextArea`、`Toggle`、`Slider`、`Button`、`Link` |
| [`src/icon.tsx`](src/icon.tsx) | `Icon` 与 `IconName` 联合类型，基于内联的 `paths` 映射 |
| [`src/titlebar.tsx`](src/titlebar.tsx) / [`src/window-controls.tsx`](src/window-controls.tsx) | 共用窗口外框与其无边框控件 |
| [`src/modal.tsx`](src/modal.tsx) | `Modal`、`ModalShell`、`useModalPresence` |
| [`src/async-content.tsx`](src/async-content.tsx) / [`src/skeleton.tsx`](src/skeleton.tsx) / [`src/empty-state.tsx`](src/empty-state.tsx) / [`src/loading-indicator.tsx`](src/loading-indicator.tsx) | 每个面板都在重复的 loading/error/empty 三件套，以及共享圆环加载指示器 |
| [`src/code-editor.tsx`](src/code-editor.tsx) | CodeMirror 编辑器 —— 仅子路径 |
| [`src/env.d.ts`](src/env.d.ts) | 拉入 `window.lucky` 环境声明，使套件可独立 typecheck |

### The icon set

`src/icon.tsx` 把每个字形都留作内联 `paths` 里的一条 —— 24×24 轮廓、1.6px 描边、用 `currentColor` 上色 —— `IconName` 由这些键推导而来，因此加一个图标就是加一条，不需要另外维护联合类型。精选的 111 个品牌资源索引是另一回事，它住在 `@lucky/ui-components`。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [client/ 家族](../README.md) —— 这些包所属的域。
- [contracts 包](../contracts/README.md) —— `shell` 类型所来自的 `window.lucky` 面，以及面板之间传递的与 `IconName` 相邻的形状。
- [ui-theme 包的 token 映射](../ui-theme/src/dsh-theme.css) —— 这些组件消费的 `--lucky-*` token 绑定到 Lucky 名称的地方。

-----

<a id="model-experience"></a>
## Model Experience

无 —— 本包不组装提示文本、不注册工具。它是桌面客户端的渲染半边，位于所有触及模型的决策的下游。

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

这些限制界定了本包何时不合适或需要额外照顾。它们是当前约束，不是任务清单。

- **barrel 不是免费的** —— 导入一个原语会加载整个套件的模块图。只需要一个控件、别无他求的窗口要为其余部分付出代价。
- **它无法容纳绑定状态的组件** —— 任何读 store 的东西都会把应用图拖进来，因此这类组件住在上一层包里，套件也就失去了本可拥有的内聚性。
- **token 只被消费，不被校验** —— 拼错的 `--lucky-*` 名字解析为空并渲染成无样式；构建期没有任何东西会发现它。
- **它按路径被消费，不产出构建** —— 包的 `exports` 指向 `src/`，因此 vite 直接编译这些源码，没有 `lib/`。Web 应用打包器之外的消费者无法使用它。

<a id="dev-note"></a>
### Dev Note

<details>
<summary>维护者上下文 —— 点击展开</summary>

这些组件原本是 `apps/desktop/renderer/components/primitives/` 加上 `components/icon.tsx`，通过一个 `@renderer/ui/primitives` barrel 访问，而那个 barrel 本身又是另一个再导出的再导出。这次抽离把三层别名跳转收敛成一个包名，更有用的是让套件的边界变得可检查：伸手去拿 store 的组件现在会解析失败，而不是悄悄把窗口和应用耦合起来。`HeartbeatDot` 是唯一没通过这项检查的组件，它落在上一层包 `@lucky/ui-components` 里 —— 这正是这道边界存在的目的。

</details>
