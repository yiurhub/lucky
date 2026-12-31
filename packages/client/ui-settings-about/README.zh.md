---
description: "控制台的关于页：客户端版本与运行环境、快捷键参考，以及带确认弹窗的客户端偏好重置。"
kind: "package-reference"
---

# @lucky/ui-settings-about

[English](README.md) | 中文

## 概述

关于页展示窗口所运行的 lucky 桌面客户端版本与平台，以及当前服务地址、会话、角色与角色音色。页面同时列出宠物窗口固定的鼠标与键盘快捷键。危险区域提供“重置所有设置”操作，经确认弹窗后恢复客户端偏好默认值，不影响角色与对话历史。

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

本包声明 `lucky.client.windows = ["console"]`，并向 `ctx.pages` 注册 `about` 页面（图标 `nav-about`，order 130），在 console 窗口的设置导航中显示为“关于”。

- **版本**显示桌面外壳桥接返回的 `lucky-live2d` 版本以及 Electron、Node 与平台字符串，旁边是**平台**行。
- **运行环境**显示配置的服务地址、当前 session、当前 persona 名称（含 id）与其音色。
- **快捷键**是只读参考：双击角色打开或关闭输入框，Esc 关闭窗口或输入，Enter 发送消息，Shift + Enter 换行，右键打开动作面板。
- **危险区域**提供“重置所有设置”：确认弹窗说明只恢复客户端偏好（语音输入、TTS、输入框、窗口行为等）；当前 persona 与对话历史不受影响，完成后以 toast 提示。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`src/client.tsx` 先检查 `ctx.windowName === 'console'`，再以懒加载 `prefetch` 注册页面并渲染 `AboutPanel`。`src/about-panel.tsx` 在桌面外壳桥接存在时于挂载时读取一次 `shell.system.info()`，订阅 UI 与 persona store 提供运行环境行，重置时调用 `@lucky/client-runtime/stores/index.js` 的 `updateSettings(defaultClientSettings())`。样式通过 `@lucky/ui-settings/scoped.js` 的 `makeScoped` 作用于 `src/about-panel.module.css`；`src/locales.ts` 保存双语文案。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md)——本页注册进入的控制台页面注册表。
- [@lucky/ui-primitives](../ui-primitives/README.zh.md)——本页使用的 `DataRow`、`Button`、`Modal`、`Skeleton` 与 `Icon` 组件。
- [@lucky/client-runtime](../runtime/README.zh.md)——store、外壳桥接、i18n 与设置写入。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染控制台页面，不贡献模型上下文。

#### KV 缓存影响

不贡献模型上下文，因此对 KV 缓存没有影响。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- 版本与平台行读取桌面外壳桥接；在普通浏览器标签页中这两行会停留在加载骨架，不显示版本信息。
- 重置只恢复客户端偏好，不涉及 persona 绑定、模型选择、网关配置与后端 `config.json`。
- 快捷键列表只是参考文案；唯一可改的语音输入热键在“通用”页重新录制。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
