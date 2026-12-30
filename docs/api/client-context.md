# 客户端 Context

客户端插件 `apply(ctx)` 拿到的是每个窗口独立的 Cordis Context。内置插件和安装 bundle 共用同一套注册表。

## 服务

```ts
interface Context {
  pages: ExtensionRegistry<ConsolePage>
  windows: ExtensionRegistry<PluginWindow>
  petSurfaces: ExtensionRegistry<PetSurface>
  petActions: ExtensionRegistry<PetAction>
  petTools: ExtensionRegistry<PetTool>
  trayItems: ExtensionRegistry<TrayItem>
  trayMenuConfig: ExtensionRegistry<TrayMenuConfig>
  trayClick: ExtensionRegistry<TrayClickAction>
  slots: ExtensionRegistry<SlotContribution>
  windowName: string
  theme: ThemeService // 由 @lucky/ui-theme 提供
  effect(fn: () => void | (() => void)): void
  plugin(plugin: object): Promise<Fiber>
}
```

`ctx.windowName`：宠物窗口是空字符串 `''`；console 是 `console`；其他窗口是 URL 的 `?window=` 值。

## ExtensionRegistry

```ts
register(id: string, value: T, options?: { order?: number; priority?: number }): () => void
override(id: string, value: T, options?): () => void
get(id: string): T | undefined
entries(): ReadonlyArray<RegisteredEntry<T>>
subscribe(fn: () => void): () => void
```

- 同一 id 可以注册多次；`priority` 低的覆盖高的，同优先级后注册者胜。
- `order` 决定列表顺序（再按注册顺序）。
- 返回 disposer；放进 `ctx.effect`。

React hook：`useRegistry(registry)`（从 `@lucky/client-runtime/plugins/registry.js`）返回当前 winners。

## ConsolePage

```ts
interface ConsolePage {
  label: string
  icon: string              // 现有图标名，如 nav-plugins
  placement?: 'bottom'      // 固定在导航底部
  render: () => ReactNode
  prefetch?: () => Promise<unknown>
}
```

注册：

```ts
ctx.effect(() => ctx.pages.register('hello', {
  label: 'Hello',
  icon: 'nav-plugins',
  placement: 'bottom',
  render: () => <Hello />,
  prefetch: () => import('./hello.js'),
}, { order: 90 }))
```

页面只在 `ctx.windowName === 'console'` 时可见；其他窗口注册无效（但不会报错，建议提前 return）。

## PluginWindow

```ts
interface PluginWindow {
  render: (query: URLSearchParams) => ReactNode
  chrome?: 'standard' | 'none'
}
```

- OS 窗口本身由清单 `lucky.windows` 声明，桌面 shell 创建窗口。
- `render` 收到该窗口的 `URLSearchParams`。
- `chrome: 'standard'` 使用共享标题栏/提供商，标题栏显示清单声明的窗口 `title`（桌面壳经文档 URL 的 `?title=` 传入，同时设为 `document.title`）；`none` 由插件自己画整个文档（内置窗口使用）。
- 安装插件建议使用 `standard`。

## PetAction / PetSurface / PetTool

```ts
interface PetActionContext {
  alwaysOnTop: boolean
  personaId: string | null
  personaName: string | null
  ttsEnabled: boolean
}

interface PetAction {
  label: string | ((context: PetActionContext) => string)
  icon: string | ((context: PetActionContext) => string)
  order?: number
  visible?: (context: PetActionContext) => boolean
  active?: (context: PetActionContext) => boolean
  keepOpen?: boolean
  run: (context: PetActionContext) => void | Promise<void>
}

interface PetSurface { slot?: 'root' | 'overlay'; render: () => ReactNode }
interface PetTool { run: (args: Record<string, unknown>) => unknown }
```

- `petSurfaces` 渲染在宠物窗口；`overlay` 在 stage 之上。
- `petActions` 是宠物右键菜单的唯一注册入口；动作面板只读取注册表，不再硬编码任何按钮。内置菜单的每个功能都是独立 Cordis fiber，Live2D 相关功能集中在 `pet-menu:live2d`。内置固定功能与底部 `退出` 常驻主列，条件触发项与第三方注册的新动作收进 `退出` 上方的 `更多` 溢出列（无可见新动作时隐藏）。
- `petTools` 供 `client-tool:<name>` 流事件调用；返回 JSON 可序列化值。

```ts
ctx.effect(() => ctx.petSurfaces.register('my-card', {
  slot: 'root',
  render: () => <MyCard />,
}))
```

只在 `ctx.windowName === ''` 时注册。

## TrayItem / TrayMenuConfig

```ts
interface TrayMenuContext {
  petVisible: boolean
  isVisible: (name: string) => boolean
}

type TrayIcon = ComponentType<{ size?: number }> | ReactNode

interface TrayPanelProps {
  close: () => void
  context: TrayMenuContext
}

interface TrayItem {
  label: string | ((context: TrayMenuContext) => string)
  icon?: TrayIcon
  group?: string
  order?: number
  type?: 'normal' | 'checkbox' | 'separator'
  checked?: boolean | ((context: TrayMenuContext) => boolean)
  enabled?: boolean | ((context: TrayMenuContext) => boolean)
  visible?: (context: TrayMenuContext) => boolean
  danger?: boolean
  panel?: ComponentType<TrayPanelProps>  // 二级面板组件
  run?: (context: TrayMenuContext) => void | Promise<void>
  keepOpen?: boolean
}

interface TrayMenuConfig {
  width?: number   // 固定面板宽度（px）；不设即内容自适应
  scale?: number   // 字号/行高/间距缩放（0.75–1.75）
}
```

- 任意 client 插件都可以注册托盘菜单项（不要求提供窗口）：tray 文档加载全部内置 client 插件与已安装插件 bundle，`ctx.windowName === 'tray'` 即 tray 文档；菜单渲染组件统一使用 `@lucky/ui-primitives/menu.js`（`TrayMenu` 系统托盘菜单组件、`MenuItem`/`MenuSeparator`/`MenuPanel`、dsh 通用 `Menu` 等），详见 [托盘菜单](/api/tray)。
- 每行支持 `{ icon, label, group, order, type, checked, enabled, visible, danger, panel, run, keepOpen }`；`icon` 传图标组件或 React 节点；`panel` 是二级面板组件，从一级菜单左侧弹出并与一级菜单等高。
- `ctx.trayMenuConfig.register('id', { width, scale })` 调整菜单尺寸；样式读取共享 token，跟随全局主题。
- `ctx.trayClick.register('id', { run(context) })` 注册托盘图标左键点击动作（右键才打开菜单）。

## Slots

```ts
import { registerSlot, Slot } from '@lucky/client-runtime/plugins/slots.js'

ctx.effect(() => registerSlot('my.region', 'my-card', MyCard, 10))
// 窗口根：<Slot name="my.region" />
```

`registerSlot(slot, id, component, order?)` 是 `ctx.slots.register(`${slot}:${id}`, ...)` 的便捷封装。slot 名是全局的，请加命名空间。

当前内置 slot：`pet.stage`、`pet.input`、`pet.actions`、`pet.toasts`、`pet.surfaces`、`pet.overlay`。它们**不是稳定契约**，详见 [Slots](/api/slots)。

## 生命周期

- `apply` 可以 async；kernel 会 await 它。
- 所有监听、定时器、DOM 注入都放进 `ctx.effect`。
- 插件热重载会 dispose fiber；不要在模块顶层保留资源。
- `inject` 列出的服务未就绪时，Cordis 会延迟 apply。
