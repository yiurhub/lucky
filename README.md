# Lucky

A Live2D desktop pet with a local agent behind it.

`apps/desktop` is an Electron client — the pet window, the settings console, and the ask/approval popups. It talks
over HTTP to `apps/server`, a local backend that owns the agent, the tool catalog, the model providers, the
knowledge base, memory notes, skills, TTS and the messaging gateway. The agent runtime is `deepseek-harness`
(`dsh`) — Lucky is a dsh extension, not a separate agent framework: it adds support plugins on top of dsh's own
seams and ships no loop, no model call path and no profile layer of its own.

## Requirements

- Windows (the backend assumes it in several places: console code page, Git Bash for the model unzip, CRLF-safe
  editing)
- Node `^22.19.0 || >=24.0.0`
- pnpm

## Quick start

```bash
pnpm install
pnpm dev     # backend on :14521 + the Live2D client
```

The first run seeds a complete `~/.lucky/config.json` and the default persona. No model is configured yet — pick a
provider and model in the settings console (or per session).

## Layout

```
apps/server/    backend: agent + HTTP API (package "lucky")
apps/desktop/   Live2D Electron client (package "lucky-live2d")
plugins/        lucky-* dsh plugin packages (@lucky/*)
scripts/        lucky.mjs (the global `lucky` bin), build-plugins.mjs
```

## Commands

```bash
pnpm dev             # server + desktop
pnpm serve           # backend only
pnpm desktop         # Live2D client only
pnpm check           # typecheck + lint (the static gates; there is no test runner)
pnpm build           # server dist + plugin libs + desktop out/
pnpm dist            # build + stage the runtime trees + Windows NSIS installer
```

The `lucky` command doubles as the `dsh` command head: `lucky serve` runs the backend, any other invocation
(`web`, `plugin`, `--profile`, `--patch`, `--dump-config`) boots the underlying dsh profile with Lucky's
composition patch applied.

## Configuration

Everything user-facing lives in `~/.lucky/` — `config.json` for models, providers, TTS and the per-session persona
bindings; `permissions.json` for the approval rules; `mcp.json` for external MCP servers; plus the knowledge base,
memory notes, skills and agents. Session logs and the dsh storage domains live under `$DSH_HOME`.

The HTTP API is documented in-process: `http://localhost:14521/docs`.
