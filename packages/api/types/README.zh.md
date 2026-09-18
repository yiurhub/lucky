---
description: "lucky 后端作答、控制台解析所用的用量线上形态——只声明一次、零依赖，供服务端、桌面主进程、preload 桥与渲染器共享。"
kind: "package-reference"
---

# @lucky/api-types

[English](README.md) | 中文

## 概要

当某个形态要跨越后端用量应答与桌面端读取之间的边界时，使用本包。它持有用量仪表盘所需的聚合、趋势、请求日志与 provider 统计记录，以及设置面板渲染的 provider 配额结果。这里的一切都是类型：本包不产出任何运行时值，也不声明任何依赖，因此导入它在构建期零成本、在打包产物中零增量。它并不是 lucky 其他线上契约的归属地——路由校验的请求体与其路由同在 `@lucky/api-server`，会话与权限形态由拥有它们的包声明。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

按需导入类型，用 type-only 形式：`import type { AggregateBody } from '@lucky/api-types'`。

### 何时选择

当某个值跨越用量 API 边界时使用——后端产出它、桌面主进程搬运它、渲染器渲染它。不要因为两个文件共用就把形态搬到这里：本包是用量契约，既不涉及用量路由也不涉及用量面板的类型，应归到拥有该数据的包中。

### api-types 提供什么

- **聚合体。** `AggregateBody`（`available`、`days`、区间起止日期、一个 `all: Block`，以及按会话的 `Block[]`）与 `Block`（每日桶、星期／小时热力图、各项总量与总花费）。
- **趋势序列。** `TrendPoint`——图表所需的某一天的输入、输出、缓存读、缓存写与花费。
- **请求日志。** `RequestLogRow`（一次调用：请求 id、provider、model、token 各桶、花费、延迟、状态、时间戳、数据来源）与包裹它的分页信封 `RequestLogsBody`。
- **明细行。** `Bucket`（聚合中的某一天，含缓存命中率）、按模型与按 provider 表格用的 `ModelStatRow` 与 `ProviderStatRow`。
- **provider 配额。** `UsageResult` 与 `UsageData`——脚本路径与原生路径作答同一形态，设置面板因此只解析一种东西。

### 可观察的成功与失败

没有可观察项：本包只有类型。形态不符会表现为导入错误形态的那棵树里的编译错误，这正是要点——一份声明无法与它所描述的应答发生漂移。

## 理解实现

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计理念

一事一文件、一个 barrel、零运行时。`index.ts` 只再导出 `usage.ts`；新契约新增一个文件与一行导出，使每个形态的影响面在 diff 中可见。字段级 JSDoc 只留给含义不在名字里的那些（`dataSource`、`available`、缓存命中率），因为复述字段名的注释只会在不犯错的前提下逐年变质。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | barrel：再导出用量形态 |
| [`src/usage.ts`](src/usage.ts) | 全部用量类型：`Block`、`Bucket`、`TrendPoint`、`RequestLogRow`、`RequestLogsBody`、`AggregateBody`、`ModelStatRow`、`ProviderStatRow`、`UsageResult`、`UsageData` |
| [`src/croner.d.ts`](src/croner.d.ts) | 从已移除的 cron 引擎带过来的 `croner` 环境声明；如今仓库中没有任何模块导入 `croner` |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [api/ 域 README](../README.md)——该家族，以及这些形态所描述的服务。
- [@lucky/api-server](../server/README.md)——以这些形态作答的用量路由。
- [`packages/usage`](../../usage/usage/src/store.ts)——聚合所依据的存储。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词接口。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **只有类型，且只覆盖用量**——本包无法承载运行时辅助函数，而非用量形态的契约应归到别处。
- **用量路由另行声明了自己的副本**——`@lucky/api-server/routes/core/usage.ts` 为它所构建的应答导出了同名接口（`Block`、`Bucket`、`TrendPoint` 等）；两者结构兼容，但不是同一份声明。
- **croner 声明是死重量**——没有任何东西导入 `croner`；一旦应用 manifest 去掉该依赖，这份环境声明即可删除。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

唯一值得守住的决定是保持本包零依赖：需要运行时值（默认值、解析器）的形态，正是它应归属于产出它的包、而非此处的信号。待定问题：用量路由是否应改为导入这些类型而不是自行声明——这是机械改动，但会触及该文件里的每个处理器。

</details>
