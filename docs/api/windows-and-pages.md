# 窗口与页面

## Console 页面

注册见 [客户端 Context](/api/client-context#consolepage)。要点：

- `icon` 必须是现有图标名；当前包括 `nav-general`、`nav-personas`、`nav-memory`、`nav-sessions`、`nav-usage`、`nav-tools`、`nav-plugins`、`nav-models`、`nav-tts`、`nav-agents`、`nav-backend`、`nav-about`、`nav-skills`、`nav-mcp`、`nav-gateway`、`nav-permissions`。没有“注册新图标”的 API。
- `placement: 'bottom'` 把页面固定到侧边导航底部（顶部胶囊模式固定在最后）。
- 页面 `render` 在 console 外壳内渲染；不要自己再画标题栏。
- 第三方页面 id 请加前缀，避免覆盖内置页；注册表支持 `override` 做显式覆盖。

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
| `title` | 系统标题 |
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

- 桌面 shell 从 `/api/v1/client-plugins` 取得 `windows` 并创建 OS 窗口；web 模式只渲染文档。
- `chrome: 'standard'` 使用共享标题栏/provider；`none` 只建议内置窗口使用。
- 窗口 body 仍然只能使用固定的 require 表模块。

## 内置 vs 已安装窗口

内置窗口插件在自己的 `apply` 里用 `mountWindow` 自挂载，不再由 `main.tsx` 渲染。已安装插件的窗口仍通过 `ctx.windows.register` + `main.tsx` 兜底渲染。两者对外都表现为 Cordis 插件，但挂载路径不同；写插件时用 `ctx.windows.register` 即可。
