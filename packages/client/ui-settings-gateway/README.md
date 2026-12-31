---
description: "The console's Gateway page: multi-platform messaging gateway status, traffic metrics, instance configuration and in-memory logs from the gateway plugin."
kind: "package-reference"
---

# @lucky/ui-settings-gateway

English | [中文](README.zh.md)

## Summary

The Gateway page visualizes and manages the multi-platform messaging gateway plugin. Its overview shows whether the gateway service is running, boot-scoped inbound/outbound/failed counters, a per-instance traffic chart and the instance connection list. The Instance config tab edits the whole gateway config document — platform instances, credentials, session binding, allowlist, reply and voice behavior — and saves with a reconnect. The Logs tab shows the plugin's in-memory ring of recent gateway activity.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The package declares `lucky.client.windows = ["console"]` and registers the `gateway` page into `ctx.pages` (icon `nav-gateway`, order 100).

- **Overview**: hero state (running or not ready, noting that logs and metrics are in memory and reset on restart), the four counters Inbound, Outbound, Failed and Connected, the Instance traffic chart (echarts grouped bars per instance, rendered only when there is traffic) and the Instance connections card listing each instance's platform mark, id, platform label and error text.
- **Instance config**: the left list adds or selects instances; only platforms with a shipped adapter are offered (Telegram, Discord, Feishu, WeCom, DingTalk, WeChat, QQ Bot, Webhook). Each instance editor covers its ID, enable toggle, platform fields, secret slots (the reference is derived from the instance ID and the value is written to the dsh credential store), session binding, allowlist, reply scope, home channel, typing indicator, voice replies, voice transcription and transcript echo, restart notification, approval timeout and per-instance Reconnect, Reset session and Remove. A global session-reset schedule offers never, daily, idle timeout or both, with hour/minute thresholds and a notify toggle. Save and reconnect persists the whole document in one call and refuses when the server copy changed since load.
- **Logs**: newest-first list of the plugin's in-memory ring (last 200 entries) with level tint, time, platform mark, scope and text.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` registers the page lazily. `src/gateway-panel.tsx` owns the overview and the tabbed block: react-query reads (`gatewayStatus`, `gatewayConfig`, `gatewayLogs`, `listSessions`) invalidated on `gateway.changed`, `session.added` and `session.removed`; `editableConfigValue` strips server-owned fields for the dirty check and conflict comparison; `carryServerBindings` preserves server-written session, chat and credential references across a save. `src/gateway/platform-form.tsx` holds instance CRUD and the per-platform `PLATFORM_SPECS` field and capability table; `src/gateway/platform.ts` and `src/gateway/platform-mark.tsx` provide labels and brand marks; `src/gateway/defaults.ts` mirrors the plugin's draft defaults and credential reference grammar; `src/gateway/metrics-chart.tsx` renders the echarts chart from `--lucky-*` tokens; `src/gateway/logs.tsx` renders the log ring; `src/locales.ts` holds the bilingual copy.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry and refresh-on-activate helper.
- [@lucky/ui-primitives](../ui-primitives/README.md) — `Tabs`, `Dropdown`, `Toggle`, `TextInput`, `Modal` and `EmptyState`.
- [@lucky/client-runtime](../runtime/README.md) — the gateway and session API clients, event socket and toast bus.
- [@lucky/ui-settings-sessions](../ui-settings-sessions/README.md) — the session list the instance session picker reads.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a console page only and contributes no model context.

#### KV Cache effect

It contributes no model context, so it has no effect on the KV cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Logs and metrics are boot-scoped in memory: a backend restart clears them, and while the dsh host is booting the service renders as not ready (503) rather than an error page.
- The platform picker offers only the adapters shipped with the gateway plugin; a runtime-registered adapter cannot be added as a new instance from this page.
- A save replaces the whole gateway document and is refused when another window changed the server copy; unsaved edits exist only in the page draft.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
