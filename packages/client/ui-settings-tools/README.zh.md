---
description: "控制台的工具页：技能、MCP 服务与工具目录——hub 搜索与安装、技能更新检查、MCP 授权与手动 manifest，以及按工具开关。"
kind: "package-reference"
---

# @lucky/ui-settings-tools

[English](README.md) | 中文

## 概述

在技能、MCP 与工具三个标签页中管理 agent 可调用的内容，三个标签共用一个覆盖安装来源的 hub 搜索。可启用、停用、查看、卸载和更新已安装技能，单个更新与全部更新由上游检查驱动。从官方 MCP Registry 或内置精选安装 MCP 服务，手动新增或修订 manifest，启停、删除并完成 OAuth 授权。工具标签页按来源分组列出所有已注册工具，并允许开关带注册桥接的工具。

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

本页注册为控制台的 `tools` 页面（`order: 60`，图标 `nav-tools`），只在控制台窗口挂载。默认显示技能标签；访问过的标签保持挂载，订阅不丢失。各标签的搜索栏共用同一套 hub 行为：少于两个字符的查询会等待，输入有防抖，齿轮打开按类型的来源管理（内置与自定义安装来源、插件注册的适配器、Base URL 校验；自定义来源可就地编辑显示名、Base URL 与适配器，ID 创建后固定），命中项打开安装前完整预览并带有安装或更新操作。含 `/` 的技能查询（如 `owner/repo/skill`）按 Enter 可直接安装。

已安装技能在加载、刷新与激活时检查上游更新，前提是能推导出上游 ID——包括从 hub 安装的技能、默认预装技能，以及 `owner/repo` 来源可推导上游的旧 sidecar。可用更新会显示为分区头中的数量、每张卡片上的纯图标更新按钮、预览底栏与 hub 命中项，并在存在更新时显示全部更新控件。刷新会强制重新检查；不使用轮询。点击已安装技能切换启用状态，右键打开详情弹窗（`SKILL.md`、来源、安装时间、路径、frontmatter）。由已安装插件注册的 MCP 服务是只读行；已配置的服务可以启停、编辑、删除、刷新或走 OAuth 授权流程，添加弹窗校验名称、URL、请求头、命令与环境变量。工具标签页把行分组为内置、技能、LIVE2D、agent 原生（只读）与 MCP（只读，随 server 管理），并在后端报告可开关时切换工具。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`tools-panel.tsx` 持有标签条，并把每个访问过的标签放在 `PanelActivationProvider` 中保持挂载，隐藏标签保留行与事件订阅，并在激活时通过 `useRefreshOnActivate` 刷新。`tools/hub-search.tsx` 是共享搜索面（`kind: 'skill' | 'mcp' | 'provider'`，其中 provider 模式被 `@lucky/ui-settings-providers` 复用），带 300 ms 防抖、按 epoch 丢弃过期应答、服务商目录分页每页 60 条、每次 16 条的渐进显示、来源标签、`SourcesModal` 与安装前 `PreviewModal`；它还会对匹配的已安装命中运行 `checkSkillUpdates`，使 hub 卡片能显示更新。`skills-tab.tsx` 根据 `checkSkillUpdates` 计算可用更新（刷新时强制），乐观切换启用状态并由 `skill.enabled-changed` 校正，同时渲染详情弹窗；MCP 行由 `mcp.status-changed` 与 `mcp.enabled-changed` 打补丁，OAuth 等待由引擎报告的 `needsAuth` 与 `authPhase` 变化结束。`tools-tab.tsx` 同步 `tool.enabled-changed`，`mcp-tab.tsx` 驱动新增/修订/查看弹窗状态与逐行锁。文案在 `tools/locales.ts`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 控制台页面注册（`tools`，顺序 60） |
| [`src/tools-panel.tsx`](src/tools-panel.tsx) | 标签条与保活标签面板 |
| [`src/tools/hub-search.tsx`](src/tools/hub-search.tsx) | 共享 hub 搜索、直接安装、预览接线、更新检查 |
| [`src/tools/skills-tab.tsx`](src/tools/skills-tab.tsx) | 已安装技能、更新检查、切换、详情弹窗 |
| [`src/tools/mcp-tab.tsx`](src/tools/mcp-tab.tsx) | MCP 服务行、OAuth 等待状态、新增/修订/查看 |
| [`src/tools/tools-tab.tsx`](src/tools/tools-tab.tsx) | 按来源分组的工具目录，显示每个工具的启用状态与开关 |
| [`src/tools/sources-modal.tsx`](src/tools/sources-modal.tsx) | 按类型的安装来源管理：启停内置与自定义来源，左键点击自定义来源编辑、右键切换删除按钮；无底部按钮区，每项改动即时保存 |
| [`src/tools/hub-preview.tsx`](src/tools/hub-preview.tsx) | 安装前完整预览弹窗 |
| [`src/tools/mcp-add.tsx`](src/tools/mcp-add.tsx) | MCP manifest 表单与遥测面板 |
| [`src/tools/skill-detail-modal.tsx`](src/tools/skill-detail-modal.tsx) | `SKILL.md` 详情查看器 |
| [`src/tools/locales.ts`](src/tools/locales.ts) | `tools` 命名空间文案（中/英） |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md) —— 本页挂载所用的控制台页面注册表。
- [@lucky/skill](../../skill/skill/README.zh.md) —— 技能 hub/store 层与默认技能播种。
- [@lucky/mcp](../../mcp/mcp/README.zh.md) —— MCP 接缝的控制台侧。
- [@lucky/tools](../../core/tools/README.zh.md) —— 工具契约与元数据侧表。
- [@lucky/ui-settings-providers](../ui-settings-providers/README.zh.md) —— 复用本包的 hub 搜索来浏览服务商目录。

-----

<a id="model-experience"></a>
## 模型体验

直接影响：这里的工具注册表行就是回合绑定的目录，停用工具会移除其 schema，安装并启用的技能进入技能目录，启用的 MCP 服务会注册 `mcp__<server>__<tool>` 工具。

#### KV Cache 影响

切换工具、启用或停用技能、或改变 MCP 服务的工具，都会改变请求中的 schema 与技能目录部分，因此从第一个变化的工具或目录条目起前缀缓存失效。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 由已安装插件注册的 MCP 服务在本页只读：启停与删除入口隐藏，配置归所属插件管理。
- agent 原生工具是只读行；只有带注册桥接的工具才报告为可开关并在此切换。
- 技能更新检查需要可推导的上游 ID；没有上游的手写技能不会被检查，也不显示更新按钮。
- Hub 搜索至少需要两个字符；通过 `owner/repo/skill` 直接安装技能要求查询中包含斜杠。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
