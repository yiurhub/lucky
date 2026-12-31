---
description: "控制台的用量页：本地用量账本的 Token、缓存命中、成本与请求 KPI，趋势与构成图、五个月热力图，以及请求、服务商与模型表格。"
kind: "package-reference"
---

# @lucky/ui-settings-usage

[English](README.md) | 中文

## 概述

把本地用量账本呈现为 Token、缓存命中与成本。时间范围切换（近 7 天或近 30 天）与 Session 筛选作用于概览 KPI、Token 趋势、按天构成、请求日志、服务商统计与模型统计。五个月日历热力图始终展示全部 Session 的聚合。新的用量行通过事件 socket 到达并使查询失效，因此页面无需轮询即可更新。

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

本页注册为控制台的 `usage` 页面（`order: 50`，图标 `nav-usage`），只在控制台窗口挂载。页头包含时间范围标签与会话下拉框——所有 session、存活 session，以及会话已删除但用量仍保留的孤儿线程（标记为已删除）。下方依次是概览（真实 Token 总量、请求数与成本、输入命中/未命中/缓存写入/输出拆分、缓存命中率）、Token 趋势图、按天 Token 构成柱状图与热力图并排，随后是胶囊标签：请求日志（状态筛选、每页 20 行、跳页）、服务商统计与模型统计。悬停热力图可查看当天调用次数与命中数。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`usage-panel.tsx` 编排页面；`usage/query.ts` 中的 react-query hook 按范围、会话、页码或状态给每个查询设键，读取后端的聚合、趋势、请求日志、服务商统计与模型统计 API，并把空应答当作后端不可达而不是无数据。`useUsageEventBridge` 订阅不带会话过滤的 `usage.recorded`，并使全部用量查询失效。聚合始终按全部 session 拉取，以便会话下拉框列出每个线程，展示所用的块再在本地按 `bySession` 过滤。渲染拆分为纯展示组件——`kpis.tsx`、`trend-chart.tsx`、`bar-chart.tsx`、`heatmap.tsx`（纯 CSS 网格，固定五个月、全部 session 窗口）、三张表格，以及提供主题色的 `chart-theme.ts`；`shared.ts` 持有格式化函数与范围解析。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 控制台页面注册（`usage`，顺序 50） |
| [`src/usage-panel.tsx`](src/usage-panel.tsx) | 范围与会话筛选、布局、概览/趋势/构成/热力图、明细标签 |
| [`src/usage/query.ts`](src/usage/query.ts) | react-query 键、取数函数、`usage.recorded` 失效桥 |
| [`src/usage/kpis.tsx`](src/usage/kpis.tsx) | 概览 Token、成本与缓存命中汇总 |
| [`src/usage/trend-chart.tsx`](src/usage/trend-chart.tsx) | Token 趋势图 |
| [`src/usage/bar-chart.tsx`](src/usage/bar-chart.tsx) | 按天 Token 构成图 |
| [`src/usage/heatmap.tsx`](src/usage/heatmap.tsx) | 五个月日历热力图 |
| [`src/usage/request-log-table.tsx`](src/usage/request-log-table.tsx) | 带状态筛选的分页请求日志 |
| [`src/usage/provider-stats-table.tsx`](src/usage/provider-stats-table.tsx) | 按服务商统计表 |
| [`src/usage/model-stats-table.tsx`](src/usage/model-stats-table.tsx) | 按模型统计表 |
| [`src/usage/shared.ts`](src/usage/shared.ts) | 传输类型、格式化函数、范围解析 |
| [`src/usage/locales.ts`](src/usage/locales.ts) | `usage` 命名空间文案（中/英） |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md) —— 本页挂载所用的控制台页面注册表。
- [@lucky/usage](../../usage/usage/README.zh.md) —— 这些表格背后的 `~/.lucky/usage.db` 用量存储。
- [@lucky/client-runtime](../runtime/README.zh.md) —— 查询所用的 API 客户端与事件 socket。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染控制台页面，不贡献模型上下文。

#### KV Cache 影响

无——本页只读取用量账本，从不改动提示词文本或工具 schema。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 用量反映为模型调用写入 `~/.lucky/usage.db` 的行；未产生记录行的调用不会显示。
- 热力图始终是固定五个月窗口内全部 session 的聚合，不受所选时间范围与会话筛选影响。
- 会话下拉框的选择只在本地过滤聚合；某会话在当前范围内没有数据块时，页面回退到全部 session 的数据块。
- 请求日志的费用列显示存储的费用，行内没有价格时显示未定价标记，不做估算。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
