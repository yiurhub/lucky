---
description: "The `lucky` launcher: lucky's own launch arguments (service tokens, permission flags) and the command head that delegates dsh's CLI grammar to the configured agent runtime adapter."
kind: "package-reference"
---

# @lucky/boot-cli

English | [中文](README.zh.md)

## Summary

Use this package to parse one `lucky` invocation and dispatch its dsh side. `parseLaunchArgs(argv)` owns only what is lucky's own: the `serve` / `web` service tokens and the Claude-Code-parity permission flags mapped onto dsh's `DSH_PERMISSION_MODE` switch. `runHead(argv)` hands every other invocation to the configured agent runtime adapter; the dsh adapter calls dsh's own CLI launcher (`runCli`, the module behind the `dsh` bin) with lucky's application-owned profile supplied through dsh's `runProfile` options, so the launcher grammar, validation and profile-boot stay dsh's. No lucky service boots on the head path — the composed profile tree owns the process.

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

The process entry (`apps/cli/src/bin.ts`) handles the `desktop` dev token first, then calls `parseLaunchArgs(process.argv.slice(2))`: a warning is printed, the mapped permission preset is written to `DSH_PERMISSION_MODE`, and the resolved surface decides between lucky's `serve()` and `runHead(launch.argv)`.

### When to choose it

Use `parseLaunchArgs` when you need lucky's own launch decision without booting anything. Use `runHead` when the invocation is a dsh launcher one — `plugin`, `--profile`, `<profile>`, `--patch`, `--dump-config`, `--dump-config-schema`, `--from-default-profile` — or when a script needs the same grammar. Do not reach for it on the serve path: a profile boot and a lucky service boot are two different processes, and nothing in this package initialises config or starts the host.

### What boot-cli gives you

- **`parseLaunchArgs(argv)`** — returns `LaunchArgs`: `surface` (`'serve' | 'web' | 'head'`), `noOpen`, `argv` (permission flag pair stripped), `permissionMode` (`null` or a dsh preset name) and an optional `warning`.
- **Permission flags** — `--dangerously-skip-permissions` (wins over the other flag) and `--permission-mode <value>` map onto dsh's presets: `default` → `workspace-write`, `bypassPermissions` / `bypass-permissions` → `danger-full-access`, `acceptEdits` / `plan` → `workspace-write` with a warning (dsh has no matching preset), anything else → no mode with a warning.
- **Service tokens** — no arguments or `serve` select the provider server; `web` selects the web head (with `--no-open` honored); every other first token selects the command head.
- **`runHead(argv)`** — resolves the configured agent runtime adapter (`@lucky/agent-runtime`'s `runAgentCliHead`) and hands it the remaining arguments verbatim.
- **The dsh launcher grammar** (owned by dsh's own CLI):
  - `lucky --profile <name> [--patch <path>…] [args…]` — boot a profile, applying each `--patch` overlay after the profile's own layer; a bare first token (`lucky headless "run the tests"`) is dsh's shorthand for `--profile <name>`.
  - `lucky --from-default-profile <template>` — reset that profile from a shipped template before booting (dsh's `initializeProfileFromDefault`).
  - `lucky --dump-config` / `--dump-default-config` / `--dump-config-schema` — print the composed tree (with or without the user layer and `--patch` overlays) or its declared schema and exit without booting.
  - `lucky plugin --profile <name> <pnpm args…>` — dsh's plugin manager forwards to pnpm inside the profile directory.
  - `lucky -V` / `--version` prints lucky's own package version; `lucky -h` / `--help` is dsh's launcher help, and `lucky --profile web -h` reaches the booted web app's help because everything after the launcher flags belongs to the app.

Launcher flags come first and end at the first token dsh's parser does not recognise, so `lucky --profile web --resume abc` boots the `web` profile with `--resume abc`. `--patch` is repeatable and deliberately not variadic — a variadic flag would swallow the inner arguments.

### Observable success and failures

A profile boot resolves against lucky's own package as the install anchor, so rows inserted by `@lucky/dsh-bundle` resolve from lucky's closure; it leaves the process alive for as long as the mounted tree holds handles. One-shot verbs (`plugin`, dumps, help, parse errors) return with dsh's exit code and get a bounded drain window so a lingering log handle cannot hold the CLI open. A startup failure dsh classifies as `StartupError` is reported by dsh's own startup diagnostics and exits 1; any other failure propagates to the entry, which logs `[lucky] head failed: …` and exits 1.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Three thin layers, each owning one seam. `args.ts` decides only lucky's own launch flags and surface token. `head.ts` resolves the configured engine adapter (the engine-neutral CLI-head contract in `@lucky/agent-runtime`). The dsh adapter (`@lucky/dsh-core/cli-head.js`) calls dsh's exported `runCli` from `@deepseek-ai/dsh/lib/bin.js`; before the call it scans just the launcher flag region for the profile name and `--from-default-profile` template and passes a lazy `resolvedProfile` through `runCli`'s options, which dsh forwards to `runProfile`. The lazy getter loads `loadProfile('lucky', name, appPackageJson())` only when a profile boot actually runs, so one-shot verbs never touch the profile store.

### Source map

| File | Role |
|---|---|
| [`src/args.ts`](src/args.ts) | Lucky's launch arguments: permission flag mapping, service token selection, head-argument stripping |
| [`src/head.ts`](src/head.ts) | Resolves the configured agent runtime's CLI head and forwards the arguments |
| [`tests/args.spec.ts`](tests/args.spec.ts) | Vitest self-check for the launch-argument grammar |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [boot/ domain README](../README.md) — the family, and how this path differs from lucky's own service boot.
- [@lucky/bootstrap](../bootstrap/README.md) — the serve-path init this path deliberately skips.
- [@lucky/dsh-core](../../dsh/core/README.md) — the dsh adapter: `runCli` invocation and the application-owned profile resolution.
- [lucky-bundle patch manifest](../../../plugins/lucky-bundle/cordis.patch.yml) — the composition rows lucky contributes as a dsh bundle.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. The booted profile's own app plugins own whatever the model sees.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Profile-anchor scan** — `@lucky/dsh-core`'s `launcherProfile` mirrors only the launcher flag boundary to find the profile name and reset template; dsh's `runCli` still validates and parses every flag, and a mismatch only affects which anchor the profile loads from.
- **Resolved-profile pass-through** — the lucky anchor reaches `runProfile` through `runCli`'s options spread (dsh forwards everything except `manageDesktopProfile`); a dsh release that stops forwarding extra options would boot with dsh's own anchor.
- **dsh owns the head** — help text and parse diagnostics are dsh's; `lucky --profile desktop` is rejected by dsh's own CLI rule because the desktop profile is managed by the Electron application.
- **No `--port`** — the profile's own default applies; a caller that needs a specific port passes it as an inner argument for the app plugin to parse.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`runCli` is imported from `@deepseek-ai/dsh/lib/bin.js` (dsh's exports map exposes `./lib/*`); its types come from the ambient `dsh-bin.d.mts` beside `cli-head.ts`, included by the host tsconfigs. When dsh publishes a typed launcher subpath, switch to it and delete that declaration. The useful check on a dsh bump is that `runCli` still spreads extra option keys into `runProfile` and that the launcher's flag boundary still matches `launcherProfile`.

</details>
