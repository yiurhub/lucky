---
description: "lucky-agent 插件作者契约：宿主服务与浏览器插件表面。"
kind: "package-reference"
---

# @lucky/agent-sdk

[English](README.md) | 中文

## 概要

`@lucky/agent-sdk` 是 lucky-agent 插件的类型契约。宿主插件是一个从 lucky profile 加载的 Cordis 插件（`apply` / `inject`），通过 `ctx.lucky` 读取产品服务（`config`、`events`、`log`、`agent`、`sessions`、`personas`）。浏览器半边导出 `./client`，从 `@lucky/client-runtime` 重导出 client 插件模块、控制台页面、窗口与注册表类型。一个包可以同时带两半；`lucky-agent` 关键词和 `lucky.client` 清单同时约束它们。

## 使用

```ts
export default {
  name: 'my-plugin',
  apply(ctx) {
    ctx.lucky.log.info('my-plugin loaded')
    ctx.effect(() => ctx.lucky.events.on('session:active-changed', () => { /* ... */ }))
  },
}
```

客户端代码从 `@lucky/agent-sdk/client` 导入浏览器契约；注册必须由 `ctx.effect` 持有，插件卸载时才会撤回。
