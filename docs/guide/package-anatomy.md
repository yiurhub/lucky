# 包结构

## 清单

```json
{
  "name": "lucky-plugin-example",
  "version": "0.1.0",
  "description": "Example lucky-agent plugin",
  "type": "module",
  "keywords": ["lucky-agent"],
  "exports": {
    ".": "./lib/index.js",
    "./client": "./lib/client.js"
  },
  "main": "./lib/index.js",
  "lucky": {
    "client": { "platform": "web" },
    "bundle": { "patch": "cordis.patch.yml" },
    "windows": [
      {
        "id": "example",
        "title": "Example",
        "width": 720,
        "height": 520,
        "minWidth": 480,
        "minHeight": 360,
        "hideOnClose": true
      }
    ]
  },
  "peerDependencies": { "react": "^18.3.1" },
  "files": ["lib", "cordis.patch.yml", "package.json"]
}
```

## 字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `keywords` | 推荐 | 含 `lucky-agent` 才出现在 npm 搜索里；识别按下面的 lucky 面，不靠关键词 |
| `exports["./client"]` | client 面孔 | 浏览器 bundle 的默认导出路径；必须是字符串或含 `default` 的对象 |
| `lucky.client.platform` | client 面孔 | 目前只接受 `web` |
| `exports["."]` / `main` | host 面孔 | 宿主 Cordis 入口；ESM 或 CJS 均可 |
| `lucky.bundle.patch` | host 面孔必填 | 一个或多个 patch 文件；管理器拒绝“有 host 入口但没有 bundle patch”的包 |
| `lucky.windows` | 可选 | OS 窗口声明；`id/title/width/height` 必填 |
| `peerDependencies.react` | client 建议 | 使用 require 表的 React 时声明 18.x |

## 三种包形态

1. **client-only**：`lucky.client` + `exports["./client"]`。不进入宿主树。
2. **host-only**：host 入口 + `lucky.bundle.patch`。没有浏览器 bundle。
3. **both**：两个入口都有；安装后同时进入宿主树和窗口 manifest。

## 宿主 bundle patch

host 面孔必须让宿主树知道如何加载自己。最小 patch：

```yaml
- insert:
    - id: lucky-plugin-example
      name: lucky-plugin-example
```

- 行名从 profile 根解析；包安装在 `~/.lucky/profiles/default/node_modules`。
- 组合顺序：`lucky.profile.bundles` 中的 bundle patch（按 profile 顺序）→ profile 的 `cordis.patch.yml` → home 的 `~/.lucky/cordis.patch.yml`。
- 这是 dsh 的 Loader/Include 语义，不是 Lucky 自创的配置格式。

## 管理器校验

安装时管理器会：

- 解析 spec（npm / 绝对路径 / tarball / git），拒绝相对路径和非法 registry 名。
- 执行 pnpm，记录依赖与 `lucky.profile.bundles`。
- 读取安装后的 `package.json`，要求：
  - 至少一个 client 入口、host 入口或 bundle patch（`lucky.client` / host 入口 / `lucky.bundle.patch`）；
  - host 入口必须伴随 bundle patch。
- 校验失败会回滚依赖并清理 bundle 列表。

## 发布前检查

- `files` 包含 `lib`、patch 文件、`package.json`；不要把 `src` 当运行时入口。
- client 产物是**单文件自注册脚本**，不能依赖同目录的相对 import。
- host 产物不要打包 `@lucky/*` 或 `@deepseek-ai/*` 运行时；它们在宿主环境里由 profile/back-end 提供。
- 版本按 semver；插件管理器更新使用 pnpm 的版本解析，没有额外的自定义范围语法。
