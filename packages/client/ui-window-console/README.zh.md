---
description: "设置控制台窗口插件：共享设置侧边栏、页面宿主与打开设置窗口的托盘行。"
kind: "package-reference"
---

# @lucky/ui-window-console

[English](README.md) | 中文

## 概述

控制台是 Lucky 的设置窗口：带有角色头像胶囊、页面列表与折叠轨道的侧边栏（或紧凑的顶部胶囊）、延迟加载设置页面的宿主、连接状态指示器和 toast 栈。它打开后立即显示首页，保持已访问页面挂载，并在某个页面失败时显示该页面自己的重试卡片。在托盘菜单中，它贡献打开此窗口的“控制台”行。

<a id="use-this-package"></a>
## 使用本包

`package.json` 声明 `lucky.client` 的 `windows: ["console", "tray"]` 并导出 `./client`。在托盘文档（`ctx.windowName === 'tray'`）中，插件以 `windows` 分组、顺序 20 注册 `core:console`，使用控制台图标与本地化标签，其动作通过 `openShellWindow('console')` 打开控制台窗口。在 `console` 文档中，插件懒加载 `Settings` 与共享控制台样式，并通过 `mountWindow(render, true)` 挂载，从而把窗口体包进标准窗口框架（标题栏与窗口级 providers）；内层 `WindowShell` 关闭自身的标题栏。

导航来自 `@lucky/client-runtime/plugins/host.js` 中的 `pages` 注册表。首页排在最前；`placement: 'bottom'` 的页面在侧边栏布局中位于插件页脚，在顶部布局中位于胶囊末尾的分隔线之后；当前选中的页面若其插件被注销，会回退到首页。外观设置决定使用 `side` 还是 `top` 布局以及侧边栏是否折叠；在折叠轨道中右键点击头像会显示展开控件。悬停页面会预取该页面分块，挂载时预取首页分块，并在浏览器空闲时预热共享面板依赖分块。

头像胶囊显示当前角色的头像或首字母、`HeartbeatDot` 存活指示器、角色名和当前跟随的会话 id。仅当角色已加载、会话处于活跃状态且 `hasModel` 明确为 `false`——即角色绑定的 `live2d_model` 与按 id 匹配的模型都未安装——时，名字旁才会出现 `!` 警告；加载进行中不会显示。连接胶囊按 dsh 的 `ConnectionIndicator` 时序跟随健康探针：重连状态至少保留 800 ms，恢复状态确认两秒；点击重连会重新加载窗口。来自 `ui:toast` 总线的通知通过 body 级 portal 渲染，因此叠在对话框之上。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部 —— 点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中说明；本节解释其实现方式。

### 设计理念

窗口是设置页面注册表之上的宿主，本身不是某个页面。`Settings` 读取 `@lucky/ui-settings/panels.js` 的 `useRegistry(pages)`，跟踪当前选中页面，并把每个已访问页面渲染在自己的 `Suspense` 边界与页面级 `PanelBoundary` 错误边界内。已访问面板保持挂载，非活动面板以 `display: none` 隐藏，因此页面切换时状态与动画得以保留；页面显示 800 ms 后标记 `is-cached`，避免重新显示时重播 CSS 入场动画。抛错的面板显示内联重试卡片，而不会卸载整个窗口。

`useInit()`、`useHealthProbe()` 以及角色、UI 与健康 store 提供数据。由于每个 OS 窗口有独立的进程内 `bus`，窗口订阅 `ui:toast` 并把通知路由到本窗口的 UI store；toast 栈通过 portal 挂到 `document.body`，从而绘制在 body 级模态遮罩之上。`useAppearance` 持有导航模式与折叠状态。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | client 插件入口：托盘文档中的托盘行、控制台文档中的窗口挂载 |
| [`src/console.tsx`](src/console.tsx) | `Settings`：导航布局、头像胶囊、连接胶囊、页面宿主与 toast |
| [`src/locales.ts`](src/locales.ts) | `console` 命名空间的中英文消息 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [ui-window 包](../ui-window/README.zh.md) —— `mountWindow`、标准窗口框架与控制台样式表。
- [ui-settings 包](../ui-settings/README.zh.md) —— 控制台承载的页面注册表、面板渲染与外观状态。
- [ui-primitives 包](../ui-primitives/README.zh.md) —— 框架组合的图标、空状态与加载指示器。
- [runtime 包](../runtime/README.zh.md) —— 控制台读取的 store、插件注册表、健康探针与 i18n。
- [ui-window-tray 包](../ui-window-tray/README.zh.md) —— 承载“控制台”行的托盘窗口。

-----

<a id="model-experience"></a>
## 模型体验

无，本包只渲染窗口，不贡献模型上下文。

#### KV Cache 影响

无——设置导航与面板从不改动模型提示词或对话前缀。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了控制台对页面作者与用户的行为。它们是当前包约束，不是待办清单。

- **顶部布局的标签页只有图标**：页面标签只作为提示与无障碍名称提供，顶部胶囊中不显示可见文本。
- **已访问页面保持挂载**：窗口中打开过的每个页面都会保留其状态与资源（隐藏），直到窗口关闭。
- **角色警告是二值的且出现较晚**：只有已加载且活跃的角色将 `hasModel` 解析为 `false` 后才会出现，并且只覆盖当前跟随会话的角色。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>维护者工作上下文 —— 点击展开</summary>

无。

</details>
