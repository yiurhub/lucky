# Slots

::: warning 实验面
`ctx.slots` 是为 Live2D 窗口内部拆分新增的组合机制。它还不是 dsh 那种带声明、locale、注入契约的完整 slot 系统；在 1.0 前名称和语义可能变化。
:::

## 注册

```ts
import { registerSlot } from '@lucky/client-runtime/plugins/slots.js'

ctx.effect(() => registerSlot('my.region', 'my-card', MyCard, 10))
```

签名：`registerSlot(slot: string, id: string, component: ComponentType, order = 0)`。

- 底层是 `ctx.slots.register(`${slot}:${id}`, { slot, component }, { order })`。
- slot 名全局共享；请用插件前缀（如 `my-plugin.sidebar`）。
- 组件由 `<Slot>` 以 `React.createElement(component)` 渲染，外面包 `Suspense`；组件不接收 props，需要数据时用 React context 或 `ctx` 服务。

## 渲染

```tsx
import { Slot } from '@lucky/client-runtime/plugins/slots.js'

<div>
  <Slot name="my.region" />
</div>
```

## 当前内置 slot

宠物窗口根节点渲染这些名称：

| Slot | 内容 |
|---|---|
| `pet.stage` | Live2D stage / 无角色占位 |
| `pet.input` | 聊天输入框 |
| `pet.actions` | 动作面板 |
| `pet.toasts` | toast 栈 |
| `pet.surfaces` | `petSurfaces` 中 `slot !== 'overlay'` 的条目 |
| `pet.overlay` | `petSurfaces` 中 `slot === 'overlay'` 的条目 |

这些 slot 由 `@lucky/ui-window-pet` 的独立 Cordis 子插件注册；它们不是第三方扩展的稳定锚点。第三方优先使用 `ctx.petSurfaces` / `ctx.petActions`。

## 与注册表的区别

- `pages` / `windows` / `pet*` 是 Lucky 的成熟扩展注册表（内置页面/窗口正在使用）。
- `slots` 是低层 UI 组合；目前没有 slot 声明、作用域、locale 或跨插件依赖协议。
- dsh 的 slot 系统包含 `inject`/声明/locale；Lucky 尚未移植完整，不要假设等价。
