# Contracts

公共类型分散在两个包，导入时按用途选择。

## `@lucky/agent-sdk`

宿主插件契约：

```ts
import type { LuckyHost, PluginModule, TrayMenuItem } from '@lucky/agent-sdk'
import type {} from '@lucky/agent-sdk' // 拉取 ctx.lucky 类型合并
```

客户端类型再导出：

```ts
import type {
  ClientPluginModule,
  ConsolePage,
  PluginWindow,
  PetAction,
  PetSurface,
  PetTool,
} from '@lucky/agent-sdk/client'
```

## `@lucky/client-runtime`

运行时与注册表：

```ts
import { pages, petSurfaces, petActions, petTools, windows } from '@lucky/client-runtime/plugins/host.js'
import { useRegistry } from '@lucky/client-runtime/plugins/registry.js'
import { Slot, registerSlot } from '@lucky/client-runtime/plugins/slots.js'
```

安装 bundle 通过 `require` 拿 `@lucky/client-runtime` 的 barrel；它导出 API clients、stores、core types、voice；不导出主题包。

## `@lucky/contracts`

跨进程/清单类型：

| 子路径 | 类型 |
|---|---|
| `@lucky/contracts/client-plugins.js` | `ClientPluginManifest`、`ClientPluginManifestRow`、`ClientPluginWindowSpec` |
| `@lucky/contracts/tray.js` | `TrayMenuItem`、`TrayMenuChild`、`placeTrayMenu` |
| `@lucky/contracts/types.js` | `Persona`、`Live2DConfig`、`Settings` 等 |
| `@lucky/contracts/app-config.js` | 窗口/聊天/语音默认值 |

## 运行时与类型的一致性

- 类型包是 `src/` 直出（浏览器包）或 `lib/`（contracts 的 preload 面）；安装 bundle 的 `require` 表只提供 `@lucky/contracts/types.js`，不是整个 contracts 包。
- 不能在 bundle 里静态 import 上述类型包；用 `import type` 并在运行时通过 `ctx`/`require` 获取值。
- 类型变更按 semver 处理；当前包版本是 `0.1.0`，尚无正式的 API 兼容承诺（见 [成熟度](/reference/maturity)）。
