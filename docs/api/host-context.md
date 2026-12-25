# 宿主 Context

宿主插件由 lucky 的 host tree 加载，`ctx.lucky` 是产品服务面。

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/agent-sdk'

export const inject = ['lucky']
export function apply(ctx: Context): void { /* ... */ }
```

## LuckyHost

```ts
interface LuckyHost {
  readonly profileDir: string
  config(): LuckyConfig
  readonly events: EventBus
  readonly log: Logger
  agent(): Promise<AgentContext>
  sessions(): Promise<string[]>
  personas(): Promise<Persona[]>
  persona(id: string): Promise<Persona | undefined>
  readonly tray: {
    register(item: TrayMenuItem, click?: () => void | Promise<void>): () => void
  }
}
```

- `config()` 读实时配置；没有写入 API，写配置请用既有 HTTP 路由。
- `events` 是进程级事件总线；订阅用 `ctx.effect` 托管。
- `agent()` 返回 `@lucky/agent-contract` 的 `AgentContext`；具体服务见 agent contract。
- `sessions()` / `personas()` 是异步磁盘读取，不要在每个渲染帧调用。
- `tray.register` 的 disposer 必须由 effect 拥有。

## Cordis 生命周期

- `apply(ctx)`：注册；可 async。
- `inject`：声明依赖；未就绪时延迟激活。
- `ctx.effect(fn)`：注册并返回 disposer；树 reload 时逆序清理。
- `ctx.plugin(...)`：子插件 fiber；随父 fiber 销毁。

不要在模块顶层启动服务、发请求或写文件；热重载会重新 apply。

## 事件

```ts
ctx.effect(() => {
  const handler = (): void => { /* ... */ }
  ctx.lucky.events.on('plugins:changed', handler)
  return () => { ctx.lucky.events.off('plugins:changed', handler) }
})
```

`plugins:changed` 在安装/卸载/更新后触发；host tree 随后 reload。

## 托盘

```ts
ctx.effect(() => ctx.lucky.tray.register({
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
- 没有跨进程 RPC 框架；需要和 client 通信时走 provider 层方法 RPC（`POST /api/<namespace>/<method>`）、`/api/events` WebSocket 或已有的 lucky API。
