---
description: "dsh adapter for lucky's engine-neutral remote URL + browser-auth seam: publishes dsh's tokened entry URL and browser-session auth as AgentRemoteUrlService (ctx.remoteUrl)."
kind: "package-reference"
---

# @lucky/dsh-remote-url

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-remote-url` is the dsh implementation of `AgentRemoteUrlService`. Lucky owns the seam and every consumer — the host state, the `dsh.info` RPC, the desktop agents window, the browser handoff, lucky's web-head auth and the remote-address sign-in only call and display the result. dsh's adapter answers with dsh's own URL-token design: it emits dsh's `webserver/entry-url` contribution for the requested base URL (answered by dsh's authentication-token provider with `connection.authenticatedUrl(baseUrl)`), delegates the `?token=` → signed cookie exchange to dsh's already-registered `webserver/request` handler through the local webServer, and verifies session cookies through dsh's `connection.authentication` verifier. Another agent adapter implements the same interface with its own token scheme.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)

-----

<a id="use-this-package"></a>
## Use this package

The bundle patch mounts it as the `lucky-remote-url` row. It injects dsh's `webServer` and provides `ctx.remoteUrl`.

| Method | dsh operation |
|---|---|
| `entryUrl(baseUrl?)` | emits `webserver/entry-url` for `baseUrl ?? webServer.getOrigin()` and returns the open entry's tokened URL, or null |
| `authenticatedUrl(baseUrl)` | `entryUrl(baseUrl)` when the entry carries a `token` query |
| `authorizeIndex(request, response)` | valid `?token=` is forwarded to dsh's own `webserver/request` token exchange (same Host header so the cookie binds lucky's authority); valid cookie returns true; otherwise writes 401/503 |
| `isAuthenticated(request)` | `connection.authentication.authenticate` over the request headers |

### When to choose it

Use it whenever dsh is the connected agent — the default. A different agent adapter implements the same interface, so lucky's callers and surfaces follow it without agent-specific code.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The adapter does no token logic of its own: dsh's authentication-token plugin already listens to `webserver/entry-url` and pushes `authenticatedUrl(baseUrl)`, the same exchange the dsh web launcher prints. The adapter only asks that contribution point and hands the URL back through the engine-neutral contract.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `DshRemoteUrl` service, `entryUrl()` over dsh's `webserver/entry-url` |
