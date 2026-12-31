---
description: "控制台的插件页：通过 dsh 自己的插件管理界面安装、更新、启停、卸载和查看 lucky 插件。"
kind: "package-reference"
---

# @lucky/ui-settings-plugins

[English](README.md) | 中文

## 概述

在 dsh 自己的插件管理界面中管理 lucky 插件——界面直接取自 dsh 源码，接到 lucky 的 provider 层。已安装的 lucky 插件可以启停、更新、卸载、查看详情，并支持从 npm、Git 仓库或本地目录安装；页面也会在 npm 上搜索带 `lucky-agent` 标签的包。lucky 内置插件以只读条目出现在内置插件分区中，选中后由 dsh 原生包详情页展示该包的真实 README 文档。页面只列出和安装 lucky 插件；dsh 自己的 bundle 和配置项永远不会出现。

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

本页注册为控制台的 `plugins` 页面（`order: 70`，图标 `nav-plugins`，底部位置），只在控制台窗口挂载。打开时读取 `plugins.list` 获取已安装的 lucky 插件与内置插件，并入 web 构建组合出的客户端插件包，再通过 bridge 一起交给 dsh 的 `PluginManagerController`。实时更新走事件 socket：`plugins.changed` 与 `plugin-manager.changed` 重载 controller 并清空缓存的详情，`plugin-manager.install-chunk` 追加安装日志输出，安装与更新进度事件驱动 dsh 的进度状态。重连或重新激活页面都会刷新列表。

lucky 只贡献一个槽位占位 `plugins.add.actions`：「搜索插件」入口打开 npm 上带 `lucky-agent` 标签的包搜索（`plugins.search`），选中的条目交给 dsh 的安装弹窗（`installFrom`），其余流程——检查、安装、构建脚本许可、进度与日志——都归 dsh。后端也会独立拒绝非 lucky 的 spec，因此缺少 lucky 清单字段或 `lucky-agent` 关键字的包不会被安装。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

`client.tsx` 注册页面并惰性导入 `plugins-panel.tsx`。面板在页面生命周期内创建一个 bridge（`createPluginsBridge`），卸载时释放；`bridge.ts` 用 lucky 的 RPC（`pluginManager.*`、`pluginInventory.list`、`pluginRegistryProbe.fastest`）应答 dsh 的 `remote.pluginManager`、`pluginInventory`、`pluginRegistryProbe` 调用。其 `listBundles` 与 `listPlugins` 应答在后端未包含时追加纯客户端内置插件：只读 bundle（`official: false`、`availability: 'installation'`、`readOnlyReason: 'unaddressable'`，各带一个组件行）与活动插件行（`lucky-client:<id>`）。内置列表会成为 dsh 贡献的工作区分区（`builtinSectionSnapshot`，分区 id `builtin`，顺序 0），选中条目即打开 dsh 的包详情页。

bridge 让 dsh 的配置 ledger 保持为空，因此不会出现 dsh 官方 bundle、配置项或预设，并把 lucky 的 `dsh.*` 覆盖键叠到 dsh 中英文字典上，使安装弹窗文案、安全提示和只读原因只描述 lucky 插件；lucky 的语言与主题通过 dsh 标准 observable 暴露。内置插件的详情文档就是各包的真实 README：服务端内置插件由后端 `readBuiltinReadme` 读取（去掉 BOM 与 YAML front matter，上限 64 KB）；后端看不到的纯客户端内置插件由 bridge 加载 web 构建按各包 `README.md` 与 `README.zh.md` 生成的 `client-plugin-details/<slug>.json` 资源（`@lucky/ui-tools` → `lucky-ui-tools`）。没有可读 README 的内置插件返回 `{ status: 'none' }`，不合成替代文档。`src/dsh/*.js` 是带本地 `.d.ts` 类型的运行时代理，指向 dsh 的客户端插件管理源码——dsh 客户端源码按 React 19 类型编写，而 lucky 用 React 18 编译。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/client.tsx`](src/client.tsx) | 控制台页面注册（`plugins`，顺序 70） |
| [`src/plugins-panel.tsx`](src/plugins-panel.tsx) | 面板接线：内置合并、事件 socket、刷新、搜索槽位 |
| [`src/bridge.ts`](src/bridge.ts) | dsh remote 桥接、内置 bundle 与行、README 详情资源、语言与主题 observable |
| [`src/lucky-search.tsx`](src/lucky-search.tsx) | npm `lucky-agent` 搜索弹窗与添加插件菜单项 |
| [`src/locales.ts`](src/locales.ts) | `plugins` 命名空间文案及对 dsh 文案的 `dsh.*` 覆盖 |
| [`src/dsh/`](src/dsh) | 指向 dsh 插件管理客户端源码的运行时代理与本地类型 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [@lucky/ui-settings](../ui-settings/README.zh.md) —— 本页挂载所用的控制台页面注册表。
- [@lucky/plugin-manager](../../plugin/manager/README.zh.md) —— 后端的 profile 插件列表、npm 搜索与 `readBuiltinReadme`。
- [@lucky/plugin-host](../../plugin/host/README.zh.md) —— 提供 lucky 宿主服务与服务端内置插件行。
- [@lucky/client-runtime](../runtime/README.zh.md) —— 组合 web 构建客户端插件包的客户端插件内核。

-----

<a id="model-experience"></a>
## 模型体验

间接相关：安装、启用或移除插件会改变 agent 运行时加载的工具、技能与提示词段；本页面本身不贡献模型上下文。

#### KV Cache 影响

无——本页只管理插件；是否使前缀缓存失效取决于被安装插件自身的提示词与工具变化。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 内置插件是只读的：不能停用或卸载，版本跟随随附的 Lucky 版本。
- 纯客户端内置插件的详情文档依赖构建产出的 `client-plugin-details/<slug>.json` 资源；资源缺失时详情页不显示文档，也不会合成替代内容。
- 添加插件弹窗只接受 lucky 插件；缺少 lucky 清单字段或 `lucky-agent` 关键字的包会在安装前被后端拒绝。
- 安装、版本列表和更新需要后端配置的包注册表；注册表失败通过 dsh 自己的错误状态呈现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
