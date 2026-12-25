# Live2D / 宠物窗口

宠物窗口的 `ctx.windowName` 是 `''`。下面是它的扩展点。

## Surfaces

```ts
ctx.effect(() => ctx.petSurfaces.register('my-card', {
  slot: 'root',             // 'root' | 'overlay'
  render: () => <MyCard />,
}))
```

- `root` 渲染在 stage 之上、输入/动作面板之下；`overlay` 渲染在根节点末尾，位于所有内容之上。
- 只应在 `''` 窗口注册；其他窗口提前 return。
- 组件可以使用固定 require 表模块；需要宿主数据走 provider 层 RPC 或 `/api/events` WebSocket。

## Actions

`ctx.petActions` 是 live2d 右键菜单的唯一注册入口。动作面板只渲染注册表，不再硬编码按钮。

```ts
ctx.effect(() => ctx.petActions.register('my-plugin:action', {
  order: 50,
  label: 'My action',
  icon: 'nav-plugins',
  active: context => context.alwaysOnTop,
  visible: context => context.personaId !== null,
  keepOpen: false,
  run: context => { /* ... */ },
}, { order: 50 }))
```

| 字段 | 说明 |
|---|---|
| `label` | 字符串或 `(context) => string` |
| `icon` | 现有图标名，或 `(context) => string` |
| `order` | 菜单顺序；内置项按 10/20/30... 排列 |
| `visible` / `active` | 打开面板时按当前 store 快照求值 |
| `keepOpen` | true 表示执行后不关闭面板（toggle） |
| `run(context)` | 可 async；动作执行后默认关闭面板 |

`PetActionContext` 提供 `alwaysOnTop`、`personaId`、`personaName`、`ttsEnabled`。

内置菜单功能各自是独立 Cordis fiber：

- `pet-menu:persona`、`pet-menu:tts`
- `pet-menu:live2d`（动作/表情、撤销叠加、重置叠加 — 共享 Live2D 功能）
- `pet-menu:pin`、`pet-menu:console`、`pet-menu:agents`、`pet-menu:exit`

第三方插件用同一个 `ctx.petActions.register` 注册入口接入菜单。

## Client tools

```ts
ctx.effect(() => ctx.petTools.register('my_tool', {
  run: args => ({ ok: true, echo: args }),
}))
```

- 后端工具名需要与这里的 key 对应；流上的 `client-tool:<name>` 会在宠物窗口执行。
- 返回值必须可 JSON 序列化。
- 这是“工具在渲染进程执行”的路径；模型可见的工具声明仍在后端，见 `@lucky/live2d` 与 dsh 工具插件。

## Slots

宠物窗口根节点使用 `ctx.slots` 组合：

| Slot | 归属 |
|---|---|
| `pet.stage` | stage / 占位 |
| `pet.input` | 聊天输入 |
| `pet.actions` | 动作面板 |
| `pet.toasts` | toast 栈 |
| `pet.surfaces` | root surfaces |
| `pet.overlay` | overlay surfaces |

这些 slot 当前是实验面；优先用 `petSurfaces` 等注册表。

## 生命周期

宠物窗口常驻；安装插件热重载时，已安装 fiber 会被 dispose/reapply。不要在模块顶层保存 stage 引用，所有监听都放 effect。
