---
description: "Lucky's external-MCP config surface and OAuth flow — the mcp.json store, the connectivity probe, and the mcp_auth tool — for maintainers wiring or debugging the servers whose tools land on ctx.tools."
kind: "package-reference"
---

# @lucky/mcp

English | [中文](README.zh.md)

## Summary

`@lucky/mcp` owns everything about external MCP servers except the connections themselves. It reads and writes the two config sources (`~/.lucky/mcp.json` and `config.json`'s `mcpServers`), translates each entry into a mount spec, and pushes the full set to the `luckyMcp` service on the embedded dsh tree, where one `@deepseek-ai/dsh-mcp-client` row per server owns the connection, reconnect loop, tool registration and teardown. It also carries the two things a connection cannot: a request-scoped reachability probe (one `initialize` POST) that gives the panel a truthful verdict the eager dsh row never reports, and the full OAuth 2.1 flow behind the `mcp_auth` tool. It includes no MCP *server* and no MCP protocol implementation — lucky is a client only, and the protocol work belongs to the pinned `@modelcontextprotocol/sdk` inside `dsh-mcp-client`.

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

Registers nothing on its own. The boot hook calls `loadExternalMcpTools()` on the host's boot path, so the pool is mounted and settled before the first turn can bind its tool catalog. The HTTP layer (`/api/v1/mcp`) and the settings panel drive everything else: add, amend, delete, toggle, test, and the OAuth flow.

### When to choose it

Use it whenever an agent should call tools from an external MCP server as if they were native. There is no opt-in switch beyond having an entry: an empty config mounts nothing and adds no prompt text. Avoid it for anything that needs an MCP *server* — this package never serves MCP, and a lucky-side server would be a second mechanism the dsh-first rule forbids.

### Mount and configure

The dsh plugin row is declared by the bundle patch, not by this package:

```yaml
- id: lucky-mcp
  name: '@lucky/dsh-mcp'
```

Servers come from either store. `~/.lucky/mcp.json` is the store the settings window edits; `config.json`'s `mcpServers` map seeds the same set and is read-only to that window. IPC wins on a name conflict.

```json
{
  "servers": [
    { "id": "github", "name": "github", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "…" } },
    { "id": "web", "name": "web", "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer …" } },
    { "id": "vendor", "name": "vendor", "url": "https://mcp.vendor.com/mcp", "auth": "oauth" }
  ],
  "disabled": []
}
```

| Field | Default | Meaning |
|---|---|---|
| `id` | the `name` | Stable key every live map, toggle and route addresses — a rename disconnects and reconnects the right server instead of orphaning a row |
| `name` | required | Display name, and the source of the dsh `serverName` namespace |
| `command` / `args` / `env` | — | stdio: executable, arguments, extra environment |
| `url` / `headers` | — | Streamable HTTP: endpoint and static request headers |
| `auth` | — | `oauth` parks the server until `mcp_auth` completes; the mount then carries a stored `Authorization: Bearer` header |
| `disabled` | `[]` | Top-level list of entry ids kept on disk but left unmounted |

A `command` that is an `http(s)` URL is read as a legacy remote endpoint, never spawned. On Windows a bare PATH name (`npx`) is wrapped as `cmd /d /s /c …` — the MCP SDK spawns stdio servers with `shell: false`, so an unwrapped shim is a guaranteed `spawn npx ENOENT`.

### What mcp gives you

- **The config surface.** `readMcpFile` (mtime-cached), `invalidateMcpFileCache`, and `setServerEnabled(id, enabled)` — the toggle that rewrites `mcp.json` atomically and reconciles the rows.
- **The push/pull bridge.** `loadExternalMcpTools()`, `refreshMcpServers()`, `connectServer(id)`, `disconnectServer(id)`, `cleanupMcpClients()`, plus `snapshotExternalServers()` for the read model.
- **Credentials that outlive a mount.** `oauthAuthorization(serverName)` resolves the live `Bearer` value (refreshing an expired token in place) and `startMcpAuth(id)` / `triggerMcpAuth(serverName)` run the interactive flow.
- **The probe.** `probeRemoteMcp(url, headers)` from `@lucky/mcp/probe.js` — one `initialize` round trip, classified into success, timeout, HTTP status, `needsAuth` (401/403) or malformed-reply.
- **The tool.** `mcpAuthTool` from `@lucky/mcp/mcp-auth.tool.js`, registered on `ctx.tools` by the `@lucky/dsh-tools` plugin's `src/mcp.ts`.
- **Helpers the routes share.** `isHttpUrlCommand`, `winResolveCommand`, `needsAuthServers`, `isNeedsAuth`.

### Observable success and failures

A mounted server's tools appear on `ctx.tools` as `mcp__<serverName>__<tool>` before the first turn binds, and `GET /api/v1/mcp` reports it as `connected` with a live tool count. A boot that mounted no tools at all logs a warn rather than failing: a broken entry is skipped and surfaces in the read model, never blocks the agent.

The read model folds two verdicts into one row, because neither alone is honest. The dsh row reports `connected` eagerly (`failOnStartupError: false` keeps handshake failures inside its own retry loop), so lucky's probe verdict is layered over it — but a row that *demonstrably registered tools* is alive, and a stale probe failure never masks it. `neverProbed` marks an entry with no live row at all; `mounting` marks a mount still in flight; a 401/403 reports `needsAuth` rather than a blanket error.

`POST /api/v1/mcp` and `PUT /api/v1/mcp/:id` verify on save: a remote entry whose initialize fails is rolled back (502) — a dead endpoint never lands on disk, and an amend restores the previous manifest. A `needs-auth` park is a designed state, not a handshake failure, so a parked entry stays saved. Stdio entries keep save-either-way so a broken command can be fixed in place. `POST /api/v1/mcp/:id/auth` starts the flow in the background and answers `202`: the browser wait is up to five minutes and must never hold a request; the panel sees the outcome on its next paint.

The pool settle is capped at 30 seconds across all servers, not per server — dsh rows reconnect in the background past the cap, so a slow server delays the boot hook, never the boot.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how config translation, probing and OAuth fit together; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

- **Config here, connections there.** The dsh tree owns every socket, reconnect budget and tool registration; this package owns config translation and the read model. That is why a dead server cannot block a turn and why nothing here duplicates dsh's reconnect policy.
- **Id-keyed, not name-keyed.** Every live map (`needsAuth`, `probeVerdicts`, the mount set) is keyed by the stable `id` so a `PUT` rename disconnects and reconnects the right server instead of orphaning the old row with its tools dangling.
- **Structural, not imported.** `dsh-bridge.ts` declares the plugin service as a structural interface and resolves it through `ctx.get('luckyMcp')`. The backend loads the plugin across a tsx/dist boundary, so importing its class would give two module instances and a broken `instanceof`.
- **The probe stays request-scoped.** One `POST initialize` over bare `fetch` with an `AbortSignal`, no SDK, no transport, no session — a reachability verdict must not cost a resident connection.
- **Credentials resolve at the seams.** The live mount and the `/test` route both go through `oauthAuthorization`, so an authorized server never answers 401 to a probe that assembled its own headers.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Config store (read/migrate/toggle), mount-spec translation, lifecycle, probe-verdict read model |
| [`src/dsh-bridge.ts`](src/dsh-bridge.ts) | `luckyMcp` service resolution and the mount push — every failure logs and returns `undefined` |
| [`src/mcp-auth.tool.ts`](src/mcp-auth.tool.ts) | The `mcp_auth` tool definition: authorize a parked server, name the other parked ones on failure |
| [`src/oauth.ts`](src/oauth.ts) | The `OAuthClientProvider` the SDK's `auth()` drives: discovery, DCR, PKCE, callback server, token exchange, refresh |
| [`src/probe.ts`](src/probe.ts) | One-`initialize` reachability probe with classified failures |

### Config resolution and mounting

`loadManagedServers()` merges both stores into one `id`-keyed map, normalizing legacy entries as it goes (an `enabled: false` on an entry migrates into the top-level `disabled` list with an atomic rewrite; a `command` holding an `http(s)` URL becomes a `url` spec). `toMountSpec()` then produces the dsh shape: `serverName` is the display name sanitized to the `[A-Za-z0-9_-]` charset and cut to 32 characters, an empty result skips the entry with a warning. OAuth entries with no stored token land in `needsAuth` and resolve to `null` — the server is parked, visibly, instead of mounting without credentials.

`refreshMcpServers()` and `connectServer()` re-probe remote entries after the push so the read model stays truthful; `disconnectServer()` drops one row and clears that id's probe verdict and park state.

### OAuth

`oauth.ts` is a port of hermes's `mcp_oauth_manager.py`. Discovery tries RFC 9728 protected-resource metadata and follows `authorization_servers[0]`, falling back to RFC 8414; the SDK's `auth()` drives registration and PKCE, and the provider opens the browser and runs the localhost callback inline rather than through the SDK's two-step `finishAuth`, so `auth()` returns with tokens already saved. Client registration must ride that `auth()` call — calling `redirectToAuthorization` directly skips DCR and dies on "No registered OAuth client".

Four files per server live under `~/.lucky/mcp-tokens/`: the token record (with an absolute `expires_at` derived from `expires_in`), the registered client, the discovery metadata a refresh needs, and the PKCE verifier. `readAccessToken` refreshes an expired token on read, single-flighted per server — providers may rate-limit the grant and can invalidate the whole family when a refresh token is presented twice. A refresh failure answers `undefined` and leaves the stored record in place; the SDK drops it through `invalidateCredentials` once a re-authorization decides it is dead.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the package-level contract is not enough.

- [`plugins/lucky-mcp`](../../../plugins/lucky-mcp/src/index.ts) — the dsh-side `luckyMcp` service: the mount set, the serialized reconcile chain, and the tool-name scan that fills each snapshot.
- [`plugins/lucky-tools/src/mcp.ts`](../../../plugins/lucky-tools/src/mcp.ts) — the `ctx.tools` registration of `mcp_auth`.
- [`@lucky/settings`](../../settings/settings/src/schemas.ts) — `McpServerSpec`, the Zod union this package's specs are validated against.
- [mcp domain README](../README.md) — the family map.
- [`@lucky/registry`](../../registry/registry/src/index.ts) — MCP catalog and registry search, which feed the panel's install flow.
- [Root README](../../../README.md) — how the backend, the desktop client and the dsh host relate.

-----

<a id="model-experience"></a>
## Model Experience

### External MCP tools

#### What the model sees

Each connected server's tools appear as native tools named `mcp__<serverName>__<rawName>`, with the server's own description and input schema. A server with no tools capability connects with an empty set; a parked or disabled server contributes nothing.

#### Token effect

Tool descriptions and input schemas enter every request while the tools are registered. Reconciles and reconnects replace rather than accumulate schemas.

#### KV Cache effect

The tool-definition prefix stays stable while the discovered set and schemas are unchanged; a reconnect that recovers an unchanged list reproduces identical definitions.

### The mcp_auth tool

#### What the model sees

`mcp_auth` takes the server's display name and returns either an authorization confirmation or an error naming the servers currently awaiting auth. It is interactive — it opens a browser and waits for the callback, then reports that the tools arrive on the next turn.

#### Token effect

One tool definition plus its result text.

#### KV Cache effect

Append-only; the definition is fixed for the life of the registration.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what this package cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **OAuth requires an explicit marker** — a remote entry must carry `auth: "oauth"` before the flow can start; an unmarked 401 gets an actionable error instead, because the marker is what parks the entry in the first place.
- **The callback listener is in-process** — restarting lucky while an authorization is in flight closes the port the browser is about to redirect to.
- **Tokens are presented as static headers** — dsh's `mcp-client` carries auth as static request headers, not as an OAuth client, so an access token that expires mid-connection is refreshed only on the next mount path read, never mid-flight.
- **The park has no TTL** — nothing re-probes a parked server, so it stays parked until auth succeeds or the config changes.
- **Probe verdicts are process-local** — the verdict map is in-memory and cleared for stdio and parked entries; a restart re-learns every remote server's state on the next refresh.
- **The probe is one handshake** — it classifies reachability and 401/403, and does not list tools or validate advertised schemas; tool availability is only visible once the dsh row has registered them.
- **`cleanupMcpClients()` is a no-op** — the dsh host's own teardown disposes the plugin rows; the export exists for the HTTP server's SIGINT handler.
- **No lucky-side MCP server** — this is a client only; serving MCP would be a parallel mechanism to dsh's.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. One live tension is that the dsh row's eager `connected` and lucky's probe verdict must be folded into a single honest status; the `toolNames.length > 0` check on both sides is what keeps a stale failure from masking a working server, and any change to the read model has to preserve that. A second is that legacy `mcp.json` shapes (per-entry `enabled`, endpoints in the `command` slot) are still normalized on every load rather than migrated once.

</details>
