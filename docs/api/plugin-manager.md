# 插件管理器 API

后端 HTTP API，控制台插件页也走这些路由。

## 列表

`GET /api/v1/plugins`

```json
{ "plugins": [{ "id": "...", "version": "...", "spec": "...", "dir": "...", "file": "...", "hostEntry": "...", "bundlePatches": [] }] }
```

## 安装

`POST /api/v1/plugins/install` `{ "spec": "package-or-source" }`

支持的 spec：

- npm：`pkg`、`@scope/pkg@^1.2.0`
- 本地绝对路径：`C:/plugins/my-plugin`（相对路径拒绝）
- tarball：`.tgz` / `.tar.gz`
- git：`github:owner/repo`、`git+https://...`、`git@host:...`

返回 `{ output, plugin, pendingBuilds }`。`pendingBuilds` 非空时，前端显示“允许构建”。

## 卸载 / 更新

`POST /api/v1/plugins/remove` `{ "id": "..." }`

`POST /api/v1/plugins/update` `{ "id": "..." }`（`id` 省略时更新全部）

## 版本

`GET /api/v1/plugins/versions?id=...`

```json
{ "installed": "0.1.0", "versions": ["0.1.0"], "latest": "0.1.0" }
```

## 搜索

`GET /api/v1/plugins/search?q=...`

只返回 npm 上带 `lucky-agent` 关键字的包；不会安装。

## 构建许可

`GET /api/v1/plugins/builds` → `{ builds: string[] }`

`POST /api/v1/plugins/allow-builds` `{ "names": ["pkg"] }`

把 `pnpm-workspace.yaml` 的 `allowBuilds` 置为 true，然后重新执行 profile install。只允许你信任的包。

## 客户端清单

`GET /api/v1/client-plugins`

```json
{ "plugins": [{ "id": "...", "url": "/client-plugins/.../client.js", "windows": [] }] }
```

### 托盘

`GET /api/v1/tray/menu`、`POST /api/v1/tray/click` `{ "id": "..." }`，见 [托盘](/api/tray)。

## 失败语义

- 400：非法 spec、构建许可过期、非插件包、host 入口缺少 bundle patch。
- 404：版本/托盘 id 不存在。
- 500：pnpm 失败、校验失败、宿主 reload 失败。
- 安装校验失败会回滚依赖和 bundle 列表。
