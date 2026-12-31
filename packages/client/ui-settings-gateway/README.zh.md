---
description: "控制台的网关页：展示网关插件的多平台消息服务状态、流量统计、实例配置与内存日志。"
kind: "package-reference"
---

# @lucky/ui-settings-gateway

[English](README.md) | 中文

## 概述

网关页可视化并管理多平台消息网关插件。概览展示网关服务是否运行、自本次启动累计的入站/出站/失败计数、按实例的流量图以及实例连接列表。“实例配置”标签编辑整份网关配置文档——平台实例、凭据、会话绑定、允许列表、回复与语音行为——并在保存时重连。“运行日志”标签展示插件内存环中的近期网关活动。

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

本包声明 `lucky.client.windows = ["console"]`，并向 `ctx.pages` 注册 `gateway` 页面（图标 `nav-gateway`，order 100）。

- **概览**：英雄区状态（运行中或未就绪，并说明日志与统计位于内存、重启清零）、入站、出站、失败、已连接四个计数、实例消息量图（echarts 按实例分组柱状图，仅在有流量时渲染）以及实例连接卡片（列出各实例的平台标记、id、平台名称与错误文本）。
- **实例配置**：左侧列表添加或选择实例；只提供随附适配器的平台（Telegram、Discord、飞书、企业微信、钉钉、微信、QQ 机器人、Webhook）。每个实例编辑器包含 ID、启用开关、平台字段、密钥槽（引用由实例 ID 派生，密钥值写入 dsh 凭据存储）、会话绑定、允许列表、回复范围、主频道、输入中指示器、语音回复、语音转写与转写回显、重启通知、审批超时，以及单实例的“重连”“重置会话”“移除”。全局会话重置计划支持不重置、每日定时、空闲超时或两者组合，并带时刻/分钟阈值与重置后通知开关。“保存并重连”通过一次调用持久化整份文档，若服务端副本在加载后被改动则拒绝保存。
- **运行日志**：最新在前的插件内存环（最近 200 条），显示级别色调、时间、平台标记、scope 与正文。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 以懒加载注册页面。`src/gateway-panel.tsx` 负责概览与标签区块：react-query 读取（`gatewayStatus`、`gatewayConfig`、`gatewayLogs`、`listSessions`）在 `gateway.changed`、`session.added`、`session.removed` 时失效重读；`editableConfigValue` 去除服务端拥有的字段用于脏检查与冲突比较；`carryServerBindings` 在保存时保留服务端写入的会话、主频道与凭据引用。`src/gateway/platform-form.tsx` 承载实例增删改与按平台的 `PLATFORM_SPECS` 字段/能力表；`src/gateway/platform.ts` 与 `src/gateway/platform-mark.tsx` 提供名称与品牌标记；`src/gateway/defaults.ts` 镜像插件的草稿默认值与凭据引用语法；`src/gateway/metrics-chart.tsx` 用 `--lucky-*` token 渲染 echarts 图表；`src/gateway/logs.tsx` 渲染日志环；`src/locales.ts` 保存双语文案。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md)——控制台页面注册表与页面激活刷新辅助。
- [@lucky/ui-primitives](../ui-primitives/README.zh.md)——`Tabs`、`Dropdown`、`Toggle`、`TextInput`、`Modal` 与 `EmptyState`。
- [@lucky/client-runtime](../runtime/README.zh.md)——网关与会话 API 客户端、事件 socket 与 toast 总线。
- [@lucky/ui-settings-sessions](../ui-settings-sessions/README.zh.md)——实例会话选择器读取的会话列表。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染控制台页面，不贡献模型上下文。

#### KV 缓存影响

不贡献模型上下文，因此对 KV 缓存没有影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 日志与统计是本次启动的内存态：重启后端即清零，dsh 宿主启动期间服务显示为未就绪（503）而非错误页。
- 平台选择器只提供网关插件随附的适配器；运行时注册的适配器无法在本页添加为新实例。
- 保存会替换整份网关文档，并在其他窗口改动了服务端副本时拒绝；未保存的编辑只存在于页面草稿中。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
