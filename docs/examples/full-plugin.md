# 客户端 + 宿主完整插件

同一个包提供 console 页面和宿主托盘项，展示 client/host 双面孔。

## package.json

```json
{
  "name": "lucky-plugin-example",
  "version": "0.1.0",
  "type": "module",
  "keywords": ["lucky-agent"],
  "exports": {
    ".": "./lib/index.js",
    "./client": "./lib/client.js"
  },
  "lucky": {
    "client": { "platform": "web" },
    "bundle": { "patch": "cordis.patch.yml" }
  },
  "peerDependencies": { "react": "^18.3.1" },
  "files": ["lib", "cordis.patch.yml", "package.json"],
  "scripts": {
    "build": "tsc -p tsconfig.host.json && node build-client.mjs"
  },
  "devDependencies": {
    "@deepseek-ai/cordis": "catalog:",
    "@lucky/agent-sdk": "workspace:*",
    "esbuild": "^0.25.0",
    "typescript": "^5.9.0"
  }
}
```

## 宿主入口 `src/index.ts`

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/agent-sdk'

export const name = 'lucky-plugin-example'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.lucky.tray.register({
    id: 'lucky-plugin-example:ping',
    label: 'Example Ping',
    order: 50,
  }, () => { ctx.lucky.log.info('example: ping') }))
}
```

## 客户端入口 `src/client.tsx`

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

const id = 'lucky-plugin-example'

function factory(require: (specifier: string) => unknown) {
  const React = require('react') as typeof import('react')
  function Page() { return <div style={{ padding: 24 }}>Example page</div> }
  function apply(ctx: Context): void {
    if (ctx.windowName !== 'console') return
    ctx.effect(() => ctx.pages.register('example', {
      label: 'Example',
      icon: 'nav-plugins',
      render: () => <Page />,
    }, { order: 90 }))
  }
  return { name: id, apply }
}

;(window as unknown as { __ModuleLoader__: Loader }).__ModuleLoader__.load({ id, factory })
```

## cordis.patch.yml

```yaml
- insert:
    - id: lucky-plugin-example
      name: lucky-plugin-example
```

## 构建

- host：`tsc` 输出 `lib/index.js`（ESM）+ 声明。
- client：esbuild `--format=iife --jsx=transform --outfile=lib/client.js`。
- 两者都要进 `files`；`src` 不是运行时入口。

## 安装与验证

在插件页安装包路径。安装后：

- 底部导航出现 Example 页面；
- 托盘右键出现 Example Ping；
- `plugins.list` RPC（`POST /api/plugins/list`）返回的行同时有 `file` 与 `hostEntry`；
- `dsh.profile.bundles` 含包名。

卸载会同时移除 client bundle 与 host 行，host tree reload。
