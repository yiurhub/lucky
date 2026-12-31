# 客户端插件

客户端插件的运行位置是窗口渲染进程：console、宠物窗口、或你自己的 OS 窗口。

## Bundle 协议

安装后的 client 文件被后端原样提供，浏览器以 Blob 模块执行。文件必须**自注册**，不能依赖 `export default`：

```tsx
// src/client.tsx
import type { Context } from '@deepseek-ai/cordis'

interface Loader {
  load(entry: {
    id: string
    factory(require: (specifier: string) => unknown): {
      name?: string
      apply(ctx: Context): void | Promise<void>
      inject?: string[]
    }
  }): void
}

function factory(require: (specifier: string) => unknown) {
  const React = require('react') as typeof import('react')

  function HelloPage() {
    return <div style={{ padding: 24 }}>Hello from lucky</div>
  }

  function apply(ctx: Context): void {
    if (ctx.windowName !== 'console') return
    ctx.effect(() => ctx.pages.register('hello', {
      label: 'Hello',
      icon: 'nav-plugins',
      render: () => <HelloPage />,
    }, { order: 90 }))
  }

  return { name: 'lucky-plugin-hello', apply }
}

;(window as unknown as { __ModuleLoader__: Loader }).__ModuleLoader__.load({
  id: 'lucky-plugin-hello',
  factory,
})
```

- `id` 应与包名一致，日志和失败列表用它标识。
- 同一窗口的多个 bundle 都会注册到同一个 Cordis Context；`ctx.plugin` 的 fiber 归各自所有。
- `factory` 返回的模块形状与内置插件完全一致：`name`、`apply`、可选 `inject`。

## 固定 require 表

安装的 bundle **只能** require 以下模块：

```text
react
react/jsx-runtime
react-dom/client
@lucky/ui-primitives
@lucky/ui-components
@lucky/client-runtime
@lucky/contracts/types.js
```

其他 specifier 会抛 `module "..." is not in the plugin module table`。

- 不能 `import '@lucky/ui-theme'`；主题服务通过 `ctx.theme` 读取。
- 不能 import CSS 文件；样式用注入的 `<style>` 或内联样式。
- 这是刻意的共享边界，不是完整的 npm 解析：所有外部依赖必须由这 7 个模块提供，或打进 bundle。

## 构建

安装 bundle 是普通脚本，但 JSX 必须用 classic transform，且 React 必须从 `require` 拿：

```bash
esbuild src/client.tsx \
  --bundle \
  --format=iife \
  --platform=browser \
  --jsx=transform \
  --outfile=lib/client.js
```

- 源码里不要对 require 表模块写静态 `import`；用 `import type`（会被擦除），运行时用 `require(...)`。
- 如果 esbuild 用 `--jsx=automatic`，会生成静态 `react/jsx-runtime` import，在 IIFE 顶层不存在；请用 `--jsx=transform`，或在打包配置里把 `react/jsx-runtime` 映射到工厂内的变量。
- 不要生成多文件 ESM；loader 只加载你声明的那个文件。

## Context 服务

| 服务 | 用途 |
|---|---|
| `ctx.pages` | console 页面注册表（`ConsolePage`） |
| `ctx.windows` | 插件 OS 窗口 body（`PluginWindow`） |
| `ctx.petSurfaces` | 宠物窗口的 root/overlay surface |
| `ctx.petActions` | 动作面板条目 |
| `ctx.petTools` | 客户端工具执行体 |
| `ctx.slots` | 命名 slot 组件（目前宠物窗口） |
| `ctx.windowName` | `''` 宠物；`console`；其他窗口名 |
| `ctx.theme` | `{ get, set, subscribe }`（主题插件提供） |
| `ctx.effect` | 注册生命周期，返回 disposer |
| `ctx.plugin` | 挂子插件 fiber |

详细签名见 [客户端 Context](/api/client-context)。

## 热重载

沿用 dsh `client-hmr` 的设计形态：清单是一张带 `rev` 的插件图（每行 `id`、带版本号的 `url`、`rev`），客户端按 `rev` 对账、只替换变更的条目。

- 安装/卸载/更新插件后，后端广播 `plugins:changed`（图变更）。客户端重新拉取 `/client-plugins/manifest.json`，按 `rev` 对账：未变化的条目保留正在运行的 fiber，新增的加载，`rev` 变化的只替换该条目，被移除的 dispose。
- 后端 `web-build-watch.ts` 按 dsh `client-hmr` 的 stat 轮询监视每个已安装插件的 `client.js` 与 `apps/web/dist/index.html`；变化时广播 `plugins:rebuilt` `{ id, rev }`。客户端只重新加载该插件的 bundle（先取新脚本，成功后再拆旧 fiber）；`id` 为 `@lucky/web` 时表示内置插件所在的文档已重建，整页 reload。
- 每次事件 socket（重）连都会重新对账一次，作为基线。

因此：

- 所有资源注册都必须放在 `ctx.effect` 里；
- 不要在模块顶层写定时器、全局监听、DOM 节点；
- 插件条目替换后状态会重建，持久状态请放后端或 `localStorage`。

内置插件不参与已安装插件图的替换；它们编译进 web 文档，只在文档重建后随整页 reload 更新。

## 限制（请先读）

- 没有 API 版本协商；bundle 直接拿到当前 runtime。
- 没有沙箱：bundle 拥有页面的 DOM、fetch、storage、`window.lucky` 桥权限。
- 没有官方 CSS 构建管线；没有图标贡献 API，`icon` 用现有图标名。
- `ctx.slots` 是新的实验面；页面/窗口仍走 `pages`/`windows` 注册表。
