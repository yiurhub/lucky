---
description: "The `lucky` command head: the dsh bin's launcher grammar (profile boot, plugin management, config dumps) re-hosted under lucky's name, for anyone replacing or scripting the `dsh` binary."
kind: "package-reference"
---

# @lucky/boot-cli

English | [中文](README.zh.md)

## Summary

Use this package when `lucky` must stand in for the `dsh` binary: boot the web profile, manage a profile's plugins, or print a composed profile tree. `runHead(argv)` parses the launcher's own flags and then hands everything after them to the booted tree verbatim, where the profile's app plugins parse their own flag families and print their own help. It boots no lucky service — no config, no HTTP API, no agent — because on this path the profile's composed tree owns the process. The launcher modules themselves are not importable (dsh's bin bundles them into hash-named lib chunks), so this package globs those chunks and loads the one exporting the name it needs, behind one entry.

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

`runHead(argv)` is the whole surface. The process dispatcher in `apps/server/src/index.ts` strips the permission flag pair, and if what remains is neither empty nor one of its own service tokens (`serve`, `web`), passes it here.

### When to choose it

Use it when the invocation is a dsh launcher one — `web`, `plugin`, `--profile`, `--patch`, `--dump-config` — or when a script needs the same grammar. Do not reach for it on the serve path: a profile boot and a lucky service boot are two different processes, and nothing in this package initialises config or starts the host.

### What boot-cli gives you

- **`runHead(argv)`** — resolves one invocation and dispatches it. Help, version and parse errors exit inside the parser; a profile boot owns the process lifetime.
- **`parseLuckyArgs(argv)`** — the grammar on its own, returning `LuckyInvocation` (`{ mode: 'profile' | 'plugin' | 'dump-config', … }`) for callers that want to inspect rather than run.
- **The launcher grammar** as the dsh bin defines it:
  - `lucky --profile <name> [--patch <path>…] [args…]` — boot a profile, applying each `--patch` overlay after the profile's own layer.
  - `lucky web […]` — a hardcoded alias for `--profile web`, with its own `--patch` / `--dump-config` pair. The process entry shadows this token (it means lucky's own web head there), so the alias is reachable only through `parseLuckyArgs`.
  - `lucky --dump-config` / `--dump-default-config` — print the composed tree (with or without the user layer and `--patch` overlays) and exit without booting. Mutually exclusive, and neither takes app arguments.
  - `lucky plugin --profile <name> <pnpm args…>` — forward to pnpm inside the profile directory.

Launcher flags come first and end at the first token the parser does not recognise, so `lucky --profile tui --resume abc` boots the `tui` profile with `--resume abc` and `lucky --profile web -h` prints the web app's help. `--patch` is repeatable and deliberately not variadic — a variadic flag would swallow the inner arguments.

### Observable success and failures

A profile boot resolves once `runProfile` returns, having healed lucky's own package closure into the shared profile fallback first, so overlay rows resolving `@lucky/*` find them. A missing launcher chunk throws `dsh <exportName> module not found in @deepseek-ai/dsh/lib` rather than silently booting nothing. The dumps take no app arguments and refuse them by name; `--dump-default-config` with a `--patch` is rejected; a missing `--profile` name is an error, and a bare `lucky -h` prints the launcher's own help because the booted app owns `-h` everywhere else.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Design concept

Two modules, and the split follows the seam: `args.ts` owns what the launcher decides, `head.ts` owns how it runs. The parser is a source-level port of dsh's launcher parser rather than an import, because dsh bundles that into its bin chunk; keeping the flag semantics identical is the point, so that a user's existing `dsh` invocation is the same string under `lucky`.

The chunk loader is the other half of the same problem. dsh ships `runProfile`, `runPlugin` and `runDumpConfig` in hash-named lib files with no exports-map subpath and no stable names, so the loader lists `@deepseek-ai/dsh/lib`, filters by filename pattern, and reads each candidate until it finds the one whose text contains the export it needs.

### Source map

| File | Role |
|---|---|
| [`src/args.ts`](src/args.ts) | The commander grammar: profile boot, the `web` alias, both config dumps, `plugin`, and the inner-argument boundary |
| [`src/head.ts`](src/head.ts) | The dispatch: chunk discovery (`loadChunk`), closure heal, and the three launcher calls |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [boot/ domain README](../README.md) — the family, and how this path differs from lucky's own service boot.
- [@lucky/bootstrap](../bootstrap/README.md) — the serve-path init this path deliberately skips.
- [@lucky/dsh-core](../../dsh/core/README.md) — the embedded host, which loads the same `runProfile` chunk for the profile it boots.
- [lucky-bundle patch manifest](../../../plugins/lucky-bundle/cordis.patch.yml) — the composition rows lucky contributes as a `--patch` overlay.

-----

<a id="model-experience"></a>
## Model Experience

None — no prompt surface. The booted profile's own app plugins own whatever the model sees.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The grammar is a copy** — dsh's launcher parser has no importable module, so this is a port that must be re-read when the upstream grammar changes; the flag semantics are the contract, not the code.
- **Chunk discovery is textual** — `loadChunk` finds a launcher module by reading files in `@deepseek-ai/dsh/lib` for an `export { name }` line and filtering on a filename pattern; a dsh release that renames the chunks or changes how the export is emitted fails at boot with `… module not found`.
- **Only three launcher verbs exist** — `runProfile`, `runPlugin`, `runDumpConfig`. Anything else dsh's bin does has no counterpart here.
- **No `--port`** — the profile's own default applies; a caller that needs a specific port passes it as an inner argument for the app plugin to parse.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The copy-not-import decision is the one worth revisiting on a dsh bump: if upstream ever publishes the launcher parser, deleting `args.ts` in favour of it removes the whole drift risk. Until then, the useful check when something breaks is to diff this parser's flag list against the installed dsh bin chunk.

</details>
