---
description: "Lucky's dsh composition bundle — the official --patch overlay that mounts lucky's host services, built-in provider plugins, prompt sections, seams, tools, commands and the session bridge, plus the ACP subagent providers."
kind: "package-reference"
---

# @lucky/dsh-bundle

English | [中文](README.zh.md)

## Summary

`@lucky/dsh-bundle` ships no code. It is the package that owns `cordis.patch.yml`, the file holding lucky's entire dsh composition surface: one replacement row for the web runtime and one insert list of the rows lucky adds on top of dsh's own. Mounting a row is what makes a plugin live — the loop, the permission presets and the sessions/filesystem stack stay dsh-native and are not touched here, and every lucky row is an addition beside them. Two things read the file: dsh's own bundle discovery, when a profile's `dsh.profile.bundles` lists this package and the manifest's `dsh.bundle` key names the patch; and lucky's embedded host, which boots the `web` profile with the file as an official `--patch` overlay, because lucky contributes no profile layer on disk.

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

There is nothing to import and nothing to configure: the package's whole surface is the patch file its manifest points at.

```json
"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
```

### When to choose it

Add the package to a profile whenever that profile should run lucky's dsh surface — the tools and prompt sections the backend's routes and the console expect to find. A profile that does not list it boots plain dsh: no lucky rows, no lucky prompt sections, no gateway, no bridge. The bundle is the only switch; there is no per-row enable flag, and a row lucky mounts always mounts.

### The rows

| Row id | Package | Surface it opens |
|---|---|---|
| `lucky-host` | `@lucky/plugin-host` | lucky's host services directly on `ctx` (`ctx.tray`, `ctx.personas`, `ctx.adapters`, `ctx.luckyConfig`) plus the lucky-bus event bridge for lucky-agent plugin rows, and the plugin-manager event relay |
| `lucky-cc-switch` | `@lucky/cc-switch` | The built-in provider source: presets, model catalog, icons and native usage queries from the local cc-switch app |
| `lucky-tts` | `@lucky/tts` | The `tts` Cordis service (`ctx.tts`) |
| `lucky-tts-default` | `@lucky/tts-default` | The Edge and generic HTTP TTS channels and the built-in `edge` voice table |
| `lucky-stt` | `@lucky/stt` | The `stt` Cordis service (`ctx.stt`) |
| `lucky-stt-default` | `@lucky/stt-default` | The offline sherpa-onnx recognizer and its model catalog |
| `lucky-tools` | `@lucky/dsh-tools` | Lucky's builtin tools, registered into `ctx.tools` |
| `lucky-permissions` | `@lucky/dsh-permissions` | The permission rule gate on dsh's approval waterfall and the `ctx.permissions` preset seam |
| `lucky-knowledge` | `@lucky/dsh-knowledge` | The knowledge base (facts and doc listing) as a system-prompt section |
| `lucky-persona` | `@lucky/dsh-persona` | The session's character card as a prompt section, re-assembled every turn |
| `lucky-mcp` | `@lucky/dsh-mcp` | Publishes dsh's own `mcp-manager` fleet as the engine-neutral `ctx.mcp` seam |
| `lucky-sessions` | `@lucky/dsh-sessions` | Publishes the dsh session-log facade as `ctx.sessionConsole` |
| `lucky-theme` | `@lucky/dsh-theme` | Publishes dsh's `ui-theme` setting as `ctx.themeSync` |
| `lucky-locale` | `@lucky/dsh-locale` | Publishes dsh's `locale` setting as `ctx.localeSync` |
| `lucky-remote-url` | `@lucky/dsh-remote-url` | Publishes dsh's tokened entry URL and browser-session auth as `ctx.remoteUrl` |
| `lucky-providers` | `@lucky/dsh-providers` | Publishes dsh's model profiles, credential store and llm routes as `ctx.providers` |
| `lucky-memory` | `@lucky/dsh-memory` | The notes layer (`MEMORY.md` / `USER.md`) as a prompt section plus the `memory` tool |
| `lucky-skill` | `@lucky/dsh-skill` | The skill catalog mounted on dsh's own filesystem skill provider, plus `ctx.skillStore` |
| `lucky-gateway` | `@lucky/dsh-gateway` | The messaging gateway engine, the `gateway` ctx service and the approval/question park relay |
| `lucky-commands` | `@lucky/dsh-commands` | Lucky's slash commands on dsh's `ctx.commands` registry (`/voice` today) |
| `lucky-bridge` | `@lucky/dsh-bridge` | The session-navigation bridge to the dsh web client |
| `subagent-claude` / `subagent-codex` | `@deepseek-ai/dsh-subagent-acp` | External CLI agents as subagent backends (`claude --acp`, `codex acp`, `permission: allow`) |

### The web-runtime row

The one row that is not an insert addresses a row dsh-web-app already declared:

```yaml
- id: web-runtime
  config:
    publicUrl: !!js ctx.webStartup.publicUrl
    openBrowser: false
    printUrl: true
    surfaceContext: true
```

A row-addressing patch **replaces the whole config object** — there is no key merge — so dsh-web-app's own `web-runtime` keys are restated here verbatim; a key left out would be a key lost. `publicUrl` flows through the same `!!js` binding dsh's own row uses, so the public URL keeps coming from `ctx.webStartup.publicUrl`. The trusted-host list is no longer a `web-runtime` key — dsh's connection row reads `ctx.webStartup` directly — so the patch does not restate it. `openBrowser: false` is the embedder's stance: lucky runs the host in-process and the Electron frontend is the surface, so no default browser is handed off. `printUrl: true` keeps dsh's upstream URL line, so a browser session can still do the official token exchange — browser auth has no disable seam, and the token is what fences loopback against DNS-rebinding pages. `surfaceContext` keeps its upstream value.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the file reaches a boot; the rows themselves are covered in [Use this package](#use-this-package).

### Design concept

- **A bundle, not a profile layer.** Lucky mounts its rows through dsh's official overlay mechanism instead of writing into the user's profile, so the user's own `cordis.patch.yml` layer is never touched by lucky code, and uninstalling is removing a bundle from a list.
- **One file is the whole map.** Because the rows live in one manifest, the set of things lucky adds to dsh is readable in one place rather than assembled from code paths at boot.
- **Replacement is the hazard, restatement is the discipline.** A row-addressing patch replaces; that is why the file restates a row's full config and why its own header says so out loud.

### Source map

| File | Role |
|---|---|
| [`cordis.patch.yml`](cordis.patch.yml) | The composition rows: the `web-runtime` replacement and the `insert:` list of lucky rows plus the two ACP providers |
| [`package.json`](package.json) | The manifest: `dsh.bundle.patch` points at the file, `files` ships it, and there is no `src/` or `exports` entry, so the package builds nothing |

### How the file is found

**By dsh's bundle discovery.** A profile whose `dsh.profile.bundles` lists this bundle gets the patch as a layer in the profile's own stack: dsh's app-boot reads `dsh.bundle.patch` from the package manifest and joins it. Installing the package into a profile is how it lands in that list — the launcher's plugin command reconciles the list against the profile's dependencies, and every dependency whose manifest declares `dsh.bundle` joins the layer stack. A package named as a layer without that declaration fails loud.

**By the embedded host.** `packages/dsh/core/src/host.ts` boots the `web` profile with `patchFiles: [luckyBundlePatch()]`, and locates the file by walking up to four directories from the app package manifest for `plugins/lucky-bundle/cordis.patch.yml` — the workspace root in development, the app's own directory in a packaged backend. Lucky is reached only through the dispatcher's code, so it cannot put a layer in the profile on disk; the overlay is the equivalent.

**By the packaged build.** The packaging script copies the file to `backend/plugins/lucky-bundle/cordis.patch.yml`, and its verification reads every `name:` row out of the overlay and fails the build if the staged backend cannot resolve that package — a row whose plugin the deploy dropped is a dead dsh boot otherwise.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the bundle-level contract is not enough:

- [`cordis.patch.yml`](cordis.patch.yml) — the rows themselves, each with its own comment.
- [`packages/dsh/core/src/host.ts`](../../packages/dsh/core/src/host.ts) — the embedded host that boots the `web` profile with this file as its overlay.
- [`packages/boot/cli/src/head.ts`](../../packages/boot/cli/src/head.ts) — the `lucky` command head: it hands `runProfile` the `--patch` paths the launcher collected.
- [`plugins/lucky-gateway`](../lucky-gateway/README.md) — a representative row's package.
- [`CLAUDE.md`](../../CLAUDE.md) — the monorepo map and the packaging pipeline the row list is verified against.

-----

<a id="model-experience"></a>
## Model Experience

None from this package — a patch file composes plugins, and contributes no prompt text, no tools and no tokens of its own. Whatever a mounted row adds to a prompt or to `ctx.tools` belongs to that row's plugin, not here.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits describe what the bundle cannot do today and when it needs operational care. They are current constraints, not a task backlog.

- **Rows are all-or-nothing** — there is no per-row switch and no conditional row: a profile that mounts the bundle gets every row, and what a plugin does with no configuration is that plugin's own business (the gateway connects nothing without its config file, the MCP plugin mounts nothing for an empty server set).
- **The patch is applied at boot, not live** — a changed row takes effect on the next host boot; the host's restart entry is what re-reads it.
- **Nothing statically checks the file** — the package has no code and no build, so a mistyped package name or id surfaces at boot (dsh refuses a layer it cannot resolve) or in the packaging verification, not in `typecheck` or `lint`.
- **The `web-runtime` restatement can go stale** — if dsh-web-app's own `web-runtime` config gains a key, this file must be updated with it, since the replacement carries no merge.
- **The ACP rows need their CLIs on PATH** — `subagent-claude` and `subagent-codex` name `claude --acp` and `codex acp`; a machine without them has the two provider rows configured and unusable.
- **The bundle cannot remove a dsh row** — it inserts rows and replaces the web runtime's config; anything dsh's own bundles mount stays mounted.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. When adding a row, three things have to agree: the package name here, the plugin package's own `name` export (dsh loads a plugin by the name it declares), and the app package's dependency list, which is what puts the plugin into the deployed closure the packager checks. The row ids are also addresses — another overlay can address a row by id, so an id here is a contract with any patch layered on top of lucky's, not a local label. The file's own header carries the reasoning for the `web-runtime` values and must be updated with them when dsh's row changes.

</details>
