---
description: "Lucky 的外部 MCP 配置面与 OAuth 流程 —— mcp.json 存储、连通性探针与 mcp_auth 工具 —— 面向接线和排查那些工具落到 ctx.tools 上的服务器的维护者。"
kind: "package-reference"
---

# @lucky/mcp

[English](README.md) | 中文

## Summary

`@lucky/mcp` 掌管外部 MCP 服务器除连接本身之外的一切。它读写两个配置源（`~/.lucky/mcp.json` 与 `config.json` 的 `mcpServers`），把每个条目翻译成一条挂载 spec，并把整个集合推送到内嵌 dsh 树上的 `luckyMcp` 服务；在那一侧，每个服务器由一个 `@deepseek-ai/dsh-mcp-client` 行实例负责连接、重连循环、工具注册与拆卸。它还承担两件连接本身做不到的事：一个请求作用域的连通性探针（一次 `initialize` POST），给出 dsh 行永远不会报告的真实裁定；以及 `mcp_auth` 工具背后的完整 OAuth 2.1 流程。它不包含 MCP **服务端**，也不包含 MCP 协议实现 —— lucky 只做客户端，协议工作属于 `dsh-mcp-client` 里那个被钉住版本的 `@modelcontextprotocol/sdk`。

## Table of Contents

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者注记](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本包自身不注册任何东西。启动钩子在宿主启动路径上调用 `loadExternalMcpTools()`，因此工具池会在第一个回合绑定工具目录之前完成挂载与收敛。HTTP 层（`/api/v1/mcp`）与设置面板驱动其余一切：新增、修改、删除、启停、测试，以及 OAuth 流程。

### 何时选用

只要 agent 需要像调用原生工具一样调用外部 MCP 服务器的工具，就该用它。除了"存在一个条目"之外没有别的开关：配置为空时不挂载任何东西，也不产生任何提示词文本。若需要的是 MCP **服务端**，请勿使用 —— 本包从不提供 MCP 服务，而 lucky 侧的服务端会是与 dsh-first 原则相悖的第二套机制。

### 挂载与配置

dsh 插件行由 bundle patch 声明，而非本包：

```yaml
- id: lucky-mcp
  name: '@lucky/dsh-mcp'
```

服务器来自两个存储中的任一个。`~/.lucky/mcp.json` 是设置窗口编辑的那个；`config.json` 的 `mcpServers` 映射播种同一集合，且对该窗口只读。同名冲突时 IPC 胜出。

```json
{
  "servers": [
    { "id": "github", "name": "github", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "…" } },
    { "id": "web", "name": "web", "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer …" } },
    { "id": "vendor", "name": "vendor", "url": "https://mcp.vendor.com/mcp", "auth": "oauth" }
  ],
  "disabled": []
}
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `id` | 取 `name` | 所有运行时映射、开关与路由寻址所用的稳定键 —— 改名时断开并重连的是正确的服务器，而不是遗留旧行、让它的工具悬空 |
| `name` | 必填 | 显示名，也是 dsh `serverName` 命名空间的来源 |
| `command` / `args` / `env` | — | stdio：可执行文件、参数、附加环境变量 |
| `url` / `headers` | — | Streamable HTTP：端点与静态请求头 |
| `auth` | — | `oauth` 会让该服务器停泊到 `mcp_auth` 完成；随后挂载携带存储的 `Authorization: Bearer` 头 |
| `disabled` | `[]` | 顶层条目 id 列表：保留在磁盘上但不挂载 |

`command` 若是一个 `http(s)` URL，会被当作遗留的远程端点读取，永不 spawn。在 Windows 上，裸 PATH 名（`npx`）会被包装成 `cmd /d /s /c …` —— MCP SDK 以 `shell: false` 启动 stdio 服务器，未包装的 shim 必然 `spawn npx ENOENT`。

### mcp 提供的能力

- **配置面。** `readMcpFile`（按 mtime 缓存）、`invalidateMcpFileCache`，以及 `setServerEnabled(id, enabled)` —— 原子重写 `mcp.json` 并收敛插件行的开关。
- **推送/拉取桥。** `loadExternalMcpTools()`、`refreshMcpServers()`、`connectServer(id)`、`disconnectServer(id)`、`cleanupMcpClients()`，以及读模型用的 `snapshotExternalServers()`。
- **比挂载更长命的凭据。** `oauthAuthorization(serverName)` 解析出当前可用的 `Bearer` 值（顺带就地刷新过期令牌）；`startMcpAuth(id)` / `triggerMcpAuth(serverName)` 运行交互式流程。
- **探针。** `@lucky/mcp/probe.js` 的 `probeRemoteMcp(url, headers)` —— 一次 `initialize` 往返，被分类为成功、超时、HTTP 状态、`needsAuth`（401/403）或应答畸形。
- **工具。** `@lucky/mcp/mcp-auth.tool.js` 的 `mcpAuthTool`，由 `@lucky/dsh-tools` 插件的 `src/mcp.ts` 注册到 `ctx.tools`。
- **路由共用的辅助函数。** `isHttpUrlCommand`、`winResolveCommand`、`needsAuthServers`、`isNeedsAuth`。

### 可观测的成功与失败

已挂载服务器的工具在第一个回合绑定之前就出现在 `ctx.tools` 上，名为 `mcp__<serverName>__<tool>`；`GET /api/v1/mcp` 会以 `connected` 状态和实时工具数报告它。完全没挂载上任何工具的启动只记一条 warn 而不失败：坏条目被跳过并在读模型中呈现，绝不阻塞 agent。

读模型把两个裁定折叠进同一行，因为单独任何一个都不诚实。dsh 行会急切地报告 `connected`（`failOnStartupError: false` 把握手失败留在它自己的重试循环里），所以 lucky 的探针裁定被叠在其上 —— 但一个**确凿注册了工具**的行是活的，陈旧的探针失败绝不能掩盖它。`neverProbed` 标记完全没有活动行的条目；`mounting` 标记仍在途中的挂载；401/403 报告 `needsAuth` 而非笼统的错误。

`POST /api/v1/mcp` 与 `PUT /api/v1/mcp/:id` 在保存时验证：远端条目 initialize 失败即回滚（502）—— 死端点永不落盘，修改则恢复上一份清单。`needs-auth` 停泊是设计状态而非握手失败，因此停泊的条目会被保留。stdio 条目保持"无论成败都保存"，以便就地修正坏命令。`POST /api/v1/mcp/:id/auth` 在后台启动流程并回答 `202`：浏览器等待最长五分钟，绝不能占用一个请求；面板在下次绘制时看到结果。

工具池的收敛上限是所有服务器合计 30 秒，而非每服务器 30 秒 —— dsh 行在超过上限后仍在后台重连，因此慢服务器拖延的是启动钩子，绝不是整个启动。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕 —— 点击展开</summary>

本节解释配置翻译、探针与 OAuth 如何拼合；可观测行为已在[使用本包](#use-this-package)中完整覆盖。

### 设计理念

- **配置在这边，连接在那边。** dsh 树拥有全部 socket、重连预算与工具注册；本包只拥有配置翻译与读模型。这正是死服务器无法阻塞回合的原因，也是这里不去复制 dsh 重连策略的原因。
- **按 id 寻址，而非按名字。** 所有运行时映射（`needsAuth`、`probeVerdicts`、挂载集合）都以稳定的 `id` 为键，因此 `PUT` 改名时断开并重连的是正确的服务器，而不是遗留旧行、让它的工具悬空。
- **结构化解析，而非 import。** `dsh-bridge.ts` 以结构化接口声明插件服务，并通过 `ctx.get('luckyMcp')` 解析。后端跨 tsx/dist 边界加载插件，直接 import 它的类会得到两份模块实例和一个失效的 `instanceof`。
- **探针保持请求作用域。** 用裸 `fetch` 加 `AbortSignal` 发一次 `POST initialize`，不用 SDK、不建传输、不留会话 —— 连通性裁定不该付出常驻连接的代价。
- **凭据在接缝处解析。** 实际挂载与 `/test` 路由都走 `oauthAuthorization`，因此已授权的服务器不会对着一个自己拼头的探针回 401。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置存储（读取/迁移/开关）、挂载 spec 翻译、生命周期、探针裁定读模型 |
| [`src/dsh-bridge.ts`](src/dsh-bridge.ts) | `luckyMcp` 服务解析与挂载推送 —— 任何失败都只记日志并返回 `undefined` |
| [`src/mcp-auth.tool.ts`](src/mcp-auth.tool.ts) | `mcp_auth` 工具定义：授权停泊的服务器，失败时列出其余停泊项 |
| [`src/oauth.ts`](src/oauth.ts) | SDK 的 `auth()` 所驱动的 `OAuthClientProvider`：发现、DCR、PKCE、回调服务器、令牌交换、刷新 |
| [`src/probe.ts`](src/probe.ts) | 一次 `initialize` 的连通性探针，失败分类返回 |

### 配置解析与挂载

`loadManagedServers()` 把两个存储合并成一张以 `id` 为键的映射，并在过程中规范化遗留条目（条目上的 `enabled: false` 原子迁移进顶层 `disabled` 列表；`command` 里装着 `http(s)` URL 的会变成 `url` spec）。随后 `toMountSpec()` 产出 dsh 形状：`serverName` 是显示名净化到 `[A-Za-z0-9_-]` 字符集并截断到 32 字符，净化后为空则记警告跳过该条目。没有存储令牌的 OAuth 条目落入 `needsAuth` 并解析为 `null` —— 服务器被明确停泊，而不是无凭据挂载。

`refreshMcpServers()` 与 `connectServer()` 在推送后重新探测远端条目，让读模型保持真实；`disconnectServer()` 摘掉一行并清除该 id 的探针裁定与停泊状态。

### OAuth

`oauth.ts` 是 hermes `mcp_oauth_manager.py` 的移植。发现阶段先试 RFC 9728 的受保护资源元数据并跟随 `authorization_servers[0]`，失败则退回 RFC 8414；SDK 的 `auth()` 驱动注册与 PKCE，而 provider 内联完成开浏览器与 localhost 回调，而不是走 SDK 的两步 `finishAuth`，因此 `auth()` 返回时令牌已保存。客户端注册必须挂在那次 `auth()` 调用上 —— 直接调用 `redirectToAuthorization` 会跳过 DCR 并死於 "No registered OAuth client"。

每个服务器在 `~/.lucky/mcp-tokens/` 下留四个文件：令牌记录（带由 `expires_in` 推出的绝对 `expires_at`）、已注册客户端、刷新所需的发现元数据、以及 PKCE verifier。`readAccessToken` 在读取时刷新过期令牌，且按服务器做单飞 —— 提供方可能对授权限速，且同一 refresh token 被呈现两次时可能作废整个族。刷新失败返回 `undefined` 并把存储记录留在原地；一旦重新授权判定它已死，SDK 会通过 `invalidateCredentials` 丢弃它。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

包级契约不够用时，读这些。

- [`plugins/lucky-mcp`](../../../plugins/lucky-mcp/src/index.ts) —— dsh 侧的 `luckyMcp` 服务：挂载集合、串行化收敛链，以及填充每份快照的工具名扫描。
- [`plugins/lucky-tools/src/mcp.ts`](../../../plugins/lucky-tools/src/mcp.ts) —— `mcp_auth` 在 `ctx.tools` 上的注册。
- [`@lucky/settings`](../../settings/settings/src/schemas.ts) —— `McpServerSpec`，本包 spec 所依据校验的 Zod 联合类型。
- [mcp 领域 README](../README.md) —— 家族地图。
- [`@lucky/registry`](../../registry/registry/src/index.ts) —— MCP 目录与注册表搜索，为面板的安装流程供料。
- [根 README](../../../README.md) —— 后端、桌面客户端与 dsh 宿主如何关联。

-----

<a id="model-experience"></a>
## 模型体验

### 外部 MCP 工具

#### 模型看到什么

每个已连接服务器的工具以 `mcp__<serverName>__<rawName>` 之名作为原生工具出现，带服务器自身的描述与输入 schema。没有 tools 能力的服务器以空集合连接；停泊或禁用的服务器不贡献任何东西。

#### Token 影响

工具描述与输入 schema 在工具注册期间进入每一次请求。收敛与重连是替换 schema 而非累积。

#### KV Cache 影响

只要发现集合与 schema 不变，工具定义前缀就保持稳定；重连后恢复出未变的列表会产出完全相同的定义。

### mcp_auth 工具

#### 模型看到什么

`mcp_auth` 接收服务器的显示名，返回授权确认，或一条列出当前等待授权服务器的错误。它是交互式的 —— 打开浏览器并等待回调，然后报告工具将在下一回合可用。

#### Token 影响

一份工具定义加上其结果文本。

#### KV Cache 影响

只追加；定义在注册存续期内固定不变。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>


这些限制描述本包今天做不到什么、以及何时需要运维上的留意。它们是当前约束，不是任务清单。

- **OAuth 需要显式标记** —— 远端条目必须先带 `auth: "oauth"` 才能启动流程；未标记的 401 只会得到一条可操作的错误，因为这个标记本身才是让条目停泊的东西。
- **回调监听器在进程内** —— 授权在途时重启 lucky 会关掉浏览器即将重定向过去的那个端口。
- **令牌以静态请求头呈现** —— dsh 的 `mcp-client` 把鉴权当作静态请求头而非 OAuth 客户端，因此在连接中途过期的 access token 只会在下一次挂载路径读取时刷新，不会在连接中途刷新。
- **停泊没有 TTL** —— 没有东西会重新探测停泊的服务器，因此它会一直停泊到授权成功或配置变更。
- **探针裁定是进程本地的** —— 裁定映射在内存中，且对 stdio 与停泊条目会被清除；重启后每个远端服务器的状态要在下次刷新时重新习得。
- **探针只是一次握手** —— 它分类连通性与 401/403，不列举工具、也不校验所宣称的 schema；工具的可用性只有在 dsh 行注册它们之后才可见。
- **`cleanupMcpClients()` 是空实现** —— dsh 宿主自身的拆卸会处置插件行；该导出是为 HTTP 服务器的 SIGINT 处理器保留的。
- **没有 lucky 侧 MCP 服务端** —— 这里只做客户端；提供 MCP 服务会是与 dsh 平行的另一套机制。

<a id="dev-note"></a>
### 开发者注记

<details>
<summary>面向维护者的工作上下文 —— 点击展开</summary>

本注记是面向维护者的工作上下文，明确不具备权威性 —— 已发布的行为与限制以上文各节及代码为准。一个持续存在的张力是：dsh 行急切的 `connected` 与 lucky 的探针裁定必须折叠成一个诚实的状态；两侧的 `toolNames.length > 0` 判断正是防止陈旧失败掩盖可用服务器的关键，读模型的任何改动都必须保住这一点。第二个张力是遗留的 `mcp.json` 形状（条目级 `enabled`、放在 `command` 槽里的端点）至今仍在每次加载时规范化，而不是一次性迁移。

</details>
