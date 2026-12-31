---
description: "读取当前 dsh profile 里的 lucky-agent 插件、在 npm 上搜索 lucky-agent 标签，并把内置包的 README 读作详情文档。"
kind: "package-reference"
---

# @lucky/plugin-manager

[English](README.md) | 中文

## 概述

从当前 dsh profile（浏览器 web head 用 `$DSH_HOME/profiles/web`，桌面壳用 `$DSH_HOME/profiles/desktop`）里读取 lucky 插件。lucky 插件就是普通 profile 包，声明 lucky 声明面（带 `exports["./client"]` 的 `lucky.client`、Node 宿主入口，或 `dsh.bundle.patch` 宿主面）；`lucky-agent` 关键词只是 npm 搜索通道。安装、卸载、更新和 bundle 选中都归 dsh 自己的 `PluginManager`；本包负责为控制台解析 lucky 声明面、搜索 npm，并把内置包的 README 读作详情文档。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

`listPlugins()` 读取当前 profile 清单，把每个 lucky 依赖解析成浏览器入口、宿主入口和 bundle patch，并报告其 bundle 是否在 `dsh.profile.bundles` 中被选中。`pluginRootPath()` 返回当前 profile 目录。`searchPlugins(query)` 在 npm registry 搜索 `lucky-agent`。`clientPluginGraph()` 发布浏览器插件图（`{ rev, plugins }`，每行带 `id`、带版本号的 `url` 与来自 `artifactRevision()` 的 dsh 产物 `rev`——mtime/ctime/size 哈希）；`bundleUrl(id, rev)` 生成该带版本号的 URL。

`packages/api/server/src/rpc/core.ts` 用本包提供 `plugins.list` / `plugins.search`，并把 dsh 形态的 `pluginManager.*` RPC 转给 dsh 的 `PluginManager`。`isLuckyPluginManifest(value)` / `isLuckyPluginDir(dir)` / `isLuckyRegistryPlugin(name, version, registry)` 在安装时识别 lucky 插件（lucky 字段或 `lucky-agent` 关键字）：`pluginManager.inspect` 在安装前拒绝非 lucky 的 npm 与本地路径 spec，`installBundle` 校验 pnpm 装出的包（git/tarball）并在不是 lucky 插件时移除。

`readBuiltinReadme(id, language)` 返回服务端内置包真实的本地化 README，形如 `{ path, markdown }`：先取当前语言的文件（zh 语言先 `README.zh.md`，否则先 `README.md`），缺失时回退到另一份；去掉 BOM 与前导 YAML front matter，并把文本限制在 64 KiB。`pluginManager.readBundleDetail`（在 `packages/api/server/src/rpc/core.ts`）对服务端内置插件调用它，并把文档作为 dsh 的 `BundleDetail` markdown 返回（`{ status: 'found', origin: 'readme', path, markdown }`），读不到 README 时返回 `{ status: 'none' }`。

仅客户端的浏览器内置包位于 web 构建里，而不在后端的依赖闭包里，因此它们的 README 以构建期产出的详情资源随行：web 构建（`apps/web/vite.config.ts`）为每个客户端包在 web 文档旁写出 `client-plugin-details/<slug>.json`（`{ en, zh }`，去掉 front matter，上限 64 KiB）。当 `pluginManager.readBundleDetail` 对某个客户端内置包没有服务端答案时，插件页桥接（`packages/client/ui-settings-plugins/src/bridge.ts`）按需加载该资源，先取请求的语言，缺失时回退到另一种语言。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节说明 profile 与它的声明面如何被读取；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

- **profile 归 dsh。** 布局、bundle 选中和包安装都沿用 dsh（`readProfileManifest` / `writeProfileManifest`、`dsh.profile.bundles`、`dsh.bundle.patch`）。`file:`/ `link:` 依赖从 profile 根解析，其余依赖从 profile 的 `node_modules` 解析。
- **声明面来自清单。** 浏览器面是 `lucky.client.platform === 'web'` 加 `exports["./client"]`；宿主入口是 `exports["."]` 或 `main`；bundle patch 来自 `dsh.bundle.patch`。没有 bundle patch 的包按 `enabled` 读取；带 patch 的包只有名字出现在 `dsh.profile.bundles` 里才算启用。
- **清单读取按 stat 签名记忆**，文件 mtime 或大小变化时失效，因此控制台反复读取不会重复解析每个包清单。
- **内置 README 有两个来源。** 服务端内置包由 `readBuiltinReadme` 从解析出的包目录读取；仅浏览器的客户端内置包对后端不可见，因此由 web 构建把它们的 README 产出为 `client-plugin-details/<slug>.json` 资源，再由插件页桥接提供。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | profile 读取、lucky 声明面解析、产物版本与 URL、npm 搜索、识别辅助函数与 `readBuiltinReadme` |
| [`packages/api/server/src/rpc/core.ts`](../../api/server/src/rpc/core.ts) | `pluginManager.*` RPC 处理器，以及 `readBundleDetail` 在服务端内置包与 dsh `PluginManager` 之间的分派 |
| [`packages/client/ui-settings-plugins/src/bridge.ts`](../../client/ui-settings-plugins/src/bridge.ts) | 插件页桥接：客户端内置 bundle 与构建期产出的 README 详情资源 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`@lucky/plugin-host`](../host/README.zh.md) —— 在宿主上下文上提供 lucky 的宿主服务，并转发控制台监听的 plugin-manager 事件。
- [`packages/api/server/src/rpc/core.ts`](../../api/server/src/rpc/core.ts) —— 覆盖本包与 dsh `PluginManager` 的 RPC 面。
- [`packages/client/ui-settings-plugins/src/bridge.ts`](../../client/ui-settings-plugins/src/bridge.ts) —— 插件页如何加载客户端内置包及其 README。
- [`apps/web/vite.config.ts`](../../../apps/web/vite.config.ts) —— 产出详情资源的客户端插件构建。
- [`plugins/lucky-bundle/cordis.patch.yml`](../../../plugins/lucky-bundle/cordis.patch.yml) —— lucky 内置包对应的组合行。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包不贡献提示词段、工具定义或任何其他模型可见文本。

#### KV Cache 影响

无；本包从不改动模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **只读取当前 profile** —— `pluginRoot()` 跟随进程当前的 profile（web 或 desktop）；没有跨 profile 的列表。
- **服务端内置包从本模块的 require 图解析** —— `readBuiltinReadme` 只能读取后端能解析到的包；仅浏览器的客户端包改由桥接的详情资源提供。
- **README 按原始文本读取** —— 只去掉 BOM 与前导 YAML front matter，并把文本限制在 64 KiB；不校验也不渲染 markdown。
- **搜索只查 registry** —— `searchPlugins` 返回 `lucky-agent` 的 npm 关键词命中（最多 20 条），从不安装任何东西。
- **格式不对的条目会被静默跳过** —— 清单无法解析或没有 lucky 声明面的包，直接不出现在 `listPlugins()` 里。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

profile 及其 bundle 仍归 dsh：本包从不写清单，也从不安装或移除包。新增的 lucky 声明面要连同它的解析器一起加进 `isLuckyPluginManifest` / `listPlugins`；新增的服务端内置包必须把 README 对随包发布，`readBuiltinReadme` 才找得到；客户端内置包的 README 则由 web 构建的详情资源产出拾取。

</details>
