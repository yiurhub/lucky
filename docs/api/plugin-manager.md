# 插件管理器 API

后端 provider 层 RPC，控制台插件页也走这些方法。所有方法共用 `POST /api/<namespace>/<method>`（dsh 的 Typert wire 信封：请求体 `{ rpcId, payload: { args: { input } } }`，应答 `{ type: "server-response", rpcId, result: { ok, value | error } }`）。下面写作 `plugins.list` 等形式，即该方法的 `input`。

## 列表

`plugins.list`（`input: {}`）

```json
{
  "plugins": [{ "id": "...", "version": "...", "spec": "...", "dir": "...", "file": "...", "hostEntry": "...", "bundlePatches": [], "enabled": true }],
  "root": "C:/Users/.../.lucky/profiles/default"
}
```

包按 lucky 声明面识别：`lucky.client.platform = "web"` 且导出 `./client`、Node host 入口（`exports["."]` 或 `main`）、或 `dsh.bundle.patch`——与 dsh 按 manifest 识别 bundle 相同，不依赖标签。`lucky-agent` 关键词只用于 npm 搜索。`enabled` 表示 bundle 是否在 `dsh.profile.bundles` 中选中（无 bundle patch 的包恒为 true）。

## 检查

`plugins.inspect` `{ "spec": "..." }`

安装前读取一个 spec 的事实（dsh 的 `inspect` 形态）：本地路径读自身 `package.json`；registry 名在 profile 里执行 `pnpm view`；git/tarball 只回答形式。

```json
{
  "inspection": {
    "spec": "pkg",
    "name": "pkg",
    "version": "1.0.0",
    "description": "...",
    "client": true, "host": false, "bundle": true,
    "installed": false,
    "problem": "invalid-spec | already-installed | not-found | not-a-plugin | network"
  }
}
```

`problem` 存在时前端不提供安装按钮。

## 安装

`plugins.installPlugin` `{ "spec": "package-or-source", "requestId": "..." }`

支持的 spec：

- npm：`pkg`、`@scope/pkg@^1.2.0`
- 本地绝对路径：`C:/plugins/my-plugin`（相对路径拒绝）
- tarball：`.tgz` / `.tar.gz`
- git：`github:owner/repo`、`git+https://...`、`git@host:...`

安装过程通过事件 socket 流式输出（`requestId` 关联）：

- `plugin-manager.install-state`：`installing` → `applying`
- `plugin-manager.install-log`：`{ requestId, line }`，逐行 pnpm 输出

返回 `{ output, bundle, pendingBuilds }`。`pendingBuilds` 非空时，前端显示“允许构建”。

## 选择 bundle

`plugins.select` `{ "id": "...", "enabled": true }`

只改 profile `package.json` 的 `dsh.profile.bundles`，不动包；随后重载 host 插件树。返回 `{ enabled }`。无 bundle patch 的包没有可选状态。

## 卸载 / 更新

`plugins.removePlugin` `{ "id": "..." }`

`plugins.update` `{ "id": "..." }`

## 版本

`plugins.versions` `{ "id": "..." }`

```json
{ "installed": "0.1.0", "versions": ["0.1.0"], "latest": "0.1.0" }
```

## 搜索

`plugins.search` `{ "q": "..." }`

只返回 npm 上带 `lucky-agent` 关键字的包；不会安装。

## 构建许可

`plugins.builds` `{}` → `{ builds: string[] }`

`plugins.allowBuilds` `{ "names": ["pkg"] }`

把 `pnpm-workspace.yaml` 的 `allowBuilds` 置为 true，然后重新执行 profile install。只允许你信任的包。

## 客户端清单

这是仍留在 HTTP 上的静态清单：`GET /client-plugins/manifest.json`

```json
{ "plugins": [{ "id": "...", "url": "/client-plugins/.../client.js", "windows": [] }] }
```

### 托盘

`tray.menu`（`input: {}`）、`tray.click` `{ "id": "..." }`，见 [托盘](/api/tray)。

## 失败语义

- RPC 方法失败统一折成 `server-response` 错误帧：`result: { ok: false, error: { code: "gateway/internal", message, details: {} } }`（message 即原先 400/404/500 的文案）。
- 未知命名空间或方法在分派前返回 HTTP 404 `{ "error": "not found" }`。
- 非法 spec、构建许可过期、非插件包（没有 `lucky.client`、host 入口或 `dsh.bundle.patch`）、host 入口缺少 bundle patch 都在 `message` 里报出；安装校验失败会回滚依赖和 bundle 列表。
