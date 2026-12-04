# 测试

Lucky 仓库没有第三方插件的测试 runner；下面是可以直接使用的验证路径。

## 类型与构建

```bash
tsc --noEmit
node build-client.mjs
node -e "import('./index.js').then(m => m.apply({ ... }))" # 仅限无副作用的 host apply
```

Host 插件可以用 `@deepseek-ai/cordis` 的 Context 写 node:test：

```ts
import { Context } from '@deepseek-ai/cordis'
import { apply } from './index.js'

const ctx = new Context()
ctx.provide('lucky', fakeLucky)
await ctx.plugin({ apply })
// assert registry / effect cleanup
```

`ctx.effect` 的 disposer 可以用 `await ctx.fiber.dispose()` 或父 fiber 的 dispose 触发；具体 API 以安装的 Cordis 版本为准。

## 宿主托盘自检

插件管理器的 tray registry 是普通函数，可在 node:test 中直接测 `registerTrayItem/listTrayItems/invokeTrayItem` 的排序、disposer、点击回传。

## 客户端 smoke

1. 构建 bundle 并安装。
2. 刷新窗口；DevTools console 不应出现 `not in the plugin module table` 或 `apply is not a function`。
3. 检查目标页面/窗口是否出现；`ctx.effect` 注册的资源在卸载后应消失。
4. 在插件页卸载，确认导航/窗口/托盘项清理干净。

## 安装/回滚

- 用绝对路径安装一个**故意没有任何 lucky 面**（无 `lucky.client`、host 入口、`lucky.bundle.patch`）的包，确认管理器报错且 dependencies/bundles 不变。
- 用缺少 `lucky.bundle.patch` 的 host 包安装，确认被拒绝。
- 安装含构建脚本的包，确认“安装脚本需要许可”出现，允许后构建执行。

## 缺口

- 没有官方的插件测试 harness、浏览器 sandbox 或快照测试。
- 没有自动 API 兼容检查；请把测试冻结在你依赖的 ctx 方法/字段上。
