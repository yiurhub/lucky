# 托盘菜单

桌面托盘右键菜单由 **host** 插件贡献；client 插件不能直接改它。

## API

```ts
ctx.effect(() => ctx.lucky.tray.register({
  id: 'my-plugin:hello',
  label: 'Hello',
  order: 50,
  type: 'normal',       // 'normal' | 'separator' | 'checkbox'
  checked: false,
  enabled: true,
}, async () => {
  // 点击时执行
}))
```

## TrayMenuItem

| 字段 | 说明 |
|---|---|
| `id` | 稳定、带命名空间的 id；点击按它回传 |
| `label` | 菜单文字；separator 可留空 |
| `order` | 越小越靠前；内置项占 0..99 和 1000 |
| `type` | `normal` / `separator` / `checkbox` |
| `checked` | `checkbox` 初始状态；每次打开重新读取 |
| `enabled` | 是否可点 |

## 行为

- 菜单每次右键打开时请求 `tray.menu` RPC（`POST /api/tray/menu`），所以 `checked`/`enabled` 不需要推送。
- 点击调用 `tray.click` RPC（`POST /api/tray/click`，`input: { "id": "..." }`），由 host 树执行注册的 handler；handler 可以 async。
- 注册返回 disposer；必须放进 `ctx.effect`，否则插件 reload 后会残留。
- 内置项：显示宠物、控制台、智能体、退出；插件项插在中间，带分隔线。

## 当前限制

- 没有子菜单、图标、动态 loading 状态、键盘快捷键。
- 只有 host 插件；没有 client→tray 的桥。
- 点击失败只写日志；菜单不会显示错误。
- 菜单文字没有 locale 系统，自己输出目标语言。
