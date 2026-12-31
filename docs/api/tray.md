# 托盘菜单

桌面托盘**右键**弹出由窗口文档 `tray.html` 渲染的自定义菜单（随主题、可带图标与二级菜单），不再使用原生菜单；**左键**不打开菜单，而是执行插件注册的托盘点击动作（`ctx.trayClick`，内置由 `@lucky/ui-window-agents` 注册为打开智能体窗口）。壳里不写死任何业务动作。菜单行有两个来源：

- **任意 client 插件**（不要求提供窗口）：tray 文档会加载全部内置 client 插件与已安装插件 bundle，`apply(ctx)` 里可直接调用 `ctx.trayItems` 注册行/二级面板组件（`ctx.windowName === 'tray'` 标识 tray 文档）。内置的 `显示/隐藏角色`、`控制台`、`智能体`、`退出` 由 `@lucky/ui-window-pet` / `@lucky/ui-window-console` / `@lucky/ui-window-agents` 注册；普通功能插件同样可以注册。
- **任意 host 插件**：通过 `ctx.tray.register` 注册（`inject: ['tray']`），桌面每次打开时经 `tray.menu` RPC 拉取，点击经 `tray.click` 回到插件。双面孔插件可在 client 面孔注册组件行/面板，在 host 面孔处理点击。

## client 插件注册（任何插件，不需要是窗口插件）

已安装的 client 插件 bundle 在 tray 文档自动加载；内置 client 插件也全部进入 tray 文档（条目都很轻，面板函数保持懒加载，非 tray 分支直接 return）。在 `apply(ctx)` 里注册即可：

```tsx
// 例如 my-plugin/src/client.tsx —— 没有 OS 窗口也可以注册托盘菜单项
import type { Context } from '@deepseek-ai/cordis'
import '@lucky/client-runtime/plugins/host.js'
import { MenuItem, MenuSeparator } from '@lucky/ui-primitives/menu.js'

function MyIcon({ size }: { size?: number }) {
  return <svg width={size ?? 16} height={size ?? 16} viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /></svg>
}

function MyPanel({ close, context }: TrayPanelProps) {
  return (
    <>
      <MenuItem icon={<MyIcon />} onSelect={() => { /* 执行动作 */ close() }}>面板动作</MenuItem>
      <MenuSeparator />
      <MenuItem disabled onSelect={() => {}}>不可用项</MenuItem>
    </>
  )
}

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.trayItems.register('my-plugin:demo', {
    label: '我的插件',
    icon: MyIcon,
    group: 'plugins',
    order: 50,
    panel: MyPanel,
    run: () => { /* 执行动作 */ },
  }))
}
```

第三方插件 bundle 的冻结 `require` 表里也提供 `@lucky/ui-primitives/menu.js`（即下面的菜单 UI 组件库）。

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

`TrayMenuContext`：`{ petVisible: boolean; isVisible(name: string): boolean }`。`petVisible` 为 true 表示 Live2D 窗口正在显示；内置的 Live2D 行随状态切换为 `隐藏角色` / `显示角色` 并调用 `shell.window.setPetVisible(...)`。`isVisible('console' | 'agents' | …)` 读取已注册窗口的可见状态。

`ctx.trayClick.register(id, { run(context) })` 注册托盘图标左键动作（`context` 同 `TrayMenuContext`）；多个注册按 `order`/注册顺序取第一个执行。内置 `@lucky/ui-window-agents` 注册了点击托盘打开智能体窗口。

菜单尺寸由 `ctx.trayMenuConfig.register(id, { width?, scale? })` 控制：不设 `width` 时按内容自适应，设置后一级/二级面板固定宽度；`scale` 缩放字号、行高与内边距（默认 1，范围 0.75–1.75）。样式全部读取 `--lucky-alias-*` token，自动跟随全局亮/暗主题。

## host 插件注册（任意 host 插件）

```ts
ctx.effect(() => ctx.tray.register({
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

## 菜单 UI 组件库

`@lucky/ui-primitives/menu.js` 是统一菜单 UI 组件库，基于 dsh 的 `Menu` / `MenuSurface` / `MenuItemButton` / `MenuGroup` 原语与 token；面板组件直接用它渲染行，保证与托盘菜单一致的外观、焦点/禁用/危险态与图标：

- **`TrayMenu`** — 系统托盘右键菜单组件（与通用下拉 `Menu` 区分）：独立窗口内的双面板布局、二级面板在左侧且与一级等高、`panel` 为渲染组件、内容自适应/`width`/`scale`、行交互过渡（窗口级弹出/收起动画由桌面壳负责，菜单内容无入场动画）。
- **`MenuPanel` / `MenuItem` / `MenuSeparator`** — 面板卡片、行（图标组件/节点、勾选、`hasSubmenu`/`expanded`、`danger`、`disabled`/`disabledReason`、`shortcut`、`separatorBefore`）与分隔线。
- **`Menu`**（dsh 通用锚定下拉菜单）、`MenuGroup`、`MenuSurface`、`MenuItemButton` 及对应类型。

`TrayMenu` 预览：

```tsx
import { TrayMenu } from '@lucky/ui-primitives/menu.js'

<TrayMenu
  openTick={openTick}
  context={{ petVisible }}
  config={{ width: 240, scale: 1 }}
  onFit={(w, h) => shell?.tray.fit(w, h)}
  onClose={() => shell?.tray.close()}
  sections={[{ id: 'windows', rows: [{ id: 'core:pet', label: petVisible ? '隐藏角色' : '显示角色', icon: PetIcon }] }]}
/>
```

## 行为

- 菜单每次右键打开时触发 `tray:open`，窗口插件行实时求值，宿主行请求 `tray.menu` RPC（`POST /api/tray/menu`）；`checked`/`enabled` 不需要推送。
- 点击宿主行调用 `tray.click` RPC（`POST /api/tray/click`，`input: { "id": "..." }`）；由 host 树执行注册的 handler。
- 注册返回 disposer；必须放进 `ctx.effect`，否则插件 reload 后会残留。
- 一级面板与二级面板等高，二级面板从一级面板左侧展开；窗口由桌面 shell 锚定在托盘图标右/下边缘，展开时一级面板位置不动。
- 弹窗由桌面壳做窗口级动效：整体上滑 + 淡入显示，整体下滑 + 淡出收起；菜单内容本身不做入场动画，窗口出现即完整显示。
- 点击菜单外区域、`Esc` 或执行完动作后菜单关闭；`keepOpen` 动作保持打开。
- 托盘“隐藏角色/显示角色”的选择写入桌面设置（`~/.lucky/live2d-config.json` 的 `petHidden`），下次启动保持隐藏或显示该窗口。
- Windows 上隐藏时不调用 `hide()`，而是把保持显示的透明窗口停到屏幕外（`-32000, -32000`），显示时用 `setBounds` 移回原位，避免透明窗口每次 hidden→shown 重放系统自带的显示过渡动画。停靠期间桌面壳经 `pet:visibility` 通知渲染层暂停 Live2D ticker、空闲动作与锚点轮询（停靠窗口不会触发 Chromium 后台节流），显示时恢复；停靠态空闲时无渲染帧。

## 当前限制

- 只支持一级/二级两层。
- 点击失败只写日志；菜单不会显示错误。
- 菜单文字没有 locale 系统，自己输出目标语言。
