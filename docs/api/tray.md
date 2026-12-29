# 托盘菜单

桌面托盘右键弹出一个由窗口文档 `tray.html` 渲染的自定义菜单（随主题、可带图标与二级菜单），不再使用原生菜单。菜单行有两个来源：

- **窗口插件（client 插件）**：在 `tray` 文档里通过 `ctx.trayItems` 注册行（二级面板是插件渲染的组件），内置的 `显示宠物`、`控制台`、`智能体`、`退出` 就是 `@lucky/ui-window-pet` / `@lucky/ui-window-console` / `@lucky/ui-window-agents` 各自注册的。
- **宿主插件（host 插件）**：通过 `ctx.lucky.tray.register` 注册，桌面每次打开时经 `tray.menu` RPC 拉取，点击经 `tray.click` 回到插件。

## 窗口插件注册（client）

在插件清单的 `lucky.client.windows` 里声明 `"tray"`，并在 `apply(ctx)` 里判断 `ctx.windowName === 'tray'`：

```ts
const MyIcon = ({ size }: { size?: number }) => <Icon name="sparkles" size={size} />

ctx.effect(() => ctx.trayItems.register('my-plugin:open', {
  label: '打开示例',
  icon: MyIcon,              // 图标组件（或任意 React 节点，如 <Icon name="sparkles" />）
  group: 'windows',          // 同组排在一起，组间自动分隔
  order: 60,
  visible: context => !context.petVisible,
  run: () => { /* ... */ },
}))
```

`TrayItem`：

| 字段 | 说明 |
|---|---|
| `label` | 文字，或 `(context) => string` |
| `icon` | 图标组件（`ComponentType<{ size?: number }>`）或任意 `ReactNode` 元素；由菜单渲染 |
| `group` | 分组名；默认 `plugins`；组按组内最小 `order` 排序 |
| `order` | 组内排序，默认 100；内置窗口项 10/20/30，退出 1000 |
| `type` | `normal` / `checkbox` / `separator` |
| `checked` / `enabled` | 布尔值或 `(context) => boolean` |
| `visible` | `(context) => boolean`；返回 false 时不渲染 |
| `danger` | 危险项配色（错误色） |
| `panel` | 二级面板**组件** `ComponentType<TrayPanelProps>`；悬停/点击该行时渲染在一级菜单左侧，面板与一级菜单等高 |
| `run` | 点击执行，可 async |
| `keepOpen` | 执行后保持菜单打开 |

二级面板是完整的 React 组件（不是配置数组），收到 `{ close, context }`，可以渲染任意 JSX（自己的列表、开关、按钮等）：

```tsx
function MyPanel({ close, context }: TrayPanelProps) {
  return (
    <div className="my-panel">
      <button type="button" onClick={() => { /* ... */ close() }}>执行操作</button>
      <span>{context.petVisible ? '角色显示中' : '角色已隐藏'}</span>
    </div>
  )
}

ctx.effect(() => ctx.trayItems.register('my-plugin:panel', {
  label: '自定义面板',
  icon: MyIcon,
  panel: MyPanel,
  order: 40,
}))
```

`TrayMenuContext`：`{ petVisible: boolean; isVisible(name: string): boolean }`。`petVisible` 为 true 表示 Live2D 窗口正在显示（显示宠物项因此隐藏）；`isVisible('console' | 'agents' | …)` 读取已注册窗口的可见状态。

菜单尺寸由 `ctx.trayMenuConfig.register(id, { width?, scale? })` 控制：不设 `width` 时按内容自适应，设置后一级/二级面板固定宽度；`scale` 缩放字号、行高与内边距（默认 1，范围 0.75–1.75）。样式全部读取 `--lucky-alias-*` token，自动跟随全局亮/暗主题。

## 宿主插件注册（host）

```ts
ctx.effect(() => ctx.lucky.tray.register({
  id: 'my-plugin:hello',
  label: 'Hello',
  order: 50,
  type: 'normal',       // 'normal' | 'separator' | 'checkbox'
  checked: false,
  enabled: true,
  icon: 'sparkles',
  group: 'plugins',
}, async () => {
  // 点击时执行；可 async
}))
```

`TrayMenuItem`：

| 字段 | 说明 |
|---|---|
| `id` | 稳定、带命名空间的 id；点击按它回传 |
| `label` | 菜单文字；separator 可留空 |
| `order` | 越小越靠前；内置项占 0..99 和 1000 |
| `type` | `normal` / `separator` / `checkbox` |
| `checked` | `checkbox` 初始状态；每次打开重新读取 |
| `enabled` | 是否可点 |
| `icon` | 可选图标名（host 行经 RPC 序列化，仅传 `@lucky/ui-primitives` 的图标名） |
| `group` | 分组名；默认 `plugins` |

宿主行经 JSON RPC 序列化，只支持一级菜单；二级面板由窗口插件的 `panel` 组件提供。

## 行为

- 菜单每次右键打开时触发 `tray:open`，窗口插件行实时求值，宿主行请求 `tray.menu` RPC（`POST /api/tray/menu`）；`checked`/`enabled` 不需要推送。
- 点击宿主行调用 `tray.click` RPC（`POST /api/tray/click`，`input: { "id": "..." }`）；由 host 树执行注册的 handler。
- 注册返回 disposer；必须放进 `ctx.effect`，否则插件 reload 后会残留。
- 一级面板与二级面板等高，二级面板从一级面板左侧展开；窗口由桌面 shell 锚定在托盘图标右/下边缘，展开时一级面板位置不动。
- 菜单打开、行入场、二级面板展开、图标/勾选切换都有过渡动效；`prefers-reduced-motion` 下关闭。
- 点击菜单外区域、`Esc` 或执行完动作后菜单关闭；`keepOpen` 动作保持打开。

## 当前限制

- 只支持一级/二级两层。
- 点击失败只写日志；菜单不会显示错误。
- 菜单文字没有 locale 系统，自己输出目标语言。
