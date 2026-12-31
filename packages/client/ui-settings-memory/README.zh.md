---
description: "控制台的记忆页：基于后端 memory.graph 数据的 L1/L2/L3 记忆图谱、可读索引、详情栏、额度条与记忆整理操作。"
kind: "package-reference"
---

# @lucky/ui-settings-memory

[English](README.md) | 中文

## 概述

记忆页把 lucky 的记忆可视化为分层图谱：L1 原子（memory 工具条目、用户画像原子、知识事实与文档）、L2 场景（拥有一组原子的来源块）以及 L3 画像/角色节点。页面从后端读取绑定会话的图谱，因此 notes、知识文件与角色卡仍是唯一事实源，不存在第二份存储。层 tab 聚焦视图，额度条展示字符用量，右侧栏以可读索引和搜索、键盘导航镜像同一张图，详情栏展示选中节点。“整理记忆”按钮在后端运行一次记忆蒸馏并刷新图谱。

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

本包声明 `lucky.client.windows = ["console"]`，并向 `ctx.pages` 注册 `memory` 页面（图标 `nav-memory`，order 30）。

- 头部提供刷新与“整理记忆”；整理会为绑定会话运行 `memory.distill`，以 toast 报告场景与画像数量并重新拉取图谱。
- 层 tab“全部 / L3 画像 / L2 场景 / L1 原子”聚焦图谱并显示计数动画；额度条展示记忆与用户的 `charCount/charLimit` 以及会话标签。
- 画布是固定的 1000 × 640 SVG 层级布局（不是 force 模拟）：原子位于所属场景下方，场景支撑画像或角色，只有真实关系才绘制成员、支撑与关联边。节点可点击、用方向键浏览、通过搜索定位；尊重减少动效设置。
- 未选中节点时右侧栏列出 L3、L2、L1 节点；选中后打开详情栏，显示层与种类徽标、标题、元信息、特质 chip、额度条、正文与关闭按钮。
- 页面提供加载骨架、可重试的错误态、后端报告 `available: false` 时的引擎未就绪提示，以及图谱无节点时的空状态。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 以懒加载注册页面。`src/memory-panel.tsx` 负责查询（来自 `@lucky/client-runtime/remote` 的 `invoke('memory.graph', { session })`，按活动会话为键，在页面激活、窗口聚焦与整理后重新拉取）、层 tab、额度条、右侧栏与详情栏。`src/memory/graph.ts` 从 payload 派生节点、连线与层计数，使用确定性坐标、按词元重叠的关联边，并把超过 `MAX_VISIBLE_ATOMS = 10` 的原子折叠为“更多”节点。`src/memory/brain-graph.tsx` 渲染 SVG 分层带、连线、搜索结果与键盘导航；`src/locales.ts` 保存双语文案，`src/memory-panel.module.css` 提供作用域样式。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/memory](../../memory/memory/README.zh.md)——其 notes 与知识文件为本图提供数据的引擎中立记忆包。
- [@lucky/ui-settings](../ui-settings/README.zh.md)——控制台页面注册表与刷新辅助。
- [@lucky/ui-primitives](../ui-primitives/README.zh.md)——`NavTabs`、`TextInput`、`EmptyState`、`Skeleton` 与图标。
- [@lucky/client-runtime](../runtime/README.zh.md)——RPC 客户端、store、i18n 与 toast 总线。
- [@lucky/ui-settings-general](../ui-settings-general/README.zh.md)——选择展示哪个会话记忆的会话选择器。

-----

<a id="model-experience"></a>
## 模型体验

页面展示其他包注入提示词的记忆内容（会话 `MEMORY.md`、`USER.md`、知识事实与绑定的角色卡），其“整理记忆”操作通过 `memory.distill` 触发一次 LLM 蒸馏。本包本身不贡献提示词段或工具，因此不添加模型上下文。

#### KV 缓存影响

不贡献模型上下文，因此对 KV 缓存没有影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 图谱始终读取绑定会话（`settings.sessionId`，缺省为 `main`）；其他会话的记忆不可见，与 notes 的按会话隔离一致。
- 每个场景在画布上最多绘制 10 个原子；其余原子折叠为“更多”节点，不能单独选中。
- 页面只在激活、窗口聚焦、手动刷新或整理后重新拉取；不订阅实时记忆更新。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
