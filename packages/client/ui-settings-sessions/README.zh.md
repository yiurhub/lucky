---
description: "控制台的会话页：列出全部会话，支持按会话绑定角色与模型、切换会话、新建与删除，以及实时的轨迹分布和上下文用量读数。"
kind: "package-reference"
---

# @lucky/ui-settings-sessions

[English](README.md) | 中文

## 概述

列出 dsh 持有的全部会话，并随回合与元数据变化保持列表实时更新。每张卡片显示该会话的角色与模型选择器、轨迹分布条、上下文占用读数，以及打开、切换或删除会话的操作。可用 ID 与可选角色新建会话，双击非活跃卡片切换当前会话。新建会话不会切换当前会话，绑定是单独的动作。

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

本页注册为控制台的 `sessions` 页面（`order: 40`，图标 `nav-sessions`），只在控制台窗口挂载。它先等健康状态报告 `live` 与 `hostReady` 再读取列表，随后在事件 socket（`session.added`、`session.removed`、`session.meta-changed`、`gateway.ready`）、窗口重新可见和页面被激活时刷新。当前会话排在列表最前，其余会话按最后更新时间排序。

单击当前会话卡片会在 dsh 中打开该会话（`openSessionInDsh`：桌面在 agents 窗口中执行 dsh 自己的打开会话调用，浏览器打开 dsh UI 标签页）；单击非活跃卡片会等待 220 ms，让双击可以通过 `sessions.bind` 切换当前会话。卡片上的角色与模型下拉框只重绑该会话——角色选择器写入 `config.json` 的 `personas` 映射中该会话的条目，模型选择器写入 dsh 自己的会话模型选择，未设置时以全局默认作为占位提示。新建会话弹窗展示 ID、角色、后端配置的工作目录以及新建后将使用的模型。删除会打开确认框，写明目标及其后果（从 dsh 归档、清除 lucky 绑定、保留日志与用量）。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`sessions-panel.tsx` 用 `listSessions({ stats: false })` 读取轻量行，再通过 `getSessionStats` 以三个并发槽位补全统计，当前会话优先；列表读取在一条链上串行，最小间隔 1200 ms，并携带写代际，避免写操作之前发出的迟到应答把已删除的行恢复回来。卡片统计驱动 `KindBars`（系统、用户、上下文、已压缩、助手、工具、子工具）与 `UsageRing`，后者的填充是把 dsh token-meter 的 `contextPressure` 交给 `contextOccupancy`（dsh 自己的折叠，不是 lucky 侧重算）。`SessionCard` 负责单击/双击计时、按会话的角色与模型下拉框以及删除触发；`NewSessionForm` 与 `DeleteSessionBody` 与面板放在一起，`diff-viewer.tsx` 导出的 `DiffCard` 供审批窗口的 diff 视图使用。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 控制台页面注册（`sessions`，顺序 40） |
| [`src/sessions-panel.tsx`](src/sessions-panel.tsx) | 列表读取、限速、统计补全、新建/删除/绑定流程 |
| [`src/sessions/session-card.tsx`](src/sessions/session-card.tsx) | 卡片布局、角色/模型选择器、打开/切换/删除手势 |
| [`src/sessions/charts.tsx`](src/sessions/charts.tsx) | 轨迹分布条与上下文占用环 |
| [`src/sessions/context-occupancy.ts`](src/sessions/context-occupancy.ts) | 把 dsh `contextPressure` 映射为占用环 |
| [`src/sessions/diff-viewer.tsx`](src/sessions/diff-viewer.tsx) | 导出 `DiffCard`（`@lucky/ui-settings-sessions/sessions/diff-viewer.js`） |
| [`src/sessions/shared.ts`](src/sessions/shared.ts) | 会话行类型与相对时间格式化 |
| [`src/locales.ts`](src/locales.ts) | `sessions` 命名空间文案（中/英） |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md) —— 本页挂载所用的控制台页面注册表。
- [@lucky/session](../../session/session/README.zh.md) —— 会话行形状与当前会话指针。
- [@lucky/agent](../../core/agent/README.zh.md) —— agent 注册表与面向会话的兼容面。
- [@lucky/ui-window-agents](../ui-window-agents/README.zh.md) —— 桌面上打开会话所用的 agents 窗口。

-----

<a id="model-experience"></a>
## 模型体验

间接相关：当前会话决定回合使用哪段角色提示词与哪个模型，按会话的角色与模型选择器改变这些绑定；列表本身不贡献提示词内容。

#### KV Cache 影响

切换当前会话会改变下一回合的提示词组装；同一会话内修改角色会重写 `lucky:persona` 段，使该段之后的前缀缓存失效。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 删除会话会从 dsh 归档并清除 lucky 绑定，但 `$DSH_HOME` 中的会话日志与 `~/.lucky/usage.db` 中的用量行按设计保留。
- 列表读取至少间隔 1200 ms 限速，因此极快的外部变化可能稍有延迟才出现。
- 新建会话弹窗只展示后端默认工作目录与 dsh 的全局默认模型，新建时不能在这里选择二者。
- 模型下拉框只列出 dsh 目录报告的模型路由；目录不可用期间保留上一次已知列表。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
