---
description: "lucky 模型设置背后的 provider 存储、预置表与用量查询，供选择 provider、浏览目录，或排查某条路由、密钥、配额为何如此读取的用户与维护者阅读。"
kind: "package-reference"
---

# @lucky/providers

[English](README.md) | 中文

## 概述

使用本包可获得应用可能访问的 LLM provider 与模型的统一合并视图、引导向导与目录浏览所渲染的预置表，以及 provider 卡片背后的用量查询（编程套餐配额、各 provider 自己的脚本）。持久事实属于 dsh：provider 配置存放在 `llm-pi-ai` settings 区段，密钥存放在凭据存储中；本包在内存里维护 lucky 形态的存储，将每次变更投影到该区段，并把区段的编辑采纳回来。它不发起模型调用，也不持有自己的密钥，其 `config.json` 种子是只读的——真正跑一轮对话请走 dsh 自己的 llm 服务，而不是这里。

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

所有消费方都通过合并视图读取 provider 与模型，而不是直接读文件：dsh 循环解析某个 session 的模型、chat 路由解析主模型、TTS 注册表构建引擎、用量账本解析模型价格、设置控制台渲染列表——全部来自 `getEffectiveProviders()` / `getEffectiveModelConfig()`。写入方向相反：`addProvider` / `updateProvider` / `deleteProvider` 更新内存存储，并把该行投影到 settings 区段与凭据存储，这正是 dsh 原生 Models 页面渲染和编辑的内容。

### 何时选择

当消费方需要有效 provider/模型列表、provider 的 `/models` 探测、models.dev 目录浏览或用量/编程套餐查询时，选择本包。不要用它调用模型（那是 dsh 的 llm adapter）、不要用它持久化 provider 配置（settings 区段拥有它）、也不要用它保存密钥（凭据存储负责）。预置表是静态数据——只需要选择器行的消费方导入 `presets.js` 即可，不必更多。

### 挂载与配置

这是一个普通的工作区模块，不是 Cordis 插件：按需导入子路径（`@lucky/providers`、`/presets.js`、`/coding-plan.js`、`/usage-query.js`、`/usage-script.js`）。宿主唯一必须调用的是 `initProvidersBridge(getCtx)`，它由 dsh 启动钩子（`bootDshRuntime`）调用，因此重启后的宿主会与首次启动一样重新桥接；没有宿主时它会抛错，因为区段是唯一的运行时形态。

本包自身不接收任何配置。它读写的位置：

| 位置 | 作用 |
|---|---|
| dsh settings 区段 `llm-pi-ai` | 持久的 provider 配置——端点、协议、模型行、凭据引用名。dsh 原生 Models 页面编辑同一区段，桥接通过 `settings/updated` 跟随它。 |
| dsh 凭据存储 | provider 密钥，位于约定引用 `<PROVIDER_ID>_API_KEY` 之下（大写，非字母数字折叠为 `_`） |
| `~/.lucky/config.json` → `models.providers` | 只读种子，在访问时合并；本地存储按 key 覆盖它 |
| `~/.lucky/config.json` → `providerUsage` | 各 provider 的用量脚本配置，由 providers 路由写入，不由本包写入 |
| `~/.lucky/providers.json` | 遗留文件。首次启动时一次性导入区段，随后删除——不再保留任何回退读取路径 |

### 本包提供什么

- **合并视图。** `getEffectiveProviders()` 按 key 合并 `config.json` 种子 → 内存存储（胜出）→ 宿主 adapter 自带路由（只读行，仅在没有任何 seed/local 行遮蔽该 id 时加入）。每一行都带 `source: 'seed' | 'local' | 'default'`，UI 据此判断哪些行可编辑。`getEffectiveModelConfig("provider/model")` 解析单个模型行，并报告它来自哪个 provider 与哪个来源。
- **在收口处补齐容量默认值。** 输入包含 `text` 但未声明上下文窗口的行会补上 `DEFAULT_CONTEXT_WINDOW`（1,000,000）——即 dsh 自己的默认值——任何消费方都不必自造兜底。输出预算不补：dsh 把已声明的 `maxTokens` 当作每次请求的参数，因此合并视图不把它交给控制台写回（`DEFAULT_MAX_TOKENS` 仍作为投影扣下、heal 清除的那个补出值存在）。遗留协议写法（`anthropic-messages`、`openai`、`ollama`）在此处别名到 cc-switch 词汇表，迁移前的行因此继续可用。
- **带写穿的 CRUD。** `addProvider(name, payload)` / `updateProvider(name, payload)` 通过 `ProvidersRecordSchema` 解析载荷（输入非法抛 `ZodError`，重复 id 抛 `Provider "x" already exists`），提交到内存、通知监听者，然后投影到区段 + 凭据存储。`deleteProvider(name)` 会移除区段中的对应行。
- **变更通知。** `providersVersion()` 是单调递增的变更计数器，API 缓存把它折进缓存键（遗留的文件 mtime 随 `providers.json` 一起消失）；`onStoreChange(cb)` 同时订阅程序化写入与 Models 页面桥接带来的变更。
- **带鉴权的探测。** `fetchProviderModels(baseUrl, apiKey, api, apiKeyField)` 先试 `<base>/models`，当 base 本身不是 `/v1` 路径时重试 `<base>/v1/models`，解析 `data[].id`（或 `models[]`），返回 `{ok:true, models, resolvedBaseUrl}` 或 `{ok:false, error}`——它从不抛错，向导因此可以警告并回退到手动录入。鉴权头按协议区分：`Authorization: Bearer`（对 `apiKeyField` 非 `ANTHROPIC_AUTH_TOKEN` 的 Anthropic provider 改用 `x-api-key`）、原生 Gemini 用 `x-goog-api-key`、无密钥时完全不发送鉴权头。
- **目录。** `fetchCatalog(baseUrl, adapter, signal)` 把 models.dev、OpenAI 与 Anthropic 三种来源归一成同一种形状；`fetchCatalogCached` 加上 1 小时内存 TTL 与单飞（失败永不被缓存）；`searchCatalog(catalog, query)` 本地过滤；`catalogToProvider(providerId, provider, modelId)` 构造新增表单的预填（模态、成本、上下文窗口、工具调用标记）；`catalogDetail(source, providerId, modelId?)` 组装单个 provider 预览，兄弟模型列表上限 50 条。
- **预置表。** `PROVIDER_PRESETS`（cc-switch 移植：id、端点、协议、环境变量提示、密钥字段、品牌图标、分类）、`CURATED_MODELS`（实时探测失败时的静态兜底模型列表）、`getPreset(id)`，以及 `ROUTE_PRESET_ALIAS`（宿主路由 id → 携带该路由品牌事实的精选预置）。
- **编程套餐配额。** `detectCodingPlanProvider(baseUrl)` 按有序子串把配置的端点映射到八个 provider 之一；`getCodingPlanQuota(creds, signal)` 查询它并返回 `{success, tiers[], credentialStatus, credentialMessage, error, queriedAt}`。`codingPlanUsageFor(baseUrl)` 返回应种到新加 provider 上的 `usage_script` 行（`templateType: 'token_plan'`、`code` 为空），使其无需任何设置即可查询。
- **账户余额。** `detectBalanceProvider(baseUrl)` 按有序子串把配置的端点映射到六个供应商之一；`getBalance(baseUrl, apiKey, signal)` 用 provider 自己的 key 查询该供应商固定的余额端点，直接返回用量行。
- **脚本化用量。** `queryProviderUsage(provider, script, signal)` 负责分发：`token_plan` 模板由原生编程套餐查询回答，`balance` 由原生余额查询回答，其他模板运行 provider 自己的 JS。`executeUsageScript` 是执行器，配合 URL 校验器（`validateBaseUrl`、`validateRequestUrl`、`isLoopbackHost`）与 `UsageTransientError`，把可重试的传输失败与需要上屏的确定性失败分开。

### 可观测的成功与失败

通过 `addProvider` 写入的 provider 行会立即出现在合并视图中，并在投影后出现在 dsh 原生 Models 页面；密钥落在其约定引用之下，Models 页面的行无需额外接线即可解析到它。Models 页面的编辑经 `settings/updated` 处理器进入存储——除非该行与自身投影一致（这种情况会被跳过）。指向无密钥本地端点（ollama、LM Studio）的请求依然能完成鉴权：桥接会在该 provider 的引用下种入占位符 `unused`，因为 pi-ai adapter 在调用时拒绝空密钥。

被 settings 区段拒绝的写入会记日志（`section write rejected`），持续失败的凭据写入也会记日志（`credential write failed`）；两种情况下内存存储都保留该变更，直到下次启动重新采纳区段。损坏的 `providers.json` 记一条警告、不导入任何内容，随后与其他情况一样被删除。`refreshDshDefaults` 失败只记 debug 日志，并保留上一份快照，而不是清空默认行。

配额查询有意区分两类失败：传输失败、超时或响应体读取中断会抛错，调用方因此可以重试并保留上次的良好值；凭据缺失、未知主机、鉴权被拒、非 2xx 或厂商业务错误则以 `success: false` 连同自身消息返回。`notFound` 结果不携带 `queriedAt`。Volcengine 查询需要账号的 AccessKey ID/Secret 而非推理密钥，并把「签名正常但无订阅」与鉴权失败分别报告。

用量脚本自身从不做 I/O：脚本求值为 `{request, extractor}`，由宿主发送请求并把解析后的响应交给 extractor。每次求值都在 worker 线程中运行，CPU 预算 5 秒（同步循环由 `node:vm` 超时中断，worker 终止是兜底），请求超时被夹在 2–30 秒之间，结果在离开前逐字段校验。请求 URL 必须是 HTTPS（loopback 除外），且除非模板为 `custom`，还须与 base URL 同主机同端口——这就是 SSRF 防护。数组元素非法时，错误消息会带上其下标。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

本节解释存储、桥接与查询是如何搭起来的；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

本包只持有一个主张：dsh 的 settings 区段是事实来源，lucky 的存储是可重建的投影。其余都由此推出。存储是一个 `Record<string, Provider>` 加一组监听者；桥接双向保持同步——写入会投影进区段（先凭据、后区段，因为区段写入才是唤醒采纳处理器的信号，而采纳时会按引用解析凭据），区段变更则逐 provider 采纳回来。

第二个主张是投影只在一个方向上是有损的：它把模型行整体带过去，因此 pi-ai 未声明的字段——模型的 `output` 模态、成本、生成用 `url`——会进入区段，并在下次启动时被读回。区段的 schemastery schema 会保留它未声明的 key（dsh 的 pi-ai 校验器只拒绝*已声明*字段的非法取值），这是可行的前提；只有当 pi-ai 对某字段另有拼写时行才会被改写（`input` 归约为 `text`/`image`，`effort` 映射为 `reasoningEfforts`）。真正只存在于内存的是 provider 级的展示字段——icon、category、website——投影从不写它们，因此 `adoptProfile` 从内存中已有的记录出发叠加区段，再把投影丢弃的行（非对话类型）追加回来。effort 的往返是同一不对称性：已声明的 `reasoningEfforts` 字典（或 `false`）会映射回 schema 的 `effort` 标记，使重新投影保持稳定。

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 存储、dsh settings/凭据桥接、合并视图、CRUD、`/models` 探测、models.dev 目录及其缓存 |
| [`src/section-profile.ts`](src/section-profile.ts) | 纯写入侧投影：`chatRows`、`desiredProfile`、pi-ai 行/配置形状、凭据引用约定 |
| [`src/presets.ts`](src/presets.ts) | 精选预置表、精选模型兜底列表、`getPreset`、`ROUTE_PRESET_ALIAS` |
| [`src/coding-plan.ts`](src/coding-plan.ts) | 八个编程套餐 provider：识别、各厂商响应解析、Volcengine SigV4 签名、`getCodingPlanQuota` |
| [`src/balance.ts`](src/balance.ts) | 六个余额供应商：识别、各厂商响应解析、`getBalance` |
| [`src/usage-query.ts`](src/usage-query.ts) | 分发器——原生编程套餐与余额查询 vs. provider 自己的脚本——以及用量行形状 |
| [`src/usage-script.ts`](src/usage-script.ts) | 脚本执行器：变量替换、URL 校验、worker + `node:vm` 沙箱、结果校验 |
| [`src/balance.selfcheck.mts`](src/balance.selfcheck.mts) | 针对余额识别与解析器的 `node:test` 检查 |
| [`src/coding-plan.selfcheck.mts`](src/coding-plan.selfcheck.mts) | 针对解析器与 Volcengine 签名的 `node:test` 检查 |
| [`src/usage-script.selfcheck.mts`](src/usage-script.selfcheck.mts) | 针对变量替换、URL 守卫与结果校验的 `node:test` 检查 |

### 存储与其持久归宿

`initProvidersBridge(getCtx)` 在启动时只做一个决策：若 `~/.lucky/providers.json` 存在，就把其中每个 provider 导入区段、投影，然后删除该文件（连同其 `.bak`）——一次性迁移，不留下回退读取路径。否则它把区段采纳进内存。随后它跟随 `llm-pi-ai` 的 `settings/updated`：消失的 key 从存储中删除，与自身投影不同的区段行被采纳（与投影一致的行被跳过，桥接因此不会与自己的写入互相拉扯）。另一个处理器在任何*其他*区段变更时刷新 adapter 自带快照，`llm/adapters-updated` 也会刷新它。

可对话行的投影在 `chatRows` 中：仅文本输入与文本输出，`input` 归约为 `text`/`image`，行整体写入（`output`/`cost`/`url` 随之进入区段），并附上 effort 声明——在协议的 effort 词汇表属于协议级时使用共享档位字典（Responses 的 `reasoning.effort`、Anthropic 自适应 `effort`），在 schema 退出项上为 `false`，而在本地 openai-completions 端点上*什么都不声明*（pi-ai 对这些网关不提供能力信息，「不做声明」才是诚实的答案）。`EFFORT_LEVELS` 把 `off` 映射为空的线上值——pi-ai 把缺失的条目读作「支持，但不发送任何值」。

`maxTokens` 是唯一被投影扣下的补齐容量：dsh 把已声明的 `maxTokens` 当作该模型的每次请求默认值并在每次调用时发送，而从它自身目录或路由 `defaultMaxTokens` 继承来的值只是能力、永不发送。lucky 补出的 256,000 既不是模型的真实上限、也不是任何人的选择，因此留给 dsh——声明它等于向智谱编程端点（上限 131,072）索要一个它拒绝的输出预算，每一轮都变成 `400 INVALID_REQUEST`。真实上限（目录里的，或人填的）仍会被声明。

由于声明是写进区段的字典，漂移是可能的：启动时还会跑一次性修复，重写声明缺失或过时的行，正确的行保持不动。`effortsKey` 给出与顺序无关的相等形式，因为字典键序不携带含义。

### 合并视图

`getEffectiveProviders()` 以 `config.json` 的 `models.providers` 为种子，叠加存储，再为没有任何行遮蔽的 id 补上 adapter 自带快照。两趟收尾：先是品牌兜底（对进入视图却没有图标的行使用 `getPreset(name)` 的品牌图——settings 桥接不携带 icon 字段），然后逐行补容量、别名化 api。模型级合并按 id 进行：同 id 的存储模型逐字段覆盖种子模型，而完全没有模型的存储行保留种子的列表。

adapter 自带行（`refreshDshDefaults`）是快照而非实时读取，因为合并视图对所有消费方都是同步的：已注册路由来自 llm 注册表，路由的配置来自其可配置 provider 条目所指的 settings 区段（按 `settingsPath` 行进），密钥来自凭据存储，只有展示信息（品牌图、主页、分类）来自精选预置。未变化的快照不会推高版本号。

### 目录访问

`fetchCatalog` 接受 `modelsdev | openai | anthropic`，把两种形状都归一成 provider→models 映射；`/v1/models` 风格的 adapter 只带 id，因此其条目没有价格与窗口字段，需要用户自行补填。`fetchCatalogCached` 按 `adapter:baseUrl` 缓存一条记录，TTL 为 `CATALOG_TTL_MS`（1 小时）并单飞，因为 models.dev 的导出有数兆之巨；失败的抓取永不被缓存。`catalogDetail` 对 `presets` adapter 直接用精选表作答（无网络），其余情况用缓存导出，并在每个 provider 的 doc/docs、website、icon/logo 字段中优先取第一个绝对 URL。

### 用量查询与脚本沙箱

分发器是两个原生分支加脚本：`token_plan` 走编程套餐查询（脚本里设了凭据覆盖就用覆盖值），`balance` 走余额查询（只读 provider 自己的 key——该模板下弹窗隐藏覆盖字段，与 cc-switch 一致），其他一律运行 provider 的脚本。脚本值非空时覆盖 provider 自身的值，base URL 会去掉尾部斜杠，使 `{{baseUrl}}/path` 永不出现双斜杠。执行器在宿主侧替换 `{{apiKey}}` / `{{baseUrl}}` / `{{accessToken}}` / `{{userId}}`——占位符因此不会出现在可能把它们外泄出去的脚本里——然后每个阶段（`request`，随后 `response`）各跑一个 worker。worker 源码是字符串，执行器因此是单文件交付，不带构建产物。URL 被拒或脚本结果非法时，中文错误串会原样到达用户；这些消息就是 UI 的契约。

Volcengine 路径是一次用账号 AccessKey 对签名的控制面 OpenAPI 调用，其签名在三处偏离标准 SigV4，且绝不能被规范化掉：未排序的规范化头列表、不带 `AWS4` 前缀的 `HMAC-SHA256` 算法串，以及以 `request` 结尾的凭据作用域。规范化查询串同时用于签名与请求 URL，两者因此不可能漂移。先探测 Agent Plan、再探测 Coding Plan，配额非正表示「未订阅」——回退正是靠它被识别出来的。`AFPDaily` 被有意跳过，与厂商控制台保持一致。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [Providers 域](../README.md)——本包与 TTS、usage、Live2D 域之间的关系。
- [`api/routes/core/provider.ts`](../../api/server/src/routes/core/provider.ts)——HTTP 表面：列表、目录、目录详情、来源、搜索、预置、CRUD、`/usage`、`/usage/test`、`/default`。
- [`api/routes/core/model.ts`](../../api/server/src/routes/core/model.ts)——`GET /api/v1/models`，基于合并视图并由 `providersVersion()` 控制版本。
- [`settings/schemas.ts`](../../settings/settings/src/schemas.ts)——`Provider` / `Model` / `UsageScript` schema、`TEMPLATE_TYPES`、`CODING_PLAN_PROVIDERS`、`PROVIDER_CATEGORIES`、`PROVIDER_API_KEY_FIELDS`。
- [`registry/index.ts`](../../registry/registry/src/index.ts)——目录路由解析所依据的注册表来源（`presets`、`modelsdev`、`openai`、`anthropic`）。
- [`dsh/core/loop.ts`](../../dsh/core/src/loop.ts)——逐 session 解析模型并写入用量行的消费方。
- [`usage/usage/README.md`](../../usage/usage/README.md)——记录已解析模型价格的账本。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词表面。本包暴露的模型行与凭据是 dsh 的 llm adapter 在调用时解析的内容；本包自身不添加提示词、消息、工具或模型调用。

#### KV Cache 影响

无——这里没有任何内容进入请求前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了 provider 行、目录浏览或配额查询何时不适用。它们是当前的包约束，不是任务清单。

- **投影只承载可对话行**——pi-ai 只接受文本/图像模态，因此非对话模型行（tts / image / video / embedding）永远无法在区段中声明，只存在于内存存储中。冷启动会从区段重建存储，而区段是唯一的持久归宿。
- **`config.json` 的 provider 种子已是死重**——再没有任何代码写入 `models.providers`，而同 id 的种子行会让 adapter 自带路由完全不出现，因为快照只填补无人占用的 id。
- **两个写入方，一个区段**——Models 页面的编辑与程序化写入都落进存储；当某行与自身投影一致时桥接会跳过采纳，但写入与其投影之间发生的改动可能被采纳覆盖。
- **预置 id 属于 lucky 而非上游**——该表有意保留 lucky 的 id 与图标名，使上游改名永远不会让配置失联；这也意味着盲目从上游重新同步会破坏品牌图或 id。
- **Zhipu Team 无法靠 URL 识别**——它与个人套餐共用 base URL，必须显式指定（`codingPlanProvider: 'zhipu_team'`）并提供组织与项目 id，否则查询以 `not_found` 拒绝。
- **只识别八个编程套餐**——`detectCodingPlanProvider` 是有序子串扫描；其他主机会得到 `Unknown coding plan provider`，套餐端点迁移的 provider 需要在这里加规则，而不是加配置。
- **目录缓存是进程内且永不失效**——每个 `adapter:baseUrl` 一小时 TTL，没有公开的失效接口，因此上游修正过的导出只有在条目过期或进程重启后才可见。
- **本包只暴露子路径**——manifest 只导出 `./*.js` 子路径、没有根入口，裸写 `@lucky/providers` 会直接失败，而不是悄悄解析成空。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确非权威——已发布的行为与限制以上文各节与代码为准。

- `providers.ts` 的模块头注释仍写着 models.dev 目录「每次请求都重新抓取——无缓存」；而路由实际使用的是 `fetchCatalogCached`（1 小时 TTL、单飞），该注释已过时。
- 投影是脆弱的一半：新增模型字段必须经由 `chatRows` 写出、再由 `adoptProfile` 读回，不能只存在于 lucky 自己的 schema 里——投影跳过的字段会在下次冷启动时静默丢失。投影从不写入的 provider 级字段（icon/category/website）仍在采纳时从内存重新附上。
- `effort` 往返及其一次性修复的存在，是为了让存储的声明与投影保持同步；改动 `EFFORT_LEVELS` 或 `effortDeclaration` 时，应顺带确认该修复仍然收敛。

</details>
