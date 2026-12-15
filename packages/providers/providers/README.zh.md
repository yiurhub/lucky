---
description: "lucky 模型设置背后的 provider 存储、预置表与用量查询：供用户与维护者选择 provider、浏览目录，或排查某条路由、密钥、配额为何如此显示。"
kind: "package-reference"
---

# @lucky/providers

[English](README.md) | 中文

## 摘要

本包提供应用可能访问的 LLM provider 与模型的统一合并视图、引导向导与目录浏览器渲染的预置表，以及 provider 卡片背后的用量查询（coding-plan 配额、按 provider 的脚本）。持久事实属于所接入的 agent 引擎，且只通过它的 `ctx.providers` 接缝访问：`@lucky/dsh-providers` 以 dsh 的 `llm-pi-ai` settings section、credential store 与 llm registry 实现该接缝。本包在内存中保留 lucky 形状的快照——启动时从接缝播种、每次变更经接缝写回、接缝报告变化时刷新——因此所有消费者都同步读取。它不发起模型调用、不持有任何密钥；`config.json` 里的种子是只读的——一轮对话由引擎自己的 llm 服务执行，不在这里。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型侧体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [维护者注记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

所有消费者都通过合并视图而不是文件读取 provider 与模型：dsh loop 解析会话模型、chat 路由读取全局默认模型、TTS registry 构建引擎、usage 账本解析模型价格、设置控制台渲染列表——全部来自 `getEffectiveProviders()` / `getEffectiveModelConfig()`。写入走反方向：`addProvider` / `updateProvider` / `deleteProvider` 更新内存快照并调用引擎接缝，由它把行落到引擎自己的 provider 存储（dsh 的 settings section + credential store，即 stock Models 页面渲染与编辑的同一份数据）。

### 何时选择它

需要有效 provider/model 列表、provider 的 `/models` 探针、provider 目录浏览、或用量/coding-plan 查询时选它。不要用它调用模型（那是引擎的 llm adapter）、不要用它持久化 provider 档案（引擎接缝负责）、也不要用它保存密钥（引擎的 credential store 负责）。预置行与图标在本地安装了 cc-switch 应用时取自其二进制（`cc-switch.js`），否则回退到静态的 `presets.js` 表。

### 挂载与配置

这是普通 workspace 模块，不是 Cordis 插件：按需导入子路径（`@lucky/providers`、`/presets.js`、`/key-ref.js`、`/coding-plan.js`、`/usage-query.js`、`/usage-script.js`）。宿主唯一必须调用的是 `initProvidersBridge(getCtx)`，它从 dsh 启动钩子（`bootDshRuntime`）运行，因此重启后的宿主与首次启动的接线完全一致；引擎接缝不可用时它会抛错，因为接入的引擎是唯一运行时形态。

本包没有自己的配置。它读写的位置：

| 位置 | 作用 |
|---|---|
| `ctx.providers`（agent 接缝） | 持久的 provider 行与所有写入。`@lucky/dsh-providers` 以 `llm-pi-ai` settings section、credential store 与 llm registry 实现它。 |
| dsh settings section `llm-pi-ai` | 持久 provider 档案——endpoint、protocol、模型行、credential-ref 名称。stock Models 页面编辑同一 section；接缝监听它。 |
| dsh credential store | provider 密钥，位于约定 ref `<PROVIDER_ID>_API_KEY`（`key-ref.js` 的 `deriveKeyRef`） |
| `~/.lucky/config.json` → `models.providers` | 访问时合并的只读种子；引擎行按 key 覆盖它 |
| `~/.lucky/config.json` → `providerUsage` | 按 provider 的 usage-script 配置，由 providers 路由写入，不由本包写入 |
| `~/.lucky/provider-models.json` | 引擎适配器的 sidecar：其 provider section 携带不了的行（非 chat 模型、provider 图标）。本包把它作为合并来源读取；写入归适配器。 |
| `~/.lucky/providers.json` | 遗留。首次启动经接缝导入一次后删除——不保留回退读取路径 |

### @lucky/providers 提供什么

- **合并视图。** `getEffectiveProviders()` 按 key 合并：`config.json` 种子 → 引擎快照（优先）→ 引擎适配器自带的路由（只读行，仅在无种子/本地行遮蔽时加入）。每行都带 `source: 'seed' | 'local' | 'default'`，UI 据此判断哪些行可编辑。`getEffectiveModelConfig("provider/model")` 解析单条模型行，并报告它来自哪个 provider 与 source。
- **全局默认模型。** `getGlobalDefaultModel()` 读取引擎自己的 `agentDefaultModel` 选择（返回 `provider/model`），`setGlobalDefaultModel(modelId)` 经引擎的 `saveSelection` 移动它——与 dsh 模型选择器同一个调用。lucky 不保留副本：选择器、健康行与未绑定会话的一轮对话都读同一个访问器，因此不会互相矛盾。
- **容量绝不臆造。** 模型行只报告 provider 档案声明的内容；没声明的就不带，默认值留给引擎（pi-ai section 解析自己的 `defaultContextWindow` / `defaultMaxTokens`）。有数字时消费者才读——路由已经是 `?? 0` / `?? null`——控制台的容量字段宁可为空，也不显示没人配置过的数字。旧协议拼写（`anthropic-messages`、`openai`、`ollama`）在这里别名到 cc-switch 词汇，迁移前的数据继续可用。
- **写透 CRUD。** `addProvider(name, payload)` / `updateProvider(name, payload)` 用 `ProvidersRecordSchema` 校验（坏输入抛 `ZodError`，重名抛 `Provider "x" already exists`），提交到快照、通知监听者，然后调用接缝。`deleteProvider(name)` 删除该行并调用接缝的 `remove`，由它 unset 引擎的 section 条目。
- **变更通知。** `providersVersion()` 是单调的变更计数器，API 缓存把它折进 key（`providers.json` 已不存在，不再用文件 mtime）；`onStoreChange(cb)` 订阅程序化写入与引擎接缝刷新。
- **带认证的探针。** `fetchProviderModels(baseUrl, apiKey, api, apiKeyField)` 先试 `<base>/models`，base 不是 `/v1` 路径时重试 `<base>/v1/models`，解析 `data[].id`（或 `models[]`），返回 `{ok:true, models, resolvedBaseUrl}` 或 `{ok:false, error}`——它从不抛错，向导可以告警并回退到手工输入。认证头跟随协议：`Authorization: Bearer`（Anthropic 且 `apiKeyField` 不是 `ANTHROPIC_AUTH_TOKEN` 时用 `x-api-key`）、原生 Gemini 用 `x-goog-api-key`、没有密钥时完全不带认证头。
- **目录。** `fetchCatalog(baseUrl, adapter, signal)` 把 OpenAI、Anthropic 的 `/v1/models` 自定义来源归一为同一形状；`fetchCatalogCached` 加 1 小时内存 TTL 与 single-flight（失败永不缓存）；`searchCatalog(catalog, query)` 本地过滤；`catalogToProvider(providerId, provider, modelId)` 构造添加表单预填（modalities、cost、context window、tool-call 标记）；`catalogDetail(source, providerId, modelId?)` 组装单 provider 预览（`presets` 读 cc-switch 预置，缺失时回退内置预置表；openai/anthropic 读缓存转储），兄弟模型上限 50。
- **预置表。** `PROVIDER_PRESETS`（cc-switch 移植：id、endpoint、protocol、env-var 提示、key field、品牌图、category）、`CURATED_MODELS`（探针失败时按 provider 的静态回退列表）、`getPreset(id)`、`ROUTE_PRESET_ALIAS`（宿主路由 id → 携带该路由品牌事实的预置）。`ccSwitchPresets()` 读取已安装的 cc-switch 二进制（`%LOCALAPPDATA%\Programs\CC Switch\cc-switch.exe` 或 `CC_SWITCH_EXE`），用安全的字面量解析器在内存中解码其 Brotli JS 分块，只抽取白名单预置字段并按名称去重；`ccSwitchIcon(slug)` 解析其内联 SVG 与内嵌图片资源。
- **Coding-plan 配额。** `detectCodingPlanProvider(baseUrl)` 按有序子串把配置的 endpoint 映射到八个 provider 之一；`getCodingPlanQuota(creds, signal)` 查询并返回 `{success, tiers[], credentialStatus, credentialMessage, error, queriedAt}`。`codingPlanUsageFor(baseUrl)` 返回新添加 provider 时应播种的 `usage_script` 行（`templateType: 'token_plan'`、空 `code`），无需配置即可查询。
- **账户余额。** `detectBalanceProvider(baseUrl)` 按有序子串把配置的 endpoint 映射到六个厂商之一；`getBalance(baseUrl, apiKey, signal)` 用 provider 自己的密钥查询该厂商固定余额端点，直接返回用量行。
- **脚本化用量。** `queryProviderUsage(provider, script, signal)` 分派：`token_plan` 模板由原生 coding-plan 查询回答，`balance` 由原生余额查询回答，其余模板运行 provider 自己的 JS。`executeUsageScript` 是执行器，带 URL 校验（`validateBaseUrl`、`validateRequestUrl`、`isLoopbackHost`）与 `UsageTransientError`，把可重试的传输失败与屏幕上的确定性失败分开。

### 可观察的成功与失败

经 `addProvider` 写入的 provider 立即出现在合并视图；接缝把它落到引擎的 provider 存储，适配器写入完成后 stock Models 页面即可看到，密钥落在其约定 ref 下，Models 页面无需额外接线即可解析。引擎侧编辑（Models 页面、密钥轮换、适配器注册新路由）经接缝的 watch 到达并刷新快照；没有变化的刷新不会 bump 版本。

引擎 provider 存储拒绝的写入会被记录（`provider write rejected`），持续失败的密钥写入由适配器记录；两种情况内存快照都保留改动，直到下次启动重读接缝。损坏的 `providers.json` 记录告警、不导入任何内容，然后照常删除。刷新失败保留上一份快照，而不是清空行。

配额查询刻意区分两类失败：传输失败、超时或响应体读取中断会抛错，调用方可以重试并保留上一个好值；缺凭据、未知主机、认证拒绝、非 2xx 或厂商业务错误以 `success: false` 加各自消息返回。`notFound` 结果不带 `queriedAt`。Volcengine 查询需要账户的 AccessKey ID/Secret（不是推理密钥），并把“签名 OK 但没有订阅”与认证失败分开报告。

用量脚本自身从不做 I/O：脚本求值为 `{request, extractor}`，宿主发送请求并用解析后的响应调用 extractor。每次求值跑在 worker 线程里，CPU 预算 5 秒（同步循环用 `node:vm` 超时，worker 终止兜底），请求超时夹在 2–30 秒，结果离开前逐字段校验。请求 URL 必须是 HTTPS（loopback 例外），且除非模板是 `custom`，必须与 base URL 同 host 同 port——SSRF 防护。数组元素格式错误时消息里带下标。

-----

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内部 —— 点击展开</summary>

本节说明存储、桥接与查询如何组成；可观察行为已在[使用本包](#use-this-package)完整覆盖。

### 设计理念

本包只有一个核心理念：agent 引擎是事实来源，lucky 的快照是可重建的投影。快照是 `Record<string, { provider, readOnly }>` 加一个监听者集合。`initProvidersBridge(getCtx)` 把 `ctx.providers.list()` 读入快照，并按运行时 generation 订阅一次接缝的 `watch`，因此受监管的引擎重启会在启动钩子里重新接线。所有读取保持同步——请求路径上从不 await 接缝。

第二个理念：接缝的行类型携带持久的一半，lucky 额外的 provider 字段结构化地随行传递——写入时把 lucky 完整的 `Provider`（图标、category、apiKeyField、`meta`）作为 `AgentProviderRow` 传过去，dsh 适配器持久化其 section 能携带的部分，其余留在 lucky 的 sidecar；读回时适配器的行叠加在 sidecar 上，provider 级图标与非 chat 模型行因此能在引擎往返中存活。

投影本身归适配器（`@lucky/dsh-providers/src/section-profile.ts`）：模型行整行传递，pi-ai 未声明的字段——模型的 `output` modalities、cost、生成 `url`——进入 section 并在下次启动时回来。section 的 schemastery schema 保留它未声明的键（dsh 的 pi-ai 校验器只拒绝*已声明*字段的坏值），这才使整行传递成立；只有 pi-ai 拼写不同的字段被压缩（`input` 压到 `text`/`image`，`effort` 压到 `reasoningEfforts`）。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 快照、引擎桥（`initProvidersBridge`）、合并视图、CRUD、`/models` 探针、自定义 `/v1/models` 目录及其缓存 |
| [`src/key-ref.ts`](src/key-ref.ts) | credential-ref 约定（`deriveKeyRef`），本包与适配器共用 |
| [`src/presets.ts`](src/presets.ts) | 精选预置表、精选模型回退列表、`getPreset`、`ROUTE_PRESET_ALIAS` |
| [`src/cc-switch.ts`](src/cc-switch.ts) | 已安装 cc-switch 二进制提取器：安全 JS 字面量解析、预置映射、图标解析与按 mtime 缓存的缓存 |
| [`src/coding-plan.ts`](src/coding-plan.ts) | 八个 coding-plan provider：识别、按厂商解析响应、Volcengine SigV4 签名、`getCodingPlanQuota` |
| [`src/balance.ts`](src/balance.ts) | 六个余额厂商：识别、按厂商解析响应、`getBalance` |
| [`src/usage-query.ts`](src/usage-query.ts) | 分派器——原生 coding-plan/余额查询 vs provider 自己的脚本——以及用量行形状 |
| [`src/usage-script.ts`](src/usage-script.ts) | 脚本执行器：变量替换、URL 校验、worker + `node:vm` 沙箱、结果校验 |
| [`src/balance.selfcheck.mts`](src/balance.selfcheck.mts) | 余额识别与解析器的 `node:test` 检查 |
| [`src/coding-plan.selfcheck.mts`](src/coding-plan.selfcheck.mts) | 解析器与 Volcengine 签名的 `node:test` 检查 |
| [`src/usage-script.selfcheck.mts`](src/usage-script.selfcheck.mts) | 替换、URL 防护与结果校验的 `node:test` 检查 |

### 快照与它的持久归宿

`initProvidersBridge(getCtx)` 在启动时做一个判断：如果 `~/.lucky/providers.json` 存在，就把每个 provider 经接缝导入（`add` + `setApiKey`）并删除该文件（连同 `.bak`）——一次性迁移，之后不保留回退读取路径。否则先播种 sidecar 合并来源（每个仅存在于 sidecar 的 provider 通过 `ctx.credentials` 解析密钥），再读接缝。两条路径都汇入同一次刷新：采纳每条引擎行，叠加 sidecar 的行与 provider 级字段，并在接缝没有对应行时补上仅存在于 sidecar 的 provider（模型全部非 chat 的 provider）。产生的 JSON 没变化的刷新不 bump 版本。

`ensureWatch` 按运行时 generation 只订阅一次 `ctx.providers.watch`。Cordis 每次访问服务都给出新的可追踪代理，受监管重启会重跑启动钩子，所以订阅以 `getAgentRuntimeInfo().generation` 为键，绝不按服务对象——与 MCP relay 同一模式。接缝背后的适配器负责事件扇出：dsh 实现监听 pi-ai section、`llm/adapters-updated` 与 `credentials/record-updated`，重读其行并调用监听者。

### 合并视图

`getEffectiveProviders()` 把 `config.json` 的 `models.providers` 作为种子，叠加引擎快照的可写行，再加入适配器自带的行（仅补无行遮蔽的 id）。最后两遍收尾：品牌回退（没有图标的行用 `getPreset(name)` 的图——引擎接缝不为本地行携带图标字段），然后 api 别名。模型级合并按 id：引擎模型逐字段覆盖同 id 种子模型；引擎行完全没有模型时保留种子的列表。

适配器自带的路由也走接缝，以 `readOnly: true` 行出现：注册路由来自引擎的 llm registry，路由档案来自它自己的 settings section，密钥来自 credential store，只有呈现信息（图标、主页、category）来自精选预置——结构化地挂在行上，因为 contract 没有呈现槽位。没有变化的快照不 bump 版本。

### 目录访问

`fetchCatalog` 接受 `openai | anthropic`，把 `/v1/models` 响应归一为 provider→models 映射；这类适配器只带 id，因此其条目没有价格或窗口字段，由用户补填。`fetchCatalogCached` 以 `adapter:baseUrl` 为 key，带 `CATALOG_TTL_MS`（1 小时）与 single-flight；失败的拉取永不缓存。`catalogDetail` 对 `presets` 适配器读 cc-switch 预置（缺失时回退内置表，无网络），对 openai/anthropic 来源用缓存转储，并在 provider 的 doc/docs、website、icon/logo 字段中取第一个绝对 URL。

### 用量查询与脚本沙箱

分派器是两个原生分支加脚本：`token_plan` 走 coding-plan 查询（脚本设置了凭据覆盖时读它），`balance` 走余额查询（读 provider 自己的密钥——该模板下模态框隐藏覆盖字段，与 cc-switch 一致），其余运行 provider 的脚本。非空时脚本值覆盖 provider 自己的值，base URL 去掉尾部斜杠，`{{baseUrl}}/path` 不会出现双斜杠。执行器在宿主侧替换 `{{apiKey}}` / `{{baseUrl}}` / `{{accessToken}}` / `{{userId}}`——占位符绝不出现在可能外泄它们的脚本中——然后每个阶段一个 worker（先 `request`，后 `response`）。worker 源码是字符串，因此执行器作为单文件发布，旁边没有构建产物。URL 被拒或脚本结果错误时，中文错误文案会原样到达用户；这些消息是 UI 的契约。

Volcengine 路径是用账户 AccessKey 对签名的控制面 OpenAPI 调用，签名有三处偏离标准 SigV4，且不能被归一掉：未排序的 canonical-header 列表、不带 `AWS4` 前缀的 `HMAC-SHA256` 算法串、以 `request` 结尾的 credential scope。canonical query string 在签名与 URL 中逐字使用，二者不会漂移。先探测 Agent Plan 再探测 Coding Plan，配额非正数表示“未订阅”——穿透就是这样被识别的。`AFPDaily` 有意跳过，与厂商控制台一致。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [Providers 领域](../README.md) —— 本包如何与 TTS、usage、Live2D 领域并排。
- [`@lucky/dsh-providers`](../../../plugins/lucky-providers/README.zh.md) —— 本包消费的 `AgentProvidersService` 接缝的 dsh 实现。
- [`agent/contract`](../../agent/contract/src/index.ts) —— `AgentProvidersService` 契约与行类型。
- [`api/routes/core/provider.ts`](../../api/server/src/routes/core/provider.ts)—— HTTP 表面：list、catalog、catalog detail、sources、search、presets、CRUD、`/usage`、`/usage/test`、`/default`。
- [`api/routes/core/model.ts`](../../api/server/src/routes/core/model.ts) —— `GET /api/v1/models`，基于合并视图，按 `providersVersion()` 版本化。
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts) —— `Provider` / `Model` / `UsageScript` schema、`TEMPLATE_TYPES`、`CODING_PLAN_PROVIDERS`、`PROVIDER_CATEGORIES`、`PROVIDER_API_KEY_FIELDS`。
- [`registry/index.ts`](../../registry/registry/src/index.ts) —— catalog 路由解析的 registry 来源（`presets`、`openai`、`anthropic`）。
- [`dsh/core/loop.ts`](../../dsh/core/src/loop.ts) —— 按会话解析模型并写入 usage 行的消费者。
- [`usage/usage/README.zh.md`](../../usage/usage/README.zh.md) —— 记录已解析模型成本的账本。

-----

<a id="model-experience"></a>
## 模型侧体验

无——没有提示词表面。本包暴露的模型行与凭据由引擎的 llm adapter 在调用时解析；包本身不添加提示词、消息、工具或模型调用。

#### KV Cache 影响

无——这里没有任何内容进入请求前缀。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了 provider 行、目录浏览或配额查询何时不合适。它们是当前的包约束，不是任务清单。

- **快照的新鲜度取决于接缝的 watch** —— 不提供 `watch` 的引擎会让合并视图冻结在启动读取那一刻，直到下次启动。dsh 适配器总是提供。
- **非 chat 行住在 sidecar，不在引擎存储** —— pi-ai 只接受 text/image modalities，非 chat 模型行（tts / image / video / embedding）永远无法声明在 section 里；适配器把它保存在 `~/.lucky/provider-models.json`，本包在启动与写入时合并回来。
- **`config.json` 的 provider 种子是历史包袱** —— 已无任何代码写 `models.providers`，且同 id 的种子行会让适配器自带的路由完全不出现，因为快照只补无人占用的 id。
- **预置 id 是 lucky 的，不是上游的** —— 表刻意保留 lucky 的 id 与图标名，上游改名不会让配置变孤儿；这意味着盲目从上游重新同步会破坏图标或 id。
- **智谱 Team 无法按 URL 识别** —— 它与个人版共享 base URL，必须显式指定（`codingPlanProvider: 'zhipu_team'`）并提供组织与项目 id，否则查询以 `not_found` 拒绝。
- **已知 coding plan 只有八个** —— `detectCodingPlanProvider` 是有序子串扫描；其它宿主回答 `Unknown coding plan provider`，套餐端点迁移时要在代码里加规则，而不是配置。
- **目录缓存是进程内的，永不主动失效** —— 每个 `adapter:baseUrl` 一小时 TTL，没有公开的失效调用，修正后的上游转储只能在过期或进程重启后可见。

<a id="dev-note"></a>
### 维护者注记

<details>
<summary>维护上下文 —— 点击展开</summary>

本注记是维护者的工作上下文，明确非权威——已发布行为与限制以上文各节和代码为准。

- 引擎接缝是唯一的持久路径：新的持久 provider 字段应进入 contract 的行类型与适配器的投影，绝不另建 lucky 侧存储。只活在内存里的字段会在下次冷启动时丢失，且无人察觉。
- 快照的 `readOnly` 位把适配器自带的路由挡在可写 CRUD 路径之外；新的引擎适配器如果自带路由，必须设置它，否则控制台会允许编辑一条无法持久化的行。
- `deriveKeyRef` 刻意经 `key-ref.js` 共享：适配器按该 ref 写密钥，本包按同一规则解析仅存在于 sidecar 的 provider 的密钥。两份实现必然漂移。

</details>
