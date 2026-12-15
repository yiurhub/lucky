# 宿主托盘插件

一个只提供 host 面孔的插件：向桌面托盘右键菜单注入一行，点击时在 backend 日志里打印。

## 目录

```text
lucky-plugin-tray/
  package.json
  tsconfig.json
  index.ts
  cordis.patch.yml
```

## package.json

```json
{
  "name": "lucky-plugin-tray",
  "version": "0.1.0",
  "type": "module",
  "keywords": ["lucky-agent"],
  "main": "./index.js",
  "exports": { ".": "./index.js" },
  "lucky": { "bundle": { "patch": "cordis.patch.yml" } },
  "files": ["index.js", "cordis.patch.yml", "package.json"],
  "scripts": { "build": "tsc -p tsconfig.json" },
  "devDependencies": {
    "@lucky/agent-sdk": "workspace:*",
    "@deepseek-ai/cordis": "catalog:",
    "typescript": "^5.9.0"
  }
}
```

> 独立仓库发布时，把 `workspace:*` / `catalog:` 换成实际版本；本文档假设在 lucky workspace 内开发。

## index.ts

```ts
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@lucky/agent-sdk'

export const name = 'lucky-plugin-tray'

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.lucky.tray.register({
    id: 'lucky-plugin-tray:hello',
    label: '托盘测试项',
    order: 50,
  }, () => {
    ctx.lucky.log.info('tray test item clicked')
  }))
}
```

## cordis.patch.yml

```yaml
- insert:
    - id: lucky-plugin-tray
      name: lucky-plugin-tray
```

## 构建与安装

```bash
npm install
npm run build
```

插件页用绝对路径安装。管理器会：

- pnpm add 到 `$DSH_HOME/profiles/web（或 desktop）`
- 校验 host 入口与 bundle patch（识别按 lucky 面，不靠关键词）
- 把包名写入 `dsh.profile.bundles`
- reload host tree

## 验证

1. 右键托盘图标，菜单中出现「托盘测试项」。
2. 点击后 backend 日志出现 `tray test item clicked`。
3. 卸载后菜单行消失，profile 的 dependencies/bundles 清空。

## 注意

- host 插件拥有 Node 权限；不要执行未审查的外部输入。
- 点击 handler 可以 async，但不要阻塞太久；桌面不会显示 loading。
