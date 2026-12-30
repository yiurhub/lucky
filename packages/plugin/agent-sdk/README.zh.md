---
description: "lucky-agent 插件作者契约：宿主服务与浏览器插件表面。"
kind: "package-reference"
---

# @lucky/agent-sdk

[English](README.md) | 中文

## 概要

`@lucky/agent-sdk` 是 lucky-agent 插件的类型契约。宿主插件是声明 `dsh.bundle.patch` 的 dsh 行包；它的行注入 `lucky`，通过 `ctx.lucky`（`config`、`events`、`log`、`agent`、`sessions`、`personas`、`adapters`、`tray`）读取产品服务。内置插件通过 `ctx.lucky.adapters` 注册 registry 来源与适配器；TTS/STT 提供插件注入 `tts` / `stt` Cordis 服务，并在 `ctx.effect` 中向它们注册。浏览器半边导出 `./client`，从 `@lucky/client-runtime` 重导出 client 插件模块、控制台页面、窗口与注册表类型。`lucky-agent` 关键词和 `lucky.client` 清单同时约束两边。

## 使用

```ts
export const inject = ['lucky']
export function apply(ctx) {
  ctx.lucky.log.info('my-plugin loaded')
  ctx.effect(() => ctx.lucky.events.on('session:active-changed', () => { /* ... */ }))
}
```

客户端代码从 `@lucky/agent-sdk/client` 导入浏览器契约；注册必须由 `ctx.effect` 持有，插件卸载时才会撤回。
