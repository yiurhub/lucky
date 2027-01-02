# 窗口与页面

## Console 页面

注册见 [客户端 Context](/api/client-context#consolepage)。要点：

- `icon` 必须是现有图标名；当前包括 `nav-general`、`nav-personas`、`nav-memory`、`nav-sessions`、`nav-usage`、`nav-tools`、`nav-plugins`、`nav-models`、`nav-tts`、`nav-agents`、`nav-backend`、`nav-about`、`nav-skills`、`nav-mcp`、`nav-gateway`、`nav-permissions`。没有“注册新图标”的 API。
- `placement: 'bottom'` 把页面固定到侧边导航底部（顶部胶囊模式固定在最后）。
- 页面 `render` 在 console 外壳内渲染；不要自己再画标题栏。

### 内置 Console 页面

| 页面 | 标签 | 覆盖内容 |
|---|---|---|
| `general` | 通用 | 会话路由（跟随/绑定当前会话）、会话模型与 effort、默认工作目录、外观与主题、语音输入与 TTS 偏好、桌面更新 |
| `personas` | 角色 | 角色列表与编辑：身份、Live2D 模型绑定、语音、表达/动作、头像 |
| `sessions` | 会话 | 会话列表、新建/切换/删除、绑定、标题与统计 |
| `providers` | 模型 | provider 与模型目录、默认模型、用量脚本 |
| `tts` | 语音 | TTS 引擎/音色、试听、播放参数 |
| `tools` | 工具 | 工具 / 技能 / MCP 的 hub 搜索与安装，共享搜索栏与来源管理 |
| `plugins` | 插件 | lucky-agent 插件的安装、更新、移除 |
| `docs` | 插件开发 | 内置的 VitePress 插件开发文档 |
| `memory` | 记忆 | 知识库、用户档案、会话笔记 |
| `usage` | 用量 | 模型调用用量与成本 |
| `gateway` | 网关 | 消息网关实例、连接状态/日志、会话绑定、审批与 ask 的聊天 relay |
| `permissions` | 权限 | dsh 的 preset 切换 + 允许始终规则（Allow / Ask / Deny，按 session/project/local/user/policy 分层） |
| `backend` | 配置 | 前端 Live2D 设置（结构化、可编辑）与后端 `config.json`（只读结构化）；顶部切换两个来源，不展示原始 JSON |
| `about` | 关于 | 版本与项目链接 |

每个内置页都是一个 `@lucky/ui-settings-*` client 插件包；页面只负责渲染，数据走 `@lucky/client-runtime/apis/*`。

## OS 窗口

清单声明：

```json
"lucky": {
  "windows": [{
    "id": "example",
    "title": "Example",
    "width": 720,
    "height": 520,
    "minWidth": 480,
    "minHeight": 360,
    "alwaysOnTop": false,
    "hideOnClose": true
  }]
}
```

| 字段 | 说明 |
|---|---|
| `id` | 传给窗口 URL 的 `?window=`；也用于 `ctx.windowName` |
| `title` | 系统标题；桌面壳同时以 `?title=` 传给窗口文档，用于共享标题栏文字和 `document.title` |
| `width` / `height` | 初始尺寸 |
| `minWidth` / `minHeight` | 最小尺寸 |
| `alwaysOnTop` | 置顶 |
| `hideOnClose` | 关闭时隐藏、保留 renderer，便于快速重开 |

客户端注册 body：

```ts
ctx.effect(() => ctx.windows.register('example', {
  chrome: 'standard',
  render: query => <ExampleWindow kind={query.get('kind') ?? ''} />,
}))
```

- 桌面 shell 从 `/client-plugins/manifest.json` 取得 `windows` 并创建 OS 窗口；web 模式只渲染文档。
- `chrome: 'standard'` 使用共享标题栏/provider；`none` 只建议内置窗口使用。
- 窗口 body 仍然只能使用固定的 require 表模块。
- 内置窗口的 `lucky.client.shellWindows` 声明 shell 自有窗口：这些文档不加载已安装插件 bundle，由共享 window entry 统一启动。

## 内置 vs 已安装窗口

内置窗口插件在自己的 `apply` 里用 `mountWindow` 自挂载，不再由 `main.tsx` 渲染。已安装插件的窗口仍通过 `ctx.windows.register`，由 `@lucky/ui-window/window-entry.js` 统一兜底渲染。两者对外都表现为 Cordis 插件，但挂载路径不同；写插件时用 `ctx.windows.register` 即可。
