---
description: "lucky 的配置契约：所有表层用于校验的 Zod schema、默认文档、~/.lucky 路径，以及负责加载、监听并热重载 config.json 的 store。"
kind: "package-reference"
---

# @lucky/settings

[English](README.md) | 中文

## 概述

`@lucky/settings` 是 lucky 配置形状的唯一声明处。它把同一份 Zod schema（`LuckyConfigSchema` 及其组合所用的各行 schema）、同一份默认文档（`createDefaultConfig()`）、同一套 `~/.lucky` 路径和同一个已加载单例交给后端、Electron 客户端与 dsh 插件共用——同时提供负责迁移、合并、校验、展开 `${VAR}`、按 mtime 加环境快照缓存、从损坏文件自愈并以原子方式写回的引擎。任何读取或写入用户配置的模块都使用它。它是库而不是插件：不注册任何 ctx 服务、不暴露路由、不向组合中挂载任何行。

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
import { CONFIG_VERSION } from '@lucky/settings';
import { loadConfig, writeConfig, getSessionPersona } from '@lucky/settings/store.js';

const cfg = loadConfig();          // ~/.lucky/config.json，已迁移 + 合并 + 校验 + 展开
cfg.api.port = 14521;
writeConfig(cfg);                  // 剥离默认值、保留 env 模板、原子写入
```

### 何时选择它

只要模块需要用户配置、配置所在的路径，或某一行配置的类型——路由、插件、桌面主进程——就用本包。不要把它当作通用存储：权限状态归 dsh 自己（`permission-presets` 及其 `permission` 设置命名空间），会话级运行时状态属于 dsh 的会话日志而不是 `config.json`。在这些值之上拥有某个*服务*的模块（provider store、persona 加载器、知识库）住在各自的包里，为本包而来的是 schema、默认值和路径。

### 挂载与配置

没有组合行——本包按名字 import。它拥有的是 `~/.lucky/config.json`（首次运行时种下完整内容；一旦加载失败即快照为 `config.json.corrupt.<时间戳>.bak`），密钥保存在其旁的 `~/.lucky/.env`。

| 区段 | 承载内容 |
|---|---|
| `models.providers` | provider 映射：base URL、密钥、API 协议、类别，以及各 provider 的模型行（模态、成本与限额） |
| `api.port` | 后端 HTTP 端口 |
| `defaults` | TTS 那一块（`primary`，加上音色注册表、每个引擎的音色与请求体模板）与新会话的起始工作目录。没有 model 键 —— 全局默认模型是 dsh 自己的（`ctx.agentDefaultModel`），lucky 不保留副本 |
| `compaction` | token 预算、摘要上限、触发阈值、blob 外置大小、冷却期与防抖阈值 |
| `personas`、`sessionMeta`、`providerUsage` | 会话日志无法承载的按会话绑定：persona id、会话列表 UI 状态，以及某 provider 的编码套餐用量查询 |

外部 MCP server **不属于** lucky 配置：它们存放在已接入 agent 自己的设置里（dsh 的 `mcp-manager` profile 条目）。`McpServerSchema`/`McpServerSpec` 仍留在这里，作为 registry 预览的形状。

### @lucky/settings 提供什么

- **schema**（`schemas.ts`）—— `LuckyConfigSchema` 及其组成部分：`ModelSchema`、`ProviderSchema`、`ProvidersRecordSchema`、`PersonaSchema`、`McpServerSchema`、`UsageScriptSchema`、`ProviderMetaSchema`，以及推断类型 `LuckyConfig`、`Model`、`Provider`、`Persona`、`PersonaCard`、`McpServerSpec`、`UsageScript`、`ProviderMeta`、`ClickAction`、`Live2DConfig`、`ExpressionRegistry`。共享词表以常量形式一并提供：`PROVIDER_CATEGORIES`、`PROVIDER_API_KEY_FIELDS`、`CODING_PLAN_PROVIDERS`、`TEMPLATE_TYPES`、`NATIVE_USAGE_TEMPLATES`、`USAGE_SCRIPT_DEFAULTS`。
- **默认值**（`defaults.ts`）—— `createDefaultConfig()`，一个返回全新可变文档的工厂，以及 `CONFIG_VERSION`。
- **已加载文档**（`store.ts`）—— 实时的 `config` 单例（由 `loadConfig` 原地重新赋值）、`loadConfig`、`reloadConfig`、`writeConfig`、`onConfigChange`、`ensureLuckyDir`，以及小型派生函数 `getApiPort`、`getDefaultCwd`、`getSessionPersona`。
- **引擎**（`engine.ts`）—— 加载器所基于的纯变换（`deepMerge`、`expandEnvVars`、`envRefSnapshot`、`explicitConfigPaths`、`stripDefaultValues`、`preserveEnvRefTemplates`、`cfgGet`、`coerceConfigVersion`、`deepEqual`），加上两个 I/O 原语 `atomicWriteJson` 与 `backupCorruptConfig`。
- **env 加载器**（`env.ts`）—— 针对 `~/.lucky/.env` 的 `loadDotenv` / `loadEnv` / `parseEnvValue` / `invalidateEnvCache` / `getEnvPath`。
- **迁移**（`migrations.ts`）—— `Migration` 形状、有序的 `MIGRATIONS` 列表与 `runMigrations`。

### 可观察的成功与失败

首次运行且没有 `config.json` 时会种下一份完整默认文档，新用户看到的是全部选项而不是空文件。此后 `loadConfig()` 读取文件、执行迁移、把文件深合并到默认值之上、用 Zod 校验、把 `${VAR}` 展开为 `process.env`，并以文件的 mtime+size 和所有被引用环境变量的快照为键缓存结果——同一进程内的第二次调用直接返回缓存单例，不触碰磁盘。

无法解析或校验失败的文件会被复制为 `config.json.corrupt.<YYYYMMDDHHMMSS>.bak`，按签名只告警一次，且绝不会被覆盖：进程继续使用最近一次可用的文档，冷启动时则使用新构造的默认值。对着无法解析的文件保存会直接抛错而不是写入。由于成功的保存会剥离仍等于默认值的键，磁盘上的文件记录的是用户的覆盖项，而不是当前状态的转储；`configVersion` 始终保留，已展开的 `${VAR}` 值会在写入前换回模板，因此明文密钥不会落盘。文件在磁盘上变化时，2 秒一次的 `watchFile` 轮询会重新加载，调用每个 `onConfigChange` 监听器，并在总线上派发 `config:changed`。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中完整覆盖；本节说明它们是如何产生的。

### 设计理念

有两个决定塑造了这个包。第一，**默认值负责提供，Zod 负责校验**——`schemas.ts` 是纯校验器与类型来源，不带 `.default()` 兜底，`createDefaultConfig()` 是默认值唯一被写下的地方，由加载器把两者组合起来。第二，本模块是**带缓存的单例**而不是服务：`config` 是可重新赋值的 `let`，插件实时读取；加载器是建立在 `engine.ts` 辅助函数之上的纯流水线，因此真正有意思的逻辑无需文件系统即可测试。

加载：默认值 → 迁移 → 深合并 → 校验 → 展开 `${VAR}` → mtime + 环境快照缓存 → 最近可用文档兜底。
保存：保留 `${VAR}` 模板 → 剥离默认值键 → 原子写入。

环境快照之所以存在，是因为 mtime 和 size 看不见真正要紧的变化：一次迟到的 `.env` 加载或进程内的密钥轮换，会让文件字节完全相同，而其中的 `${VAR}` 引用本会解析成别的值，因此缓存键包含所引用变量的当前值。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 汇总出口——浏览器安全的契约：schema 与默认值。Node 侧的一半（`store`、`engine`、`env`、`migrations`）只能按子路径 import |
| [`src/schemas.ts`](src/schemas.ts) | 全部 Zod schema 与推断类型：模型、provider、用量脚本、persona、Live2D 配置、MCP server、顶层配置 |
| [`src/defaults.ts`](src/defaults.ts) | `CONFIG_VERSION` 与 `createDefaultConfig()` 工厂——默认值的唯一来源 |
| [`src/store.ts`](src/store.ts) | 已加载单例、加载与保存流水线、`watchFile` 热重载、损坏文件恢复，以及小型配置派生函数 |
| [`src/engine.ts`](src/engine.ts) | 纯配置变换（合并、展开、环境快照、显式路径、默认值剥离、env 模板还原、`cfgGet`、版本强制转换）以及 `atomicWriteJson` 与 `backupCorruptConfig` |
| [`src/env.ts`](src/env.ts) | `~/.lucky/.env` 的解析，以及 shell 优先的 `process.env` 填充 |
| [`src/migrations.ts`](src/migrations.ts) | 有序迁移注册表与 `runMigrations` |

### 加载与保存

`loadConfig` 在缓存签名命中时短路；文件不存在时种下完整文件；否则解析、迁移、合并、校验、展开——并把校验后的（展开前）树提交为环境快照的来源，这样 `${VAR}` 模板仍然可见。两个失败点都汇入 `recoverFromParseFailure`：备份文件、按签名告警一次、返回最近可用文档或默认值，且不写盘。

`writeConfig` 需要一份可读的原始文件才能工作：它依据原始文件显式携带的路径构建保留集合，在值与当前结果、已加载展开结果或重新展开结果仍然一致时把 `${VAR}` 换回模板，剥离其余默认值，盖上版本号，再通过 `atomicWriteJson` 写入——临时文件、fsync、rename 在 Windows 瞬时 `EPERM`/`EBUSY` 上退避重试，最终退回覆盖拷贝，因此被锁定的目标绝不会被 unlink。内存中的签名随后被丢弃，下一次加载会重新读取新字节。

### 迁移策略

`runMigrations` 会应用所有 `version` 高于文件已存 `configVersion` 的步骤，然后盖上当前版本号。版本号经过防御性强制转换（布尔、垃圾值或缺失都变成 0），因此被损坏的版本字段会无害地重跑全部步骤而不是跳过；抛错的步骤被跳过而非致命。已发布的步骤永不修改——新步骤以新的版本号追加。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [settings/ 家族](../README.zh.md)——本包在其领域中的位置。
- [permissions 包](../../permissions/permissions/README.zh.md)——审批规则的 store，刻意放在 `config.json` 之外。
- [home-paths 包](../../util/home-paths/README.zh.md)——唯一的 `~/.lucky` 派生归它所有，本包不再转导出。
- [events 包](../../util/events/README.zh.md)——`config:changed` 所派发的总线。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词表层。配置值只有经由读取它们的插件行（persona 角色卡、memory 笔记、知识库）才会进入提示词。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了本包何时不适合使用、或需要额外运维注意。它们是当前的包约束，不是任务清单。

- **Zod 负责校验，不负责提供**——用 `LuckyConfigSchema` 解析原始 JSON 得到的是错误而不是默认值；默认值只在 `createDefaultConfig()` 加深合并之后存在。自行校验局部对象的消费者拿不到任何默认值。
- **热重载是 2 秒轮询而非事件**——对 `config.json` 的 `watchFile` 只能通过 mtime+size 感知变化，环境快照检查覆盖 `${VAR}` 漂移；一次同时保持这两者的重写要等到下次保存或重启才会被看见。
- **未建模的键会未经校验地往返**——provider 行及其 `meta` 是 `.passthrough()`，未知或拼错的键会挺过一次加载/保存循环而不会校验失败。这保护了用户数据，同时也意味着这些子树里的拼写错误是静默的。
- **只保留原始文件中显式存在的路径**——剥离阶段保留文件本就携带的路径；文件中不存在且等于默认值的键会被写掉（下次加载会重新提供默认值）。
- **被跳过的迁移步骤仍会盖上版本号**——抛错的步骤被吞掉，而 `runMigrations` 仍写入当前版本，因此部分迁移不会在下次加载时重试。
- **每进程一份文档**——`config` 是模块级单例；不同进程中的两个模块，或本包的第二份拷贝，各自持有自己的已加载文档，只能通过文件达成一致。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本包是 hermes `config.py` 的架构移植：流水线、env 模板保留和默认值剥离保持相同形状，注释中标注了各自对应的源函数。默认值过去散落在 Zod 的 `.default()` 调用里，后来被上提到 `createDefaultConfig()`，使"提供"与"校验"可分离；而"每次加载都用合并后的默认值重写用户文件"这个旧 bug，正是加载器如今除首次运行播种外绝不回写的来由。

</details>
