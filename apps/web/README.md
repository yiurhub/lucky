# Lucky Web

English | [中文](README.zh.md)

The web application: one vite build over `packages/client/*`, served by the backend at `http://127.0.0.1:5173` — the port this app's dev server has always used, now the web head's too, with `/api` on the same origin. `lucky web` boots that backend, prints the URL, and hands it to the default browser — no Electron involved. The desktop shell serves this same `dist/` over its own `lucky-app://` scheme, so the two hosts run one document.

The app is one shared `index.html` entry that boots a cordis Context and resolves the window from the plugin registry: the pet, `console`, `agents`, `flyout`, `ask`, `approval` and `bubbles` windows are built-in plugin packages under `packages/client/ui-window-*`, the console pages are `packages/client/ui-settings-*` plugins, and the vite build composes every package that declares `lucky.client` into a virtual roster. An unknown `?window=` is an installed lucky-agent plugin's window, and installed plugins load from the active lucky profile (`$DSH_HOME/profiles/web` or `$DSH_HOME/profiles/desktop`). `ask.html` and `approval.html` are dedicated lightweight entries so those popups skip the shared chunk. Heavy vendors (pixi, CodeMirror, charts, shiki) are split into per-window chunks, so a window downloads only what it imports.

## Develop

```bash
pnpm dev                              # server + watch builds (this app and every lib) + desktop shell
pnpm dev:web                          # watch-build this app and every lib (no server)
pnpm web                              # from the repo root: build this app, then serve it
pnpm --filter @lucky/web build        # one build, no launch
```

There is no dev server: `lucky web` and the desktop shell serve the **built** tree, the way dsh's `apps/web` runs. Edits are rebuilt by the watch builds (`vite build --watch` for this app, `scripts/build-plugins.mjs --watch` for the libs); the backend's client-artifact watch stat-polls each installed plugin bundle and this app's `dist/index.html` and announces dsh-shaped `plugins:rebuilt` frames, so a window swaps the one rebuilt plugin entry or reloads onto the new document build. A standalone `vite` serve is rejected (`rejectStandaloneServe`) for the same reason dsh rejects it: a bare dev server has no `/api` and no host serving the document.

## Layout

`src/` is the application's own tree, and it holds only what exactly the app owns: `main.tsx` (the kernel boot and window resolution), `entries/` (the two MPA entries), the global `style.css`, and the ambient declarations (`env.d.ts`, `virtual.d.ts`). Everything a window needs lives in `packages/client/*` — including every window and console page, which ship as client plugin packages. The `@web/*` alias points at `src/`; nothing else reaches into this tree.

## Talking to the backend

The page and `/api/*` share an origin, so the API clients under `@lucky/client-runtime/apis/*` need no host configuration — the Remote client (`remote/index.js`) mounts dsh's Client Remote stack on the first host call and speaks the provider-layer method RPC (`POST /api/<namespace>/<method>`) against the page's own origin, and `getBackendUrl()` answers with the page's own origin or the desktop shell's `apiBaseUrl` when one wraps the document. Every data surface (personas, models, sessions, providers, skills, MCP, tools, usage, TTS engines) goes through the provider-layer RPC, pushed frames arrive on the `/ws` WebSocket, and static/media bytes load from the media routes; `window.lucky` carries only what a shell can do (window control, native dialogs, the local recognizer, the bubble overlay), and `@lucky/client-runtime/host.js` resolves it once so the UI can tell whether it is there.

Client preferences — how the pet speaks (whether it speaks, how fast, how loud), the voice-input configuration, the chat input's idle delay — live in this origin's storage (`@lucky/client-runtime/stores/client-settings.ts`), which is why a browser tab and a desktop window each keep their own. Which engine speaks and with which voice is not a preference: that is backend config. The session a window follows is not one either — it is the backend's active-session flag.

## Dev Note

The shape is dsh's `apps/web`: a vite application whose `dist/` the host serves, with the desktop shell wrapping the same build rather than owning one. What differs is where the sources sit — dsh keeps a `packages/client/web` shell library beside the `apps/web` entry, while Lucky's window shells live in this app's `src/` because nothing else consumes them.
