---
description: "lucky 设置搜索背后的可插拔安装源：技能、MCP server 与 provider 预设统一在同一个搜索契约之后，用户覆盖项保存在 ~/.lucky/registries.json。"
kind: "package-reference"
---

# @lucky/registry

[English](README.md) | 中文

## 概述

`@lucky/registry` 让设置窗口用一次搜索覆盖技能、MCP server 与 provider 预设的所有来源。它内置一份固定的来源清单，允许用户在 `~/.lucky/registries.json` 中停用它们并添加自己的来源，把一次查询并行扇出到某一类的所有来源，并返回按信任度排序、去重后的命中列表。每个来源指定一个适配器来与它对话；适配器本体在别处——技能适配器在 `@lucky/skill`，MCP 与 provider 适配器在本包——而安装命中项被刻意排除在外：技能经技能模块安装，MCP server 经 MCP 路由安装。本包是搜索路由器加上它的配置，仅此而已。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

```ts
import { search, effectiveSources, listManageableSources, setManageableSources } from '@lucky/registry';

const { results, errors } = await search('skill', 'pdf');   // 所有启用的技能来源，已去重
const sources = await effectiveSources('mcp');              // 启用的内置来源 + 自定义条目
const rows = await listManageableSources();                 // 管理来源 UI：两种来源并排呈现
```

### 何时选择它

凡查询需要跨越多个来源，或用户来源清单本身重要的场合都使用它：registry、skill 与 MCP 路由、provider 预设搜索，以及技能模块的按名安装路径。已经明确知道来源时，直接使用单个适配器即可。不要在这里找下载逻辑——本包只解析某个东西*来自哪里*，从不负责*如何*写入磁盘。

### 挂载与配置

无需挂载；来源通过本包拥有的文件配置，即 `~/.lucky/registries.json`：

```json
{
  "disabled": ["lobehub"],
  "custom": [{ "id": "my-hub", "kind": "skill", "name": "My hub", "baseUrl": "https://skills.example.com", "adapter": "skillsh" }]
}
```

| 字段 | 含义 |
|---|---|
| `disabled` | 用户关闭的内置来源 id |
| `custom` | 用户添加的来源——`id` 与 `baseUrl` 必填，`adapter` 按类别取默认值，`enabled: false` 表示被关闭的自定义来源 |

内置定义从不落盘，因此代码中随附的来源始终保留当前的 `name` 与 `baseUrl`；同 `id` 的自定义条目不会覆盖它，而是与它并列出现在有效来源列表中。`setManageableSources` 从 UI 的行数据反推文件内容：内置来源只贡献启用标志，自定义条目不保存 `builtin` 字段（读取时强制为 `false`），用户关闭时保留 `enabled: false`（缺省视为开启），`effectiveSources` 与过滤关闭的内置来源一样不返回关闭的自定义来源。

### @lucky/registry 提供什么

- **搜索**—— `search(kind, q)` 返回 `{ results, errors }`：该类下所有启用的来源并行查询，按 `identifier` 去重，信任度更高者胜出。
- **来源解析**—— `effectiveSources(kind)`（搜索实际会查询哪些来源）、`sourceBaseUrl(registryId?)`（某个 hub id 解析出的 base URL，默认取第一个内置来源），以及 `resolveSkillAdapter(src)`（自定义来源所选的技能适配器）。
- **来源管理**—— 供设置窗口使用的 `listManageableSources()` 与 `setManageableSources(rows)`。
- **目录**—— `BUILTIN_SOURCES`（七个技能来源、两个 MCP 来源与一个 provider 来源）、`BUILTIN_MCP_ENTRIES`（随包内置的精选 MCP server），以及 `ADAPTER_CATALOG`——UI 渲染适配器选择器所用的静态目录，使前端清单不会与代码实际支持的能力脱节。
- **契约**—— `RegistrySource`、`RegistryHit`、`AdapterMeta`、`McpServerDetail`、`SearchOutcome`、`SearchSourceError`、`RegistryKind`、`McpAdapter`、`AnyAdapter` 与 `TRUST_RANK`。
- **MCP 详情**—— `mcpOfficialDetail(src, id)` 与 `mcpCatalogDetail(id)` 把 server 映射为预览界面；安装经 MCP 路由写入 agent 层，不写 lucky 自己的配置。

### 可观察的成功与失败

没有启用任何来源时，搜索返回空结果集且无错误。抛错的来源不贡献任何结果，并向 `errors` 追加一条 `{ registryId, source, message }`；超过 15 秒预算的来源会被中止，并追加带 `timeout: true` 的同形条目，调用方因此能展示按来源的部分失败而不丢弃其他来源的命中。MCP 结果会跨来源统一过滤与排序：每个查询词都必须出现在命中的 name/id 中，或出现在描述中（短词必须匹配词前缀）；名称精确/前缀匹配高于名称子串匹配，名称匹配高于仅描述匹配，信任度用于同分决胜。`identifier` 相同的两个命中合并为信任度更高的那个——`builtin` 高于 `trusted`，`trusted` 高于 `community`。每个解析出连接 spec 的 MCP 命中都携带该 spec（`spec` 加 `transport` 标签）并可安装；无法解析出远程端点或 stdio 包的命中不带 spec 到达，UI 据此隐藏其安装按钮。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中完整覆盖；本节说明它们是如何产生的。

### 设计理念

本包以极低的成本分离了三件事。**来源**是配置的一行（id、kind、baseUrl、enabled、adapter）。**适配器**是与之对话的代码，由该行选出。**覆盖项**是磁盘上一个只有两个键的文件。其余一切由此推出：搜索是对来源的扇出，新增适配器等于 `ADAPTER_CATALOG` 中的一行加上它的实现，而 UI 的来源清单是推导出来的而不是存储的。

分类别的默认适配器在查询时套用（技能为 `skillsh`，MCP 为 `official`，provider 为 `presets`），因此没有 adapter 的来源行依然可用。`presets` 之外的 provider 适配器通过 `registerRegistryAdapter` 接入。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 内置来源、适配器目录、精选 MCP 条目、磁盘覆盖项、扇出式 `search`，以及 MCP 详情/安装辅助函数 |
| — | 未发布运行时不变式伴生模块；磁盘文件在每次调用时读取，模块本身不持有可供交叉核对的内存缓存。 |

### 搜索

`search` 载入该类别下的有效来源，把每个映射到它的适配器，再用 `Promise.allSettled` 配合每来源的超时竞速运行（超时会中止内置 HTTP 适配器），因此某个缓慢或损坏的来源无法拖住整次调用。结果合并进以 `identifier` 为键的映射，只有严格更高的信任度才会替换，最后连同收集到的按来源错误条目一并返回。MCP 结果返回前还会经过本地相关性过滤与排序。

| 适配器 | 类别 | 查询位置 |
|---|---|---|
| `github`、`skillsh`、`claude-marketplace`、`clawhub`、`lobehub`、`well-known`、`url` | skill | 实现位于 `@lucky/skill`，动态 import |
| `official` | mcp | `{baseUrl}/v0/servers`——`version=latest`，按 server 名称子串搜索（至少 3 个字符，发送查询中最长的词），再用所有词在 name/id/description 上本地过滤，最多三页、每页一百条 |
| `catalog` | mcp | 对 `BUILTIN_MCP_ENTRIES` 的内存打分过滤（name/id 加描述；忽略来源 URL） |
| `presets` | provider | 对已注册 provider 来源插件发布的预置（名称 + baseUrl + 模型）的内存搜索；核心不内置回退表 |
| `openai`、`anthropic` | provider | 仅供目录使用的 `/v1/models` 适配器：`providers.providerCatalog` RPC 方法用 `fetchCatalogCached` 抓取并用 `searchCatalog` 本地过滤；除非插件经 `registerRegistryAdapter` 注册，否则 `search('provider', …)` 会拒绝它们 |

### MCP spec 推导

`specFromOfficial` 把注册表中的一个 server 转成连接 spec：优先远程端点、其次包，并跳过仅有 `sse` 的远程端点，因为 dsh MCP 客户端只支持 Streamable HTTP。对 stdio 包，命令依次取自包自带的 transport、其 `runtimeHint`，再到包宿主隐含的运行器（`npm` → `npx`，`pypi` → `uvx`）；解析不出运行器的 server 不产出 spec，而不是产出一条只有名字的条目。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [registry/ 家族](../README.zh.md)——本包在其领域中的位置。
- [settings 包](../../settings/settings/README.zh.md)——本包所依赖的主目录路径，以及安装时写入的 `mcpServers` 映射。
- [util core 包](../../util/core/README.zh.md)——本包上报来源故障所用的日志器。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词表层。注册表命中只有安装之后才会到达模型：作为技能目录中的一项，或作为一行 `mcp__<server>__<tool>`。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了路由器何时不适合使用、或需要额外运维注意。它们是当前的包约束，不是任务清单。

- **provider 搜索与模型目录仍是两条路径**—— `search('provider', …)` 由 `presets` 适配器（插件注册的数据，不内置回退表）加插件注册的适配器回答；自定义 `openai` / `anthropic` 来源自身没有可搜索索引，由 `providers.providerCatalog` RPC 方法用 `fetchCatalogCached` 与 `searchCatalog` 读取。未来的 provider 来源通过 `registerRegistryAdapter` 扩展搜索，而不是修改本包的来源表。
- **没有结果缓存**——每次调用都以 15 秒的每来源预算重新查询所有启用来源；缓慢或受限的来源每次搜索都要重新付出代价，也没有可回退的最近可用清单。
- **失败只报告、不重试**——出错或超时的来源贡献一条按来源的 `SearchSourceError`（超时带 `timeout: true`），调用方仍能得到其他来源的命中；不做自动重试。
- **查重只看信任度**——同为相同信任度的重复项中，按配置顺序靠前的来源胜出；MCP 相关性排序只作用于去重后的集合。
- **自定义来源在写入时不校验**—— `setManageableSources` 会丢弃缺少 `id` 或 `baseUrl` 的自定义条目并强制 `builtin: false`，但无意义的 `adapter` 或不可达的 `baseUrl` 会被接受，只在之后的搜索错误中暴露。
- **技能安装不在这里**——本包只解析命中项及其适配器；写入技能文件与记录安装属于技能模块，三类之间没有共享的安装路径。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

内置来源集合与统一搜索是 hermes 来源路由器（`skills_hub.py`）的移植；信任度排序、每来源超时与去重规则都保持那一形状。`ADAPTER_CATALOG` 的存在是因为设置窗口过去自带一份适配器清单，与代码真正能解析的内容逐渐脱节——如今这个目录是新增适配器的唯一公告处：添加一个适配器意味着在此加一行、写适配器模块，并为技能类补上 `SKILL_ADAPTERS` 的映射项。

</details>
