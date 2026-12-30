---
description: "The lucky-agent plugin authoring contract: host services and the browser plugin surfaces."
kind: "package-reference"
---

# @lucky/agent-sdk

English | [中文](README.zh.md)

## Summary

`@lucky/agent-sdk` is the typed contract for a lucky-agent plugin. A host plugin is a dsh row whose package declares `dsh.bundle.patch`; its row injects `lucky` and reads the product through `ctx.lucky` (`config`, `events`, `log`, `agent`, `sessions`, `personas`, `adapters`, `tray`). Builtin plugins register registry sources and adapters through `ctx.lucky.adapters`; TTS/STT provider plugins inject the `tts` / `stt` Cordis services and register on them inside `ctx.effect`. The browser half exports `./client` and re-exports the client plugin module, console page, window and registry types from `@lucky/client-runtime`. The same `lucky-agent` keyword and `lucky.client` manifest govern both.

## Use this package

```ts
export const inject = ['lucky']
export function apply(ctx) {
  ctx.lucky.log.info('my-plugin loaded')
  ctx.effect(() => ctx.lucky.events.on('session:active-changed', () => { /* ... */ }))
}
```

Client code imports the browser contract from `@lucky/agent-sdk/client`; registrations must be `ctx.effect`-owned so unloading the plugin retracts them.
