# 插件管理器 API

后端 provider 层 RPC。控制台的插件页直接渲染 dsh 自己的插件管理界面（`@deepseek-ai/dsh-client-ui-plugin-manager` 的 `PluginManagerPage`），它通过下面这组方法调用 lucky 的后端；数据与动作都委托给 dsh 的 `PluginManager`，lucky 只提供自己的插件清单与 npm 关键词搜索。

所有方法共用 `POST /api/<namespace>/<method>`（dsh 的 Typert wire 信封：请求体 `{ rpcId, payload: { args: { input } } }`，应答 `{ type: "server-response", rpcId, result: { ok, value | error } }`）。下面写作 `plugins.list` 等形式，即该方法的 `input`。

## lucky 自有：清单与搜索

`plugins.list`（`input: {}`）

```json
{
  "plugins": [{ "id": "...", "version": "...", "spec": "...", "dir": "...", "file": "...", "hostEntry": "...", "bundlePatches": [], "enabled": true }],
  "root": "C:/Users/.../.dsh/profiles/web",
  "builtins": [{ "id": "@lucky/cc-switch", "version": "1.0.0", "description": "..." }]
}
```

`plugins` 是当前 profile 里的 lucky 插件（按 lucky 声明面识别：`lucky.client.platform = "web"` 且导出 `./client`、Node host 入口、或 `dsh.bundle.patch`）；`builtins` 是 lucky 内置插件（服务端 `@lucky/plugin-host` 挂载的行；控制台再并上 web 构建内置的客户端插件）。`lucky-agent` 关键词只用于 npm 搜索。

`plugins.search` `{ "q": "..." }`

只返回 npm 上带 `lucky-agent` 关键字的包；不会安装。控制台把它放在 dsh 插件页“添加插件”菜单的 `plugins.add.actions` 槽里，选中条目后交给 dsh 的安装弹窗。

## dsh PluginManager 直通

`pluginManager.*` 与 dsh Web 客户端的 `pluginManager` Remote 同名同形，逐方法委托给 dsh 的 `PluginManager` 服务：

| 方法 | `input` | 返回（dsh 类型） |
|---|---|---|
| `pluginManager.listBundles` | `{ names?: string[] }` | `BundleInfo[]`，按 `plugins.list` 的 lucky 插件过滤 |
| `pluginManager.listPlugins` | `{}` | `PluginInfo[]`（Loader 当前条目） |
| `pluginManager.inspect` | `{ spec, options?: { registry? } }` | `PluginSpecInspection`（`accepted` / `refused`） |
| `pluginManager.installBundle` | `{ spec, options?: InstallBundleOptions }` | `ChangeResult`（含 `pendingBuilds`、`registries`、`bundle`、`version`） |
| `pluginManager.cancelInstall` | `{ requestId }` | `PluginInstallCancellation` |
| `pluginManager.waitForInstall` | `{ requestId }` | `ChangeResult \| null` |
| `pluginManager.setBundleEnabled` | `{ name, enabled }` | `ChangeResult` |
| `pluginManager.setPluginEnabled` | `{ id, enabled }` | `ChangeResult` |
| `pluginManager.removeBundle` | `{ name }` | `ChangeResult` |
| `pluginManager.listVersions` | `{ name, options?: { registry? } }` | `PluginVersionList` |
| `pluginManager.updateBundle` | `{ name, version, options?: UpdateBundleOptions }` | `PluginUpdateResult` |
| `pluginManager.registries` | `{}` | `PluginRegistries` |
| `pluginManager.readBundleDetail` | `{ name, language, options? }` | `BundleDetail` |

支持的安装 spec 由 dsh 的 `parseInstallSpec` 决定：npm 包名（`pkg`、`@scope/pkg@^1.2.0`）、绝对本地目录（相对路径拒绝）、tarball（`.tgz` / `.tar.gz`）、git（`github:owner/repo`、`git+https://...`、`git@host:...`）。构建脚本许可走 `installBundle` 的 `options.approvedBuilds`（同 dsh 的“允许这些脚本并重试”）。

**只允许 lucky 插件**：lucky 插件页只安装/管理 lucky 插件（声明 `lucky` 清单字段或带 `lucky-agent` 关键字的包）。`inspect` 对 registry 与本地路径 spec 校验清单，非 lucky 包返回 `status: "refused"`（`problem: "not-a-bundle"`，`reason` 说明缺少 lucky 声明面）；git/tarball 在 pnpm 安装前没有清单，`installBundle` 在安装成功后用 `listPlugins()` 校验，非 lucky 包会被 dsh 的 `removeBundle` 移除并返回 `application: "failed"`、`error.code: "operation-error"` 的 `ChangeResult`。

`pluginManager.listBundles` 只返回 lucky 插件与 lucky 内置插件：

- **profile 插件**：来自 dsh 的 bundle listing；浏览器插件或 dsh 未列出的包由 bridge 合成只读记录。
- **服务端内置插件**：`@lucky/plugin-host` 的 `builtinLuckyPlugins()` 以只读 bundle 返回（`official: false`、`availability: "installation"`、`readOnlyReason: "unaddressable"`、`removable: false`）。`rows` 来自宿主 inventory 中执行该模块的 Loader 条目；没有条目时给一个合成的运行中组件行。
- **客户端内置插件**：后端不可见的浏览器包由 bridge 在 `listBundles` / `listPlugins` 结果后追加同样的只读 bundle 与活动组件行。

`pluginManager.listPlugins` 把内置插件的 inventory 条目钉成只读（`readOnlyReason: "unaddressable"`），并补齐缺失的合成条目。

`pluginManager.readBundleDetail` 返回包的真实 README 文档，由 dsh 原生 `DetailDocument` 渲染：

- 服务端内置插件由后端读取包内 `README.zh.md` / `README.md`（按语言选择，去 BOM 与 YAML front matter，上限 64 KB）。
- 客户端内置插件由 web 构建把每个浏览器包的 README 对写成 `client-plugin-details/<slug>.json` 资源随 dist 发布，bridge 在打开详情时按语言加载对应 README；没有可读 README 时返回 `{ status: "none" }`，不合成替代文档。

结果里的 `application: "restart-required"` 在 lucky 侧会立即重启 dsh 宿主树（与旧处理器一致）；`"failed"` 作为正常结果返回，由 dsh 的界面读取 `error` / `pendingBuilds` / `packageResult`。

`pluginInventory.list`（`{}`）与 `pluginRegistryProbe.fastest`（`{}`）同样是 dsh 同名 Remote 的直通，供插件页的不可用判定与安装源探测使用。

## 事件

通过事件 socket 推送（dsh 的完整载荷）：

- `plugin-manager.install-progress`：`{ requestId, phase, attempt? }`（`installing` / `cancelling` / `applying`）
- `plugin-manager.install-chunk`：`PluginInstallLogChunk`（`jobId`、`argv`、`cwd`、`text`、`exitCode?`）
- `plugin-manager.update-progress`：`{ requestId, step }`
- `plugins.changed`：profile 变更（安装、卸载、启停、行开关）
- `plugins.rebuilt` `{ id, rev }`：客户端产物重建（dsh `client-hmr` 的 rebuilt 帧形状）。后端 `web-build-watch.ts` 按 dsh 形态 stat 轮询每个已安装插件的 `client.js` 与 `apps/web/dist/index.html`，变化时发出；`id` 为 `@lucky/web` 表示 web 文档重建（窗口整页 reload），其余为插件图条目 id（窗口只替换该插件条目）

## 客户端清单

这是仍留在 HTTP 上的静态图：`GET /client-plugins/manifest.json`（dsh client-modules 的图行形状）

```json
{ "rev": "<graph-rev>", "plugins": [{ "id": "...", "url": "/client-plugins/.../client.js?rev=<rev>", "rev": "<rev>", "windows": [] }] }
```

每行 `rev` 是 dsh 的产物版本（`mtimeMs` / `ctimeMs` / `size` 的 framed hash，不读文件内容）；`url` 带同一 `rev` 作为缓存/选择参数；顶层 `rev` 是整张图的锚点。

### 托盘

`tray.menu`（`input: {}`）、`tray.click` `{ "id": "..." }`，见 [托盘](/api/tray)。

## 失败语义

- RPC 方法失败统一折成 `server-response` 错误帧：`result: { ok: false, error: { code: "gateway/internal", message, details: {} } }`。
- 未知命名空间或方法在分派前返回 HTTP 404 `{ "error": "not found" }`。
- dsh 的 `ChangeResult.application: "failed"` 是正常返回值（带 `error` / `pendingBuilds` / `packageResult`），只有传输或校验错误才走错误帧。
