---
description: "控制台的模型页：管理 LLM 与 TTS 服务商、模型定义、请求体与用量查询模板，以及全局默认模型。"
kind: "package-reference"
---

# @lucky/ui-settings-providers

[English](README.md) | 中文

## 概述

以按能力分组的卡片管理 agent 与语音引擎使用的服务商。一键选择全局默认对话模型或当前语音引擎，手动或从目录添加服务商，并编辑端点、API Key 与认证字段、模型、费用、推理档位和请求体 JSON 预设。可从端点发现可用模型，用本机 cc-switch 预设填充服务商，并通过同一套模板校验配置单个服务商的用量查询脚本。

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

本页注册为控制台的 `providers` 页面（`order: 80`，图标 `nav-models`），只在控制台窗口挂载。页头有筛选、刷新、「手动添加」与「浏览目录」（覆盖服务商目录来源的共享 hub 搜索，带预览和选用）。每张卡片按能力分组列出该服务商的模型——对话、语音合成、图片、视频、语音与向量嵌入——并用品牌图标下方的控件在分组间切换。对话模型胶囊设置全局默认模型（`provider/modelId`）；TTS 模型胶囊设置当前全局语音引擎。图片、视频、语音与向量嵌入行仅作展示。`source: 'local'` 的卡片点击可编辑、可删除；种子服务商只读并带默认标记。启用了用量脚本的服务商会渲染用量底栏，齿轮按钮打开其用量查询设置。

添加/编辑弹窗通过共享的 `@lucky/util-core/template.js` 引擎校验两个模板编辑器。请求体预设编辑器必须是一个 JSON 对象，每个字符串叶子都按模板检查：`{{text}}`、`{{voice}}`、`{{speed}}`、`{{volume}}`、`{{pitch}}`、`{{model}}` 是占位符，`\{{`、`\}}`、`\\` 转义字面量。用量查询脚本编辑器用 `{{apiKey}}`、`{{baseUrl}}`、`{{accessToken}}`、`{{userId}}` 占位符和同一套转义规则检查脚本。未闭合的占位符和非法名称在编辑时给出带 JSON 字段路径和从 1 开始计数的字符位置的本地化诊断，并在修正前阻止保存。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`providers-panel.tsx` 读取 `providers.listProviders` 与 `tts.engines`；默认模型变更走 `providers.setDefaultProvider`（dsh 的全局默认），语音引擎提升走 `tts.updateEngine` 并带 `setActive: true`，两者都从列表应答刷新。`provider-add-modal.tsx` 用同一张表单处理自定义、目录（`catalogPick`）和编辑三种模式：模型携带按 kind 派生的输入/输出模态、费用、上下文与输出上限、生成 URL、流式方式（`off` / `pcm` / `transcode`，TTS 还带采样率与声道）、按 API 协议校验的推理档位（`reasoningEfforts`）以及 JSON 请求体预设。`discoverProviderModels` 从端点填充候选列表（支持搜索与全选）；`provider-preset-selector.tsx` 列出本机 cc-switch 预设（搜索、原始/名称排序），选中后填满整张表单。`template-support.ts` 把 `inspectPreset` 与 `validateTemplateTree` 包装成带字段数和诊断的 `PresetInspection`，`templateDiagnosticText` / `presetDiagnosticText` 本地化位置；用量脚本弹窗对脚本调用 `validateTemplate`，启用且非法时阻止保存。API 格式、分类与认证字段的选项及标签由服务商来源通过 `providers.providerFormConfig` 提供（`form-config.ts` 中的 `useProviderFormConfig`）；没有来源时回退到存储契约里的 id。API 地址与 API Key 字段带清除按钮，可清除的密码字段会并排显示清除与显隐按钮。模型条用 `ChannelStatusTag` 显示状态，模型类型用 `Badge` 显示。

`usage-query.ts` 是对齐 cc-switch 语义的用量查询数据层：`providerUsageConfig` 返回服务商来源提取的模板、探测表和展示文案；脚本弹窗按已保存值、基于 base URL 的 coding-plan 或 balance 探测、或通用模板来播种脚本；`useProviderUsage` 以后端脚本运行，并发上限为二，瞬时失败保留最后一次成功值十分钟，确定性失败（认证、4xx）则丢弃，并且只有持有默认模型的行按 `autoQueryInterval` 轮询。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 控制台页面注册（`providers`，顺序 80） |
| [`src/providers-panel.tsx`](src/providers-panel.tsx) | 服务商卡片、默认模型与语音引擎选择、目录弹窗 |
| [`src/providers/provider-add-modal.tsx`](src/providers/provider-add-modal.tsx) | 添加/编辑/目录表单、模型发现、预设与推理编辑器 |
| [`src/providers/provider-preset-selector.tsx`](src/providers/provider-preset-selector.tsx) | cc-switch 预设网格（搜索与排序） |
| [`src/providers/form-config.ts`](src/providers/form-config.ts) | 表单词汇查询钩子（`providerFormConfig`：协议格式、分类、认证字段） |
| [`src/providers/template-support.ts`](src/providers/template-support.ts) | 预设 JSON/模板检查与本地化诊断 |
| [`src/providers/usage-query.ts`](src/providers/usage-query.ts) | 用量配置缓存、脚本播种、最后成功值策略、受限并发 |
| [`src/providers/usage-script-modal.tsx`](src/providers/usage-script-modal.tsx) | 单个服务商的用量查询编辑与模板校验 |
| [`src/providers/usage-footer.tsx`](src/providers/usage-footer.tsx) | 渲染在服务商卡片上的用量读数 |
| [`src/providers/locales.ts`](src/providers/locales.ts) | `providers` 命名空间文案（中/英） |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md) —— 本页挂载所用的控制台页面注册表。
- [@lucky/providers](../../providers/providers/README.zh.md) —— 后端的服务商预设、目录与用量提取。
- [@lucky/settings](../../settings/settings/README.zh.md) —— 配置 schema 与热重载设置存储。
- [@lucky/util-core](../../util/core/README.zh.md) —— 编辑器背后的共享 `{{name}}` 模板引擎。
- [@lucky/ui-settings-tools](../ui-settings-tools/README.zh.md) —— 目录所用的共享 hub 搜索与来源管理。

-----

<a id="model-experience"></a>
## 模型体验

直接影响：服务商条目、模型定义、全局默认模型、请求体模板与推理档位决定由哪个模型回答回合以及请求如何组装；TTS 模型决定角色可用的语音引擎。

#### KV Cache 影响

修改默认模型或模型的请求体模板会改变请求路由或载荷，因此只有模型与其请求形状不变时提示词前缀才能复用。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 种子服务商（`source: 'default'`）只读：卡片不可编辑或移除，只有本地服务商可以编辑或删除。
- 只有对话模型行可选为全局默认模型，只有 TTS 行可选为当前语音引擎；图片、视频、语音与向量嵌入行仅作展示。
- 服务商预设、添加表单词汇与用量查询配置来自本机安装的 cc-switch；未安装时预设选择器显示自定义回退，表单回退到存储契约里的 id，用量弹窗提示缺少配置。
- 模板校验只诊断占位符语法，不校验占位符名称对目标模板类型是否有意义。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
