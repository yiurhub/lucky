---
description: "用量统计域地图：全局的逐次调用 token 与成本账本、其读取查询，以及 lucky 用量仪表盘背后的成本模型。"
kind: "package-group"
---

# usage/ —— 用量统计域

[English](README.md) | 中文

## 概述

usage 域保存每次模型调用花费几何的记录。`~/.lucky/usage.db` 这一张全局 SQLite 账本按 assistant 消息 id 为每次调用保存一行，由 dsh firehose tap 写入，被控制台的聚合、请求日志与统计读回。它有意与 session 无关——用量在 session 重置或删除后依然存活——并且只负责存储与计价；仪表盘形状属于 API 路由。

## 目录

- [包](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包

| 包 | 作用 | ctx key |
|---|---|---|
| [`usage/`](usage/README.md) | `usage_log` schema 与写入路径、只读的聚合与分页查询、逐次调用成本，以及 provider 用量归一化 | —（普通模块：`writeUsageRow()`、`readUsageRows()` / `readUsagePage()`、`computeCallCost()`、`normalizeUsage()`） |

本域没有包注册 Cordis 服务：它是按名导入的工作区模块（`@lucky/usage/store.js`、`/read.js`、`/cost.js`、`/normalize.js`）。

-----

<a id="related-documentation"></a>
## 相关文档

- [Usage 包参考](usage/README.md)——schema、写入与读取路径、成本模型的完整说明。
- [`api/routes/core/usage.ts`](../api/server/src/routes/core/usage.ts)——`/api/v1/usage/*`，本存储之上的缓存线上形状。
- [`dsh/core/loop.ts`](../dsh/core/src/loop.ts)——写入该行的 firehose tap。
- [`providers/`](../providers/README.md)——`computeCallCost` 计价所依据的合并模型视图。
- [`events/`](../util/events/src/index.ts)——行确实写入时派发的 `usage:recorded` 事件。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本域只放一个包，是因为 schema、查询与成本模型描述的是同一组四个桶的表格；把成本从存储里拆出去，两半都只能靠猜总数。唯一悬而未决的是 `normalizeUsage`——今天没有调用方：dsh 路径写的是 dsh 自己的用量形状，翻译发生在 tap 处。

</details>
