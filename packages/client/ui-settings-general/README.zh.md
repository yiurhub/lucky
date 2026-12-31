---
description: "控制台的通用首页：会话路由与推理力度、工作目录、外观、语言、更新、系统提示词、聊天输入与语音输入。"
kind: "package-reference"
---

# @lucky/ui-settings-general

[English](README.md) | 中文

## 概述

通用页是控制台的首页设置。页面顶部是人物卡英雄区，显示当前 persona、会话与后端地址，随后是日常偏好分组：绑定的会话及其推理力度、默认工作目录、导航布局、外观、界面语言、桌面更新、远程服务地址、用户级系统提示词、聊天输入闲置超时与语音输入。大多数行即时保存；系统提示词打开一个 markdown 编辑器弹窗，桌面更新只在有可用更新时出现。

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

本包声明 `lucky.client.windows = ["console"]`，并向 `ctx.pages` 注册 `general` 页面（图标 `nav-general`，order 10）；它是控制台的首页（`HOME_PAGE = 'general'`）。

- **英雄区卡片**：persona 头像或首字母、名称、角色描述、最多三个特质 chip、角色缺少 Live2D 模型时的警告徽标、会话与角色数量，以及后端地址胶囊。
- **会话与思考**：会话下拉列出后端会话并通过 `bindSession` 绑定跟随的会话；推理等级滑块只在 dsh 的会话记录提供按模型推理元数据时出现，并为绑定会话写入 `setSessionEffort`。
- **工作目录**：agent 工作区下拉（`getCwdConfig` / `setDefaultCwd`）；留空使用后端进程目录，后端只接受已存在的目录。它在创建宠物聊天或网关对话时生效。
- **导航布局**：顶部胶囊或侧边栏，即时生效。**外观**：亮色、暗色或跟随系统，与所有窗口和 agents 视图共用。**语言**：界面语言切换立即作用于所有窗口。
- **服务地址**：远程地址字段只保存 `http://` 或 `https://` 开头的值；保存后桌面重启并从该地址加载，远程 lucky 地址需粘贴完整地址（含 `?token=`）。
- **系统提示词**：打开弹窗 markdown 编辑器，编辑当前 agent 的用户级指令文件；文本原样注入，人物卡与表情/情绪标签由 persona 插件单独追加。
- **聊天输入**：闲置超时（秒，最小 1）；气泡出现不会关闭输入框，收起时保留草稿。
- **语音输入**：启用开关、识别后自动发送开关、热键录制（聚焦按钮后按任意组合键；Esc 取消，Tab 离开），以及桌面外壳下的离线模型列表，支持下载、暂停、继续、取消、删除、设为默认并显示进度。
- **桌面更新**（仅桌面外壳）：有新版本时渲染卡片，提供 nightly/stable 渠道以及检查、下载和安装重启操作。每个版本同时携带匹配的 agent 包（当前 dsh），一次更新覆盖两者。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 带着 `navigateTo` 注册页面。`src/general-panel.tsx` 负责状态与数据流：`useStores` 提供 UI 设置与 persona，`listSessions` / `getActiveSessionId` / `getSession` 提供会话与按模型推理元数据，`getCwdConfig` / `setDefaultCwd` 管理工作目录，`getLive2dPrompt` / `setLive2dPrompt` 读写系统提示词，`updateSettings` 写入偏好补丁，`connectEvents` 订阅（`sessionFilter: false`）在会话、配置、网关与运行时事件时刷新。`src/general/overview.tsx` 是英雄区，`src/general/layout.tsx` 是 `GroupCard` / `GroupRow` 原子组件，`src/general/effort-ultracode.tsx` 是带 canvas 像素场的推理等级滑块，`src/general/update-card.tsx` 是桌面更新卡片，`src/general/voice-model-row.tsx` 是离线语音模型列表，`src/general/locales.ts` 与 `src/general/update-card-locales.ts` 保存双语文案。主题来自 `@lucky/ui-theme`，导航布局来自 `@lucky/ui-settings/appearance.js`，语言来自 `@lucky/client-runtime/i18n.js`。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md)——控制台页面注册表与外观/导航 hook。
- [@lucky/ui-theme](../ui-theme/README.zh.md)——外观方块驱动的亮色/暗色/跟随系统主题运行时。
- [@lucky/ui-primitives](../ui-primitives/README.zh.md)——`Dropdown`、`Toggle`、`TextInput`、`CodeEditor`、`Skeleton` 与图标。
- [@lucky/client-runtime](../runtime/README.zh.md)——store、会话与配置 API 客户端、i18n 与外壳桥接。
- [@lucky/ui-settings-personas](../ui-settings-personas/README.zh.md)——英雄区展示并按会话绑定的角色卡。

-----

<a id="model-experience"></a>
## 模型体验

本包本身不贡献提示词段，但呈现并编辑会影响模型的状态：绑定会话及其推理力度（来自 dsh 按模型的推理元数据），以及当前 agent 的用户级系统提示词——agent 集成会把它注入每个会话。角色的表情清单与情绪标签由 persona 插件追加，而非本页。

#### KV 缓存影响

编辑系统提示词或推理力度会改变下一次请求的提示词或模型参数，并可能从改动处起使缓存复用失效；主题、语言、导航、聊天输入、语音与更新设置不影响模型上下文。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 语音输入热键录制与离线模型管理仅在桌面外壳下渲染；浏览器标签页中没有该列表。
- 当绑定会话没有按模型推理元数据（或没有活动会话）时不显示推理等级滑块；agent 宿主未就绪时工作目录下拉没有可选项。
- 远程服务地址字段只保存以 `http://` 或 `https://` 开头的值，且生效需要重启桌面客户端。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
