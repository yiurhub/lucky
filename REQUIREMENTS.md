# Lucky requirements tracker

Status legend: `[x]` complete, `[~]` partially implemented, `[ ]` not started.

## 1. Desktop shell / IPC
- [x] Remove chat mirror IPC (`chat:forward-chunk`, `chat:mirror-chunk`, `feedMirrorEvent`).
- [x] Move Live2D dispatch/model-info off shell IPC to `POST /api/v1/live2d/dispatch` + backend bus.
- [~] Remaining shell relays are OS-window UI only: approval/ask popups, bubble overlay, flyout resize, tray/window controls, offline voice, global hotkeys. Business logic still needs an audit before calling this fully closed.

## 2. Pages / visual
- [x] Memory page: L1/L2/L3 tabs, neutral system-token graph, readable index, search, retry, L1 focus labels.
- [x] About/Memory spacing, Personas tag row, TTS icon-only switch, Tools 2px grid, Sessions dead ribbon, Backend long-pill overflow.
- [x] Skill toggle no scrollbar flash; persona Live2D preview fills below the window titlebar; the persona hero clamps a long prompt behind one expand action; the stage loads the persona-bound `live2d_model` instead of the persona id.
- [x] Console side nav: square 40×40 tile for hover/active; the profile row no longer paints a full-width selected capsule.
- [x] Tools page (Skills/MCP/Tools): plugin-manager-style install search, a separate installed-list search, tab/icon spacing, header action order.
- [x] Effort control: dsh-style segmented stops with animejs selection pop + label transition; the per-pixel field is gone.
- [ ] Remaining page-by-page “younger” polish is not being invented without a concrete page/issue.

## 3. Performance
- [x] Session light listing is warmed before the stats sweep; first `/sessions?stats=0` after boot measured 9ms (warm 30–50ms).
- [x] Sessions light list, active-first stats, bind warm, stats/views in-flight dedupe; the agents list now registers missing sessions from the light header list and skips transcript reads for titled rows.
- [x] Providers usage lazy-on-visibility with 2-concurrency cap; model list capped with expand.
- [x] Memory large-graph layout no force first paint; Live2D core/PIXI preload + model memo/cache.
- [x] Effort canvas pauses when hidden/backgrounded.

## 4. Naming / comments / interfaces
- [x] Generic names normalized (`__ModuleLoader__`, `ToolDecl`, `PluginModule`, `getPluginContext`, `ScopedLogger`, `McpMountFace`, update executor, etc.).
- [ ] Continue removing invented names and stale comments when touching files; external seams follow dsh/Cordis names.
- [x] Node engine policy follows dsh: `^24.22.3 || >=26.13.1`; bundled runtime 24.22.3.

## 5. npm installation
- [ ] `npm install -g lucky` is blocked by the published `lucky` name being owned by another project; `@lucky/web` packs cleanly, but the server still relies on the workspace closure.
- [ ] Decide between publishing the full `@lucky/*` closure or producing a self-contained server bundle; then add release metadata/scripts and verify a clean install.

## 6. Installers (Windows/macOS/Linux, dsh style)
- [x] Windows remote/local page exists (`apps/desktop/scripts/installer.nsh`); remote requires `http(s)://`, writes `~/.lucky/remote.*`, deletes local backend/runtime after install, and preserves remote mode across updates.
- [x] Port dsh's native NSIS UI (theme/pages/assets/locales/window-frame) and keep the remote/local install choice; Lucky brand assets replace the dsh mark.
- [x] macOS/Linux: `LUCKY_DESKTOP_REMOTE_BASE_URL` builds a shell-only artifact (`-remote` suffix, `remote.json`, no backend/runtime). Presentation remains Electron-builder native on those platforms.
- [x] macOS/Linux remote builds ship a shell-only payload; Windows keeps the interactive choice over one full payload.

## 7. Cordis plugin shape
- [x] Windows/pages are client plugins; built-in plugin roster is generated; installed plugins hot-load.
- [~] Continue enforcing “everything is a plugin” when adding new surfaces; no parallel registries.

## 8. Desktop as a shell + remote mode
- [x] `remoteBaseUrl` in desktop settings; shell sets `apiBaseUrl` to it, loads every window from the remote origin, and skips spawning the local backend.
- [x] Installer remote page requires a server address and stores it in `~/.lucky/remote.json` / `remote.mode`.
- [~] Home shows the remote origin when set; a browser can store it in local storage and API requests follow it. Remote window reload still requires a desktop restart.
- [~] Health failure UX: the settings window now shows an offline banner with the current address, retry and a link to connection settings. Remote authentication failures still surface through the same probe without a dedicated sign-in flow.

## 9. Memory system
- [x] L1/L2/L3 projection (`packages/memory/memory/src/layers.ts`) and `/api/v1/memory/search`.
- [x] `memory_search` agent tool over L1 atoms/L2 scenes/L3 USER profile with traceable source/scene.
- [x] Memory page search uses `/api/v1/memory/search` and renders ranked L1/L2/L3 hits; graph-node filtering still drives canvas highlights.
- [x] Memory page redesign, real layered graph, search, retry, animation, index.
- [x] LLM consolidation: the memory page calls the configured dsh model to produce L2 scene summaries and L3 profile lines; results live in `distilled.json` beside the source notes and the layer projection merges them. Manual only, not a scheduled job.

## 10. Gateway upgrade (same direction as memory)
- [x] L1 logs / L2 instances / L3 service search API and page search box.
- [x] Tools source/install management: one source list with row-level BUILTIN/CUSTOM tags and the add action in the list header; the adapter list is the backend's live catalog (plugin-registered adapters included), a custom adapter ID field is available, and unknown adapters fail loud instead of falling back to skills.sh.
- [~] Gateway/config/permissions/about headers share the 16px head rhythm, actions stay on the title row, refresh buttons are icon-only ghost; gateway tabs keep their original switch.

## 11. Version / repository
- [x] App packages bumped to `1.0.0`.
- [x] Remote set to `https://github.com/yiurhub/lucky.git`; branch `master` pushed to origin.


## 12. dsh upgrade blocker
- [x] dsh upgraded to 0.2.2-rc.5 (catalog + plugin peers); clean node_modules reinstall was required to clear the pacquet staging swap. MCP client config gained `closeTimeoutMs`/`expandTemplates`; the theme token reader accepts the bundle’s template-literal sheets.
