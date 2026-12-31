# 宿主插件

宿主插件跑在 lucky backend 的 Cordis 树里，拥有 Node 进程能力。

## 模块

```ts
import type { LuckyContext } from '@lucky/agent-sdk'

export const name = 'lucky-plugin-example-host'

export function apply(ctx: LuckyContext): void {
  ctx.effect(() => ctx.tray.register(
    { id: 'example:ping', label: 'Example Ping', order: 50 },
    () => { ctx.logger('lucky-plugin-example-host').info('example: ping') },
  ))
}
```

- `ctx` 就是 Cordis 宿主上下文：lucky 的产品服务直接挂在上面，类型来自 `@lucky/agent-sdk` 的 `LuckyContext`。
- `ctx.effect` 托管一切注册；树 reload/卸载时回滚。
- `inject` 声明需要的服务（如 `['tray']`）；服务由宿主树提供。

## 宿主服务

| 服务 | 说明 |
|---|---|
| `ctx.tray.register(item, click?)` | 注册托盘右键菜单行（`inject: ['tray']`） |
| `ctx.personas.list()` / `get(id)` | 全部角色卡 / 单个角色卡（`inject: ['personas']`） |
| `ctx.adapters.register(reg)` / `registerSource(source)` | 注册安装来源适配器 / 来源行（`inject: ['adapters']`） |
| `ctx.luckyConfig.get()` | 实时 lucky 配置（热重载，`inject: ['luckyConfig']`） |

其余直接用 dsh 宿主上下文自带的服务：`ctx.logger`、`ctx.profileContext.dir`、`ctx.on(...)`，以及 agent 服务树（`ctx.tools`、`ctx.skills`、`ctx.agents`、`ctx.sessionConsole`……）。

完整签名见 [宿主 Context](/api/host-context)。

## Bundle patch

host 面孔必须声明：

```json
"lucky": { "bundle": { "patch": "cordis.patch.yml" } }
```

`cordis.patch.yml` 最小内容：

```yaml
- insert:
    - id: lucky-plugin-example
      name: lucky-plugin-example
```

组合顺序：profile bundle patches → profile patch → home patch。宿主用 dsh 的 Loader/Include 组合，裸行名从 profile 根解析。

## 事件

```ts
ctx.effect(() => ctx.on('plugins:changed', () => {
  ctx.logger('lucky-plugin-example').info('plugins changed')
}))
```

lucky 的产品事件（`plugins:changed`、`session:active-changed`、`config:changed`、`personas:changed`、`agent:runtime-changed`）转发到 Cordis 上下文，与 dsh 自己的事件一样用 `ctx.on` 订阅；不要在模块顶层订阅。

## 托盘

```ts
ctx.effect(() => ctx.tray.register({
  id: 'example:hello',
  label: 'Hello',
  order: 50,
  type: 'normal',
}, async () => {
  // 点击后执行；可 async
}))
```

- 菜单每次右键打开时读取；`checked`/`enabled` 实时生效。
- 支持 `icon`、`group`；`type: 'separator'` 插入分隔线；`order` 越小越靠前，内置项占 0..99 和 1000。宿主行只支持一级菜单，二级面板由窗口插件通过 `ctx.trayItems` 的 `panel` 组件提供。
- 点击从桌面经 `tray.click` RPC（`POST /api/tray/click`）回到该 handler。
- **client** 窗口插件也可通过 `ctx.trayItems` 贡献托盘（见 [托盘菜单](/api/tray)）；内置的显示/隐藏角色、控制台、智能体、退出即由窗口插件注册。托盘右键才打开菜单，左键执行 `ctx.trayClick` 注册的插件动作（内置为智能体窗口注册）。

## 构建与安装

- 用 tsc/tsup 构建到 `lib/index.js`（ESM 或 CJS）。
- 运行时依赖（`@lucky/*`、`@deepseek-ai/*`）不要打进 bundle；宿主环境提供。
- 包放 npm、绝对路径、tarball 或 git；插件管理器安装到 `$DSH_HOME/profiles/web（或 desktop）` 并把包名写入 `dsh.profile.bundles`。
- 安装/卸载会触发宿主树 reload；不要假设进程重启。
