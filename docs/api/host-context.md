# 宿主 Context

宿主插件由 lucky 的 host tree 加载。`ctx` 就是 Cordis 宿主上下文本身：dsh 的服务（`ctx.tools`、`ctx.skills`、`ctx.agents`、`ctx.sessionConsole`、`ctx.logger`……）与 lucky 的产品服务（`ctx.tray`、`ctx.personas`、`ctx.adapters`、`ctx.luckyConfig`）直接挂在上面，没有中间命名空间。类型来自 `@lucky/agent-sdk` 的 `LuckyContext`。

```ts
import type { LuckyContext, PluginModule } from '@lucky/agent-sdk'

export const inject = ['tray']
export const apply: PluginModule['apply'] = (ctx: LuckyContext) => { /* ... */ }
```

## lucky 的产品服务

```ts
interface LuckyContext extends Context {
  tray: {
    register(item: TrayMenuItem, click?: () => void | Promise<void>): () => void
  }
  personas: {
    list(): Promise<Persona[]>
    get(id: string): Promise<Persona | undefined>
  }
  adapters: {
    register(registration: RegistryAdapterRegistration): () => void
    registerSource(source: RegistrySource): () => void
  }
  luckyConfig: {
    get(): LuckyConfig
  }
}
```

- `ctx.luckyConfig.get()` 读实时配置（`~/.lucky/config.json`，热重载）；没有写入 API，写配置请用既有路由。
- `ctx.personas.list()` / `get(id)` 是异步磁盘读取，不要在每个渲染帧调用。
- `ctx.tray.register` 与 `ctx.adapters.*` 的 disposer 必须由 `ctx.effect` 拥有。
- 当前 profile 目录、日志、事件和 agent 能力都不在 lucky 的包装里：分别用 `ctx.profileContext.dir`、`ctx.logger`、`ctx.on(...)` 与 `ctx` 上的 dsh 服务（`ctx.tools`、`ctx.skills`、`ctx.agents`、`ctx.sessionConsole`……）。

## Cordis 生命周期

- `apply(ctx)`：注册；可 async。
- `inject`：声明依赖的服务名；未就绪时延迟激活。
- `ctx.effect(fn)`：注册并返回 disposer；树 reload 时逆序清理。
- `ctx.plugin(...)`：子插件 fiber；随父 fiber 销毁。

不要在模块顶层启动服务、发请求或写文件；热重载会重新 apply。

## 事件

lucky 的产品事件转发到 Cordis 上下文，用 `ctx.on` 订阅（dsh 自己的事件同样走 `ctx.on`，例如 `plugin-manager/changed`、`session/event`）：

```ts
ctx.effect(() => ctx.on('plugins:changed', () => { /* ... */ }))
```

已转发的事件：`plugins:changed`、`session:active-changed`、`config:changed`、`personas:changed`、`agent:runtime-changed`。`plugins:changed` 在安装/卸载/更新后触发；host tree 随后 reload。

## 托盘

```ts
ctx.effect(() => ctx.tray.register({
  id: 'example:open',
  label: 'Open example',
  order: 50,
  type: 'normal',
  enabled: true,
}, async () => {
  // 点击时执行
}))
```

细节见 [托盘菜单](/api/tray)。

## 限制

- host 插件拥有 Node 文件系统/网络/进程能力；没有权限清单或沙箱。
- 只有通过插件管理器安装到 profile 的包才会进入树；手工 profile 修改只用于排障。
- 没有跨进程 RPC 框架；需要和 client 通信时走 provider 层方法 RPC（`POST /api/<namespace>/<method>`）、`/ws` WebSocket 或已有的 lucky API。
