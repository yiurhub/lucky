---
description: "控制台的权限规则页：dsh 审批预设，以及跨策略层的允许/询问/拒绝权限规则增删。"
kind: "package-reference"
---

# @lucky/ui-settings-permissions

[English](README.md) | 中文

## 概述

权限规则页管理哪些工具调用可以不经询问直接执行。顶部的预设控件选择 dsh 审批预设（沙箱 × 审批），并同步别处（例如 dsh 输入框里的 `/permissions` 命令）做出的变更。下方规则按允许、询问、拒绝分组，显示匹配模式、所在策略层与删除操作，并提供筛选与刷新。行内表单按工具模式、判定与目标层添加规则；拒绝在所有层中全局优先。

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

本包声明 `lucky.client.windows = ["console"]`，并向 `ctx.pages` 注册 `permissions` 页面（图标 `nav-permissions`，order 120）；页面标题为“权限规则”。

- **审批预设**：下拉通过 dsh 客户端的展示函数与中英文字典渲染 dsh 公布的预设表；当前生效的自定义组合只读显示；选择预设调用 `setPermissionMode`；面板在 `permission.mode-changed` 事件时重新读取模式；危险全访问预设显示跳过审批徽标。
- **规则列表**：按允许、询问、拒绝分组；每行显示 `toolName[:ruleContent]`、策略层徽标与删除按钮；筛选匹配判定与标签；刷新重新读取列表；加载骨架按面板高度成形；加载失败或无规则时分别显示错误态或空状态。
- **添加规则**：输入接受 `bash`（整工具）、`bash:git diff`（命令前缀）或 `write:/tmp/*`（路径前缀）；两个下拉选择判定（允许、询问、拒绝）与目标层（默认工作区，另有会话、项目、用户、策略）；Enter 提交，成功后清空输入并刷新列表。
- 添加、删除与切换预设失败通过 toast 提示；加载失败时以错误态和重试替换列表。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 以懒加载注册页面。`src/permissions-panel.tsx` 通过 API 客户端执行增删改查（`listPermissionRules`、`addPermissionRule`、`deletePermissionRule`、`getPermissionMode`、`setPermissionMode`），按 `policy`、`user`、`project`、`local`、`session` 顺序展平层映射，在第一个冒号处解析规则模式，用 `useDeferredValue` 筛选，按三个分组计算自适应骨架行数，并通过 `connectEvents` 订阅 `permission.mode-changed`。预设标签与字典直接从 `@deepseek-ai/dsh-client-ui-permission-presets` 导入，预设 id 与文案仍由 dsh 拥有。`src/locales.ts` 保存页面文案，`src/permissions-panel.module.css` 提供作用域样式。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md)——控制台页面注册表与页面激活刷新辅助。
- [@lucky/ui-primitives](../ui-primitives/README.zh.md)——`Dropdown`、`TextInput`、`Badge`、`EmptyState`、`Modal` 与图标。
- [@lucky/client-runtime](../runtime/README.zh.md)——本面板使用的权限 RPC 客户端、toast 总线与事件 socket。
- [@lucky/ui-settings-general](../ui-settings-general/README.zh.md)——共用同一设置框架的相邻“通用”页。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染控制台页面，不贡献模型上下文。

#### KV 缓存影响

不贡献模型上下文，因此对 KV 缓存没有影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 规则输入只在第一个冒号处分割（`toolName:ruleContent`），列表行只支持删除而不支持行内编辑；修改规则需要删除后重新添加。
- 在本页之外发生的规则变更（运行时的“不再询问”添加或另一窗口的编辑）只在刷新或重新激活页面后出现；只有预设变更会实时推送。
- 当前生效但不在 dsh 公布表中的预设组合会作为只读条目列出，不能作为切换目标选择。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
