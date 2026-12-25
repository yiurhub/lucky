# 最小客户端插件

一个 console 页面插件，验证安装与热重载。

## 目录

```text
lucky-plugin-hello/
  package.json
  tsconfig.json
  build.mjs
  src/client.tsx
```

## package.json

```json
{
  "name": "lucky-plugin-hello",
  "version": "0.1.0",
  "type": "module",
  "keywords": ["lucky-agent"],
  "exports": { "./client": "./lib/client.js" },
  "lucky": { "client": { "platform": "web" } },
  "peerDependencies": { "react": "^18.3.1" },
  "files": ["lib", "package.json"],
  "scripts": { "build": "node build.mjs" },
  "devDependencies": { "esbuild": "^0.25.0" }
}
```

## src/client.tsx

```tsx
import type { Context } from '@deepseek-ai/cordis'

interface Loader {
  load(entry: {
    id: string
    factory(require: (specifier: string) => unknown): {
      name?: string
      apply(ctx: Context): void | Promise<void>
    }
  }): void
}

const id = 'lucky-plugin-hello'

function factory(require: (specifier: string) => unknown) {
  const React = require('react') as typeof import('react')

  function HelloPage() {
    return (
      <div style={{ padding: 24 }}>
        <h2>Hello</h2>
        <p>This page is a lucky-agent client plugin.</p>
      </div>
    )
  }

  function apply(ctx: Context): void {
    if (ctx.windowName !== 'console') return
    ctx.effect(() => ctx.pages.register('hello', {
      label: 'Hello',
      icon: 'nav-plugins',
      placement: 'bottom',
      render: () => <HelloPage />,
    }, { order: 90 }))
  }

  return { name: id, apply }
}

;(window as unknown as { __ModuleLoader__: Loader }).__ModuleLoader__.load({ id, factory })
```

## build.mjs

```js
import { build } from 'esbuild'

await build({
  entryPoints: ['src/client.tsx'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  jsx: 'transform',
  outfile: 'lib/client.js',
})
```

## 构建与安装

```bash
npm install
npm run build
```

在 Lucky 插件页输入该目录的**绝对路径**安装。安装后刷新窗口，底部导航出现 Hello 页面。

## 自检

- `/client-plugins/manifest.json` 返回 `lucky-plugin-hello`。
- 浏览器控制台没有 `module "..." is not in the plugin module table`。
- 卸载后页面消失，无残留导航。

## 注意

- 不要把 `react` 静态 import 进 client；`--jsx=transform` + 工厂内 `require('react')` 是当前可行路径。
- 不要依赖 `export default`；loader 只认 `__ModuleLoader__.load`。
