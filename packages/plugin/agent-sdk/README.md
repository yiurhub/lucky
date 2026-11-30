---
description: "The lucky-agent plugin authoring contract: host services and the browser plugin surfaces."
kind: "package-reference"
---

# @lucky/agent-sdk

English | [中文](README.zh.md)

## Summary

`@lucky/agent-sdk` is the typed contract for a lucky-agent plugin. A host plugin is a Cordis plugin (`apply` / `inject`) loaded from the lucky profile; it reads the product through `ctx.lucky` (`config`, `events`, `log`, `agent`, `sessions`, `personas`). The browser half exports `./client` and re-exports the client plugin module, console page, window and registry types from `@lucky/client-runtime`. A package may carry both halves; the same `lucky-agent` keyword and `lucky.client` manifest govern both.

## Use this package

```ts
export default {
  name: 'my-plugin',
  apply(ctx) {
    ctx.lucky.log.info('my-plugin loaded')
    ctx.effect(() => ctx.lucky.events.on('session:active-changed', () => { /* ... */ }))
  },
}
```

Client code imports the browser contract from `@lucky/agent-sdk/client`; registrations must be `ctx.effect`-owned so unloading the plugin retracts them.
