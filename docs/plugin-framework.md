# lucky 插件框架设计

> 状态:设计稿 · 范围:通用插件框架 + 多来源社区插件 install + 删内置 mem0 + `on_pre_compress` 钩子
>
> 本文档描述 lucky 的通用插件机制:插件通过 `plugin.json` 的 `provides` 声明能力(`memory-provider` / `tools` / `skill`),统一目录、统一 `lucky plugin install`(多来源,装**社区**插件)、统一 loader 分发。**lucky 仓库不维护任何生产插件源码**——mem0 等都由社区提供,用户 install 装。core 只做框架 + 安装能力 + 运行契约。

## 1. 背景与目标

lucky 当前把 mem0 memory provider **硬内置**:`mem0ai` 是 `package.json` 硬依赖(默认拖 Ollama embedder,很重),`mem0-provider.ts` 被 `bootstrap.ts:14` 静态 import,文件末尾 side-effect 自注册。core 虽已有完整的 `MemoryProvider` ABC + 注册表 + 生命周期钩子,agent 主循环也只通过 ABC 访问 provider,但 mem0 仍是唯一实现且写死在启动链里。

同时 lucky 已有三个互不相干的"插件载体":MemoryProvider(`memory-provider.ts`)、外部 MCP 工具(`mcp-client.ts`)、Skill(`skill.ts`),各自一套安装/加载入口,没有统一抽象。

本次改造建立一个**通用插件框架**,达成四件事:

1. **统一三类载体**:插件通过 `provides` 声明能力,统一目录 `~/.lucky/plugins/<name>/`、统一 loader 按 `provides` 分发到对应能力槽。现有 `config.mcpServers` 和 `workspaces/skills/` **保持不动**(向后兼容),插件框架是旁路新入口。
2. **多来源 install(装社区插件)**:`lucky plugin install <source>` 支持本地路径 / Git / 压缩包 / registry 等多种来源(SourceResolver),能从 lucky 自己的 registry、Claude/Hermes 等生态的仓库、任意 GitHub 拉取社区插件(mem0 就这么装)。来源渠道多源兼容;运行契约统一(见 3.5 兼容性边界)。
3. **删内置 mem0**:mem0 从 core 彻底移除——删 `mem0ai` 依赖、删 `mem0-provider.ts`、CLI/TUI 改走 ABC(不再 import 任何 provider 实现)。mem0 作为**社区插件**,用户 `lucky plugin install mem0` 装。core 零感知 mem0。
4. **补 `on_pre_compress` 钩子**:压缩前把即将丢弃的 older 消息交给 provider(当前是空壳,且签名拿不到 messages)。**core 只做钩子签名 + 调用点**;具体镜像实装归 provider 插件(社区 mem0 或自造示例)。

**仓库不维护生产插件源码。** 三类能力槽的验证用仓库自带的**最小示例插件**(`example-memory` / `example-tools` / `example-skill`)——它们是框架的测试夹具与"如何写插件"的范本,不是生产 provider。生产 mem0 由社区提供,可用性是生态问题,不归本期保证。严格复用 `skill.ts` / `mcp-client.ts` / `memory-provider.ts` 已有范式,**不搞**双核引擎/UIM/适配器那套过度工程。

## 2. 事实校验(已对源码确认)

- `mem0ai` 全仓库仅 `mem0-provider.ts` import(`from "mem0ai/oss"`)——删该文件即彻底解依赖。
- `mem0-provider` 仅 3 处外部 import:`bootstrap.ts:14`(静态 `initProvider`)、`cli/index.ts`(8 处动态 CRUD + `MemoryError`)、`tui/hooks/use-command-handler.ts`(2 处)。**这三处全改走 ABC + 通用错误处理后即可删 `mem0-provider.ts`**。
- `MemoryError` 是 mem0 内部错误类(CLI 读 `e.code`/`e.attempts`)——**它是 mem0 的实现细节,不抽 core**;CLI 改成通用 `catch(e)` 读 `e.message`,不依赖任何 provider 特定字段。
- 项目无 `pathToFileURL` / 任意路径 `import()` 先例——本方案是首例。
- tsconfig `paths` 仅 `@/* → ./src/*`,**`~/.lucky` 下的插件无法解析 `@/` 别名**——驱动 Core 注入设计。
- `memory-provider-hooks.ts:17` 的 `safe(...args)` 已透传任意参数,加 `older` 参数无需改 `safe`。
- `compactMessages`(`nodes.ts:327-329`)在 `msgs<3` 或 `older<2` 时返回 null——`on_pre_compress` 的 guard 边界。
- agent 工具集是 `tools.ts:1120` 的模块级 `export const tools: StructuredTool[]`,per-turn `bindTools`(`nodes.ts:475`)实时读,故任何修改数组的操作下一 turn 即生效。
- `registerProviderTools(provider)`(`tools.ts:1154`)已存在——provider 自带工具(含 mem0 的 `memory_*` 4 工具)靠它注入。删内置 mem0 后这些工具随之消失,装社区 mem0 插件后由该机制恢复。**core 机制不变**。
- `syncExternalTools`(`tools.ts:1169`)是 **reconcile 语义**(打 `_source="mcp"`,剔除下线 server 的工具)——插件工具**不能复用它**,否则 MCP server 上下线会误删插件工具。
- skill 是**纯文件系统驱动**:无 registry,`list()`(`skill.ts:152`)扫 `workspaces/skills/`,`loadAll()`(`skill.ts:292`)编译进 system prompt,`skill` 工具(`tools.ts:847`)按需 `load(name)` 读 body。
- skill.ts 已有 hub 拉取范式:`downloadHub` 返回 `{files:[{path,contents}]}`(`skill.ts:107-142`),`registry.ts` 的 `sourceBaseUrl` + `RegistryKind = "skill"|"mcp"|"provider"`。
- 三槽存储独立(memory-provider Map / tools 数组 / skill 文件系统),多能力插件无冲突。

## 3. 总体设计

### 3.1 插件目录结构

```
~/.lucky/plugins/<name>/           # 用户装的社区插件落这里
├── plugin.json              # 清单(name/version/entry/provides)
├── package.json             # 依赖(可选;有则 install 时 npm i)
├── index.js                 # 入口(生产 .js;作者 publish 时 build)
├── SKILL.md                 # 可选;provides 含 "skill" 时由 install 物化
├── node_modules/            # install 时生成(隔离的依赖)
└── .plugin-source.json      # sidecar({source, installedAt})
```

### 3.2 plugin.json 清单 schema

局部 Zod,放 `plugin-loader.ts`:

```ts
const PluginManifestSchema = z.object({
  name: z.string().min(1),                         // "mem0"
  version: z.string(),
  entry: z.string().default("index.js"),           // 相对插件根
  description: z.string().optional(),
  provides: z.array(z.enum([                       # 能力槽,可多选
    "memory-provider", "tools", "skill",
  ])).min(1),
  capabilities: z.object({                         # 可选;memory-provider 的 CRUD 子集
    memory: z.array(z.enum([
      "addMemory","searchMemory","getMemory","getMemoryHistory",
      "listMemory","updateMemory","deleteMemory","deleteAllMemories",
    ])).optional(),
  }).optional(),
});
```

### 3.3 三能力槽注册入口

| `provides` 值 | 注册函数 | 位置 | 插件导出形式 | 处理 |
|---|---|---|---|---|
| `memory-provider` | `registerProvider(p)` | `memory-provider.ts:115`(已有) | `mod.default` = MemoryProvider 子类(工厂或类) | 实例化 → `injectCore(core)` → `registerProvider` →(可选)`activateProvider` |
| `tools` | `registerPluginTools(tools[])` | `tools.ts`(**新增**) | `mod.default` = `StructuredTool[]`,或 `mod.getTools?.()` | 打 `_source="plugin"` 标记,push 进 `tools` 数组,**不走 syncExternalTools** |
| `skill` | install 阶段物化 | install 流程 | 插件目录含 `SKILL.md` | install 时把 SKILL.md 复制到 `workspaces/skills/plugin-<name>/`,写 `.skill-source.json` 标 `source:"plugin:<name>"`;load 阶段 no-op(skill.ts 自动扫到) |

**多能力插件**:`provides: ["memory-provider","tools"]` 时,loader 按数组遍历,每个能力调对应注册器。三槽存储独立,无顺序依赖。

### 3.4 Core 注入接口(解决 `@/` 别名不可用)

插件在 `~/.lucky` 下,tsx `@/` 别名不解析,**禁止插件 `import @/`**。loader 实例化后注入:

```ts
// plugin-loader.ts 定义并 export
export interface PluginCore {
  config: LuckyConfig;
  loadConfig: () => LuckyConfig;
  writeConfig: (c: LuckyConfig) => void;
  log: (tag: string) => pino.Logger;
  DEFAULT_SESSION: string;
  injectedAt: number;
}
// loader:new 完插件后:
instance.injectCore?.(core);   // 插件实现 optional injectCore(c) 接收
```

插件代码所有 `@/config`、`@/utils/logger` 引用替换为 `core.config`、`core.log(tag)`。loader 实例化用 **duck-typing**(`typeof name==="function" && typeof is_available==="function"`),不依赖 `instanceof`(跨 ESM 边界不可靠)。

### 3.5 安装机制(多来源,装社区插件)

`lucky plugin install <source>` 的 `<source>` 支持多种来源,由 **SourceResolver** 解析成对应 fetcher。复用 `skill.ts` 的 hub 范式 + `registry.ts`。mem0 这类社区插件就是通过此机制从 registry 短名或 GitHub 装。

**来源形态**

| 形态 | 示例 | fetcher |
|---|---|---|
| 本地路径 | `./my-plugin` / `file:///abs/path` | 拷贝(开发态可选 symlink) |
| Git 仓库 | `github:user/repo` / `https://github.com/...git` / `git://...` | 浅克隆 `--depth=1` |
| 压缩包 | `https://example.com/plugin.tgz` | 流式下载 + 解压 |
| Registry 短名 | `mem0` / `registry:mem0` | 查 hub 索引(skills.sh 等)拿下载地址 |

"兼容 Hermes/Claude 等生态"体现在**来源渠道**:它们的插件仓库多为 GitHub,或 Claude skills 走 skills.sh hub——上述 `github://` 与 `registry://` 即覆盖。

**兼容性边界(重要)**

lucky 是 Node/TS Agent,能兼容多**来源渠道**,但插件**运行契约**统一:

- **Node 插件**:符合 `plugin.json` + `provides` 契约,有 JS 入口 → 直接装直接跑。社区 mem0 插件即此形态。
- **声明式 SKILL.md**(Claude skills 即此形态):`provides: ["skill"]`,install 物化到 `workspaces/skills/`,无需 JS 入口,lucky 直接可用(`@mcp-b/agent-skills` 已支持)。
- **外部服务**:Hermes 或其他 Agent 的能力若以 **MCP server** 或 HTTP 服务暴露 → 走 lucky 既有的 **MCP 客户端**消费(`config.mcpServers`),不作为本框架插件安装。
- **不直接支持**:Hermes 风格 Python `plugin.yaml` + `register(ctx)`——Node 无法 import Python。要用,需作者先把能力包成 MCP server 或重写为 Node 插件。

**install 步骤**(SourceResolver 解析来源后)

1. SourceResolver 解析 `<source>` → fetcher → 拉到暂存目录。
2. 校验:暂存根有 `plugin.json`(必须有 `provides`)。无 `plugin.json` 但有 `SKILL.md` → 当纯 skill 插件(`provides: ["skill"]`)处理。
3. 同名目录(`~/.lucky/plugins/<name>/`)已存在 → 报"已装,先卸载"。
4. 拷贝暂存到 `~/.lucky/plugins/<name>/`。
5. 若有 `package.json` → 在该目录 `npm install --production`(Windows `npm.cmd`、180s 超时、失败保留文件提示手动)。
6. `provides` 含 `"skill"` 且有 `SKILL.md` → 物化到 `~/.lucky/workspaces/skills/plugin-<name>/SKILL.md` + `.skill-source.json` 标 `source:"plugin:<name>"`。
7. 写 `.plugin-source.json`(`{source: <原始 URI>, installedAt}`);清理暂存;返回 `{ok,error?}`。

### 3.6 加载流程(bootstrap)

```
phase "memory-stack"(串行内部链,替换原 memory + provider 两并行 phase):
  1. loadPlugins(r)        # 扫 ~/.lucky/plugins/*/(用户装的社区插件),import+injectCore+按 provides 注册
                          #   memory-provider → registerProvider
                          #   tools          → registerPluginTools(per-turn bindTools 自动生效)
                          #   skill          → no-op(install 已物化,skill.ts 自动扫)
  2. initMemory(r)         # ABC: getActiveProvider → initialize
  3. initProvider()        # activateProvider(config.memory.provider) + registerProviderTools
```

`memory-notes.ts` 的 `ensureNotesDir()` 原由 `Mem0Provider.initialize` 反向调用——删 mem0 后此依赖消失;notes 是 core 概念,ensureDir 归 notes 服务自己的 init(若无独立入口,在 memory-stack 直接 ensureDir),**不再由 provider 反调**。loader 失败 skip+log(仿 mcp-client 降级);空目录=正常 no-op。其他 phase(live2d/filesystem/knowledge/skills/MCP/agent)保持并发 fire-and-forget。

## 4. 实施路线(每阶段 `npm run typecheck` 必过)

### 阶段 A — core 框架就位(纯加法,不动 mem0-provider)
- `memory-provider.ts`:加 8 个可选 CRUD 签名(全 `?`,对齐 mem0 模块级函数);`on_pre_compress` 加 optional 第 4 参 `older?: BaseMessage[]`。
- 新建 `providers/memory-types.ts`:`MemoryItemShap`/`MemorySearchResult` 本地类型(mem0 字段子集,**不 import mem0ai**)。ABC 8 方法用这套类型。
- `memory-provider-hooks.ts:28`:`firePreCompress(ctx, currentTokens, window, older?)`(`safe` 不改)。
- `nodes.ts:794-804` compactContext:firePreCompress 前算 older,guard(`older<2` 或 `msgs<3` 不传)。
- `tools.ts`:新增 `registerPluginTools(tools: StructuredTool[])`(照抄 `registerProviderTools:1154` 模式,加 `_source="plugin"` 标记 + dedup `existing.has(name)` + warn 日志)。
- 新建 `plugin-loader.ts` / `plugin-install.ts` / `plugin-sources.ts` 骨架 + `PluginManifestSchema` + `PluginCore` 接口 + SourceResolver 骨架。
- 新建 `cli/index.ts` 的 `plugin` 子命令组骨架(install/list/uninstall,先 not implemented)。
- **不动 bootstrap.ts,不删 mem0-provider.ts**——Mem0Provider 还在原位兜底,行为不变。

### 阶段 B — CLI/TUI 改走 ABC(为删内置 mem0 铺路)
- `cli/index.ts` 8 个 memory action:`const p=getActiveProvider(); if(!p?.addMemory){友好提示"未装 memory 插件,运行 lucky plugin install <name>";return} await p.addMemory(...)`。错误通用 `catch(e){ msg: e instanceof Error ? e.message : String(e) }`,**不再 import mem0-provider / MemoryError**。
- `tui/hooks/use-command-handler.ts` 2 处(`/memory`、`/search`)同样转发降级。
- 验证:typecheck 过;此刻 mem0-provider 仍在(被 bootstrap 静态注册),CLI 走 ABC 仍命中 mem0——行为不变,但 CLI 解耦完成。

### 阶段 C — 删内置 mem0(core 零 mem0)
- `bootstrap.ts`:删 `import mem0-provider`;bgPhases 把 memory+provider 两并行 phase 合并成串行 `memory-stack`(见 3.6);core 版 `initProvider` 只 `activateProvider(config.memory.provider)+registerProviderTools`。
- 删 `src/services/providers/mem0-provider.ts`;`package.json` 删 `mem0ai`。
- `memory-notes.ts`:`ensureNotesDir` 调用点摘除,归 notes 自管。
- 验证:typecheck 过;开箱未装任何 memory 插件 → `activateProvider("mem0")` 找不到实现 → 降级;agent 仍对话;`lucky memory list` 友好提示装插件。

### 阶段 D — `lucky plugin install`(多来源)实装
- `plugin-sources.ts` 实装 SourceResolver:URI scheme 解析 → fetcher。
  - `file://`(或 `./`、`../`):本地目录拷贝(开发态 `--link` 选项走 symlink)。
  - `github:` / `git://` / `*.git`:浅克隆(复用 Git Bash,Windows-first)。
  - `http(s)://*.tgz|tar.gz|zip`:流式下载 + 解压。
  - registry 短名 / `registry:`:复用 `skill.ts` 的 `downloadHub` + `registry.ts` 的 `sourceBaseUrl`(本期复用 skill kind 拉 skills.sh 兼容 hub)。
- `plugin-install.ts` 实装完整 install 流程(见 3.5 步骤):resolve → 校验 plugin.json/SKILL.md → 拷贝 → `npm install`(跨平台 npm.cmd/180s)→ skill 物化 → sidecar → 返回 `{ok,error?}`。uninstall(删目录 + 删物化的 `plugin-<name>` skill)。list(扫目录读 plugin.json)。
- `cli/index.ts` 的 `plugin` 子命令组:install/list/uninstall 实装(非 SESSION 命令)。

### 阶段 E — 三槽最小示例插件(框架验证夹具)
- `plugins/example-memory/`:`provides: ["memory-provider"]`,最小 in-memory `MemoryProvider`(CRUD 操作 `Map`,数据不持久——只为验证 ABC 链路),`on_pre_compress` 实装:`older.length<2` 跳过,否则合并成单条 blob 存 Map + log(验证钩子被调用、older 参数正确)。
- `plugins/example-tools/`:`provides: ["tools"]`,index 导出一个最小 `StructuredTool`(如 echo/dice),验证 `registerPluginTools` 注册、per-turn `bindTools` 生效、MCP server 上下线不误删插件工具。
- `plugins/example-skill/`:`provides: ["skill"]`,带 `SKILL.md`,验证 install 物化到 `workspaces/skills/plugin-example-skill/`、`loadAll()` 编译进 system prompt 索引、`skill` 工具按需加载 body。
- 三示例**仓库自带**(测试夹具 + 写法范本),用 `lucky plugin install ./plugins/example-*`(本地 file 来源)装,验证全链路。

## 5. 文件清单

**新建(core)**
| 路径 | 职责 |
|---|---|
| `src/services/plugin-loader.ts` | 扫 `~/.lucky/plugins/*/`,import+injectCore+按 provides 分发注册;`PluginManifestSchema`/`PluginCore` |
| `src/services/plugin-install.ts` | install/uninstall/list;跨平台 npm install 子进程;skill 物化 |
| `src/services/plugin-sources.ts` | SourceResolver:URI scheme → fetcher(file/git/http-archive/registry) |
| `src/services/providers/memory-types.ts` | `MemoryItemShap`/`MemorySearchResult`(ABC CRUD 类型,不依赖 mem0ai) |

**新建(示例插件——框架夹具,非生产)**
| 路径 | 职责 |
|---|---|
| `plugins/example-memory/{plugin.json,index.ts}` | 最小 memory-provider 槽示例(验证 registerProvider + CLI 转发 + on_pre_compress 触发) |
| `plugins/example-tools/{plugin.json,index.ts}` | 最小 tools 槽示例(验证 registerPluginTools) |
| `plugins/example-skill/{plugin.json,SKILL.md,index.ts}` | 最小 skill 槽示例(验证物化加载) |

**修改**
| 路径 | 改动 |
|---|---|
| `memory-provider.ts` | +8 可选 CRUD;`on_pre_compress`+older? |
| `memory-provider-hooks.ts` | `firePreCompress`+older?(不改 safe) |
| `nodes.ts` | compactContext 算 older + guard |
| `tools.ts` | 新增 `registerPluginTools`(打 `_source="plugin"`) |
| `bootstrap.ts` | 删 mem0-provider import;bgPhases 改串行 memory-stack;core 版 initProvider |
| `cli/index.ts` | 8 memory 子命令走 ABC + 通用错误;新增 `plugin` 子命令组(install/list/uninstall) |
| `tui/hooks/use-command-handler.ts` | 2 处 memory 走 ABC |
| `package.json` | 删 mem0ai |
| `config/schemas.ts` | `memory` 段收窄到 `provider`(实现无关),`.passthrough()` 透传其余字段;删 embedder/vectorStore/llm 三段 mem0 专属 schema |
| `memory-notes.ts` | `ensureNotesDir` 摘出 provider,归 notes 自管 |

**删除**:`src/services/providers/mem0-provider.ts`(社区 mem0 插件的内容,不归仓库)
**不建**:`plugins/mem0/`(mem0 是社区插件,仓库不维护其源码)
**不动**:`registry.ts`(复用 skill kind)、`config.mcpServers`、`workspaces/skills/`(向后兼容)。

## 6. 关键设计决策

1. **通用插件框架,provides 驱动**:目录扁平 `~/.lucky/plugins/<name>/`,`plugin.json` 的 `provides` 声明能力槽,loader 按数组分发。一个插件可 `provides` 多种能力(三槽存储独立,无冲突)。
2. **仓库不维护生产插件,mem0 社区化**:lucky 是 Agent 框架,职责是"能装社区插件"而非"当插件作者"。mem0 等生产插件由社区提供,用户 install 装;仓库只留**最小示例插件**作框架夹具与范本。社区 mem0 是否可用是生态问题,不归本期保证。
3. **三槽注册入口差异化**:
   - memory-provider 复用 `registerProvider`(干净)。
   - tools **新增** `registerPluginTools`(打 `_source="plugin"`,**不能复用 `syncExternalTools`**——后者是 reconcile 语义,MCP server 上下线会误删插件工具)。
   - skill **install 阶段物化** SKILL.md 到 `workspaces/skills/plugin-<name>/`(复用现有文件系统驱动,零改 skill.ts;`.skill-source.json` 标 `source:"plugin:<name>"` 供卸载识别)。
4. **多来源 install,契约统一**:SourceResolver 支持 file/git/http-archive/registry 渠道(含从 Hermes/Claude 生态仓库、任意 GitHub 拉);但运行契约统一——Node 插件按 `plugin.json`+`provides` 跑,声明式 SKILL.md 走物化,外部服务走 MCP 客户端。Python 语言级插件不直接支持(需 MCP 化)。
5. **Core 注入(injectCore)**:解决 `@/` 别名不可用。loader 实例化后注入 `{config, loadConfig, writeConfig, log, DEFAULT_SESSION}`。插件用 `core.config`/`core.log(tag)`,禁止 `@/` import。duck-typing 校验(不依赖 instanceof)。
6. **bootstrap 时序改串行 memory-stack**:`loadPlugins`(填各 registry)→ `initMemory`(ABC initialize)→ `initProvider`(activate+registerProviderTools)。原 memory/provider 两并行 phase 必须串行化,因 activate 依赖 registry 已填。
7. **memory-notes 断依赖**:ensureNotesDir 从 provider 摘除,归 notes 自管。备选(不推荐)是通过 injectCore 传插件——会让 notes 概念渗漏进插件契约。
8. **CRUD 类型本地化 + CLI 走 ABC**:ABC 8 方法用 `memory-types.ts` 本地类型,不用 mem0ai 的 `SearchResult`/`MemoryItem`。CLI/TUI 全走 `getActiveProvider()` 的 ABC 方法 + 通用错误处理,**不 import 任何 provider 实现、不依赖 `MemoryError`**——这是删 mem0-provider 的前置条件。
9. **on_pre_compress:core 只做钩子,实装归插件**:core 在 `compactContext` 调 `firePreCompress(ctx, tokens, window, older)`,guard `older<2`;具体镜像逻辑(单条 batch、去 N 倍调用)由 provider 插件实装。链路通断用 example-memory 验证。
10. **目录是 source of truth**:`config.memory.provider`(字符串,默认 `"mem0"`——约定名,装了叫 mem0 的社区插件就激活)语义=要激活哪个已装插件;插件列表不写 config。找不到则降级+友好 log。
11. **跨平台 npm**:Windows `npm.cmd`(非 `npm`+`shell:true`,避免注入)、Unix `npm`;180s 超时 SIGKILL;失败保留文件让用户手动重试。
12. **core config 零感知 mem0**:mem0 专属的 embedder/vectorStore/llm schema 不留 core(无尾巴)。`config.memory` 收窄到 `provider`(实现无关),其余字段 `.passthrough()` 透传;社区 mem0 插件自带 Zod schema 自校验。**用户配置位置不变**(仍写 `config.memory.embedder` 等)。core 解析不被插件配置错误拖垮(透传不校验),插件 parse 失败自降级。

## 7. 风险点与处理

- **Windows ESM**:`await import(absolutePath)` 在 Win 报 `ERR_UNSUPPORTED_ESM_URL_SCHEME` → `pathToFileURL(abs).href`(项目首例,loader 集中处理一次)。生产插件 entry 是 `.js`(作者 publish 时 build)。
- **多来源拉取的跨平台**:git clone 走 Git Bash(项目已有 Windows-first 约定);tar/zip 解压 Windows 用自带工具或 `adm-zip`(已是依赖)。每个 fetcher 单独 try/catch,失败返回 `{ok:false,err}`,不阻塞。
- **npm install 子进程**:网络超时/npm 不在 PATH → 180s kill,返回 `{ok:false,err}`,保留文件提示手动;整体降级(loader import 抛 → catch skip → agent 仍跑)。
- **开箱 memory 降级**:删内置 mem0 后,未装任何 memory 插件 → `activateProvider("mem0")` 找不到 → 降级。agent 仍对话(hooks `safe()` 在 `getActiveProvider()` 返回 null 时早 return);`lucky memory list` 友好提示装插件;agent 无 `memory_*` 工具(由社区 mem0 插件经 `registerProviderTools` 提供,装了即恢复)。
- **社区插件可用性不归本期保证**:框架就绪 + 三示例验证;社区 mem0 是否在 registry/GitHub 是生态问题。文档/命令提示用户从可信来源装。
- **`@/` 别名不可用**:injectCore 解决。
- **tools 槽 reconcile 误删**:必须用独立 `registerPluginTools` + `_source="plugin"` 标记,`syncExternalTools` 的 splice 只删 `_source==="mcp"`(已是当前行为),插件工具天然不受影响。
- **skill 物化的生命周期**:插件卸载时需同步删 `workspaces/skills/plugin-<name>/`(靠 `.skill-source.json` 的 `source:"plugin:<name>"` 识别)。用户手动 `skill uninstall` 也会删——目录名 `plugin-` 前缀 + sidecar 标记可区分。
- **跨 ESM `instanceof` 不可靠**:loader 校验用 duck-typing;CLI 错误处理读 `e.message`,不靠任何 provider 的错误类。
- **来源信任**:本期信任用户主动 install 的内容(`~/.lucky` 本地);从远端 git/http 装的社区插件执行任意 Node 代码,等同 `npm install` 风险等级,文档/命令提示用户知悉、从可信来源装。

## 8. 验证

- **静态门**:每阶段 `npm run typecheck` 必过。阶段 C 重点查删 mem0-provider 后 bootstrap/cli/tui 三处 import 无悬空引用。
- **框架三槽(仓库示例)**:`lucky plugin install ./plugins/example-memory`(file 来源)→ 启动日志见 `loaded plugin example-memory [memory-provider]` → `lucky memory add/list` 走 ABC 命中;`install ./plugins/example-tools` → LLM 能调用示例工具、MCP server 上下线不误删;`install ./plugins/example-skill` → SKILL.md 物化 → system prompt skills 索引出现 → `skill` 工具加载成功。再装一个 `provides: ["memory-provider","tools"]` 的组合示例确认两槽共存。
- **多来源 install 烟测**:`./local`(file)、`github:<owner>/<repo>`(git)、`<url>.tgz`(archive)、`mem0`(registry 短名)四种来源各跑一次(可用任一示例插件托管到 GitHub/打包成 tgz 验证 git/archive 渠道),均落地且 `.plugin-source.json` 记录原始 URI。
- **on_pre_compress 触发**:装 example-memory → 跑长会话到 compaction(threshold=0.5)→ 日志见 `on_pre_compress with older.length: N` 且 example-memory 的 Map/log 有写入 → 链路通。
- **开箱降级**:删内置 mem0 后(阶段 C)未装任何插件 → 启动 log `no plugins loaded` → agent 仍对话 → `lucky memory list` 友好提示 → agent 无 `memory_*` 工具。
- **CLI/TUI 转发**:装/未装两态,8 CLI + 2 TUI memory 命令均友好(可用或提示),无异常、无 stack trace。
- **社区 mem0 端到端(条件性)**:若有社区 mem0 插件源,`lucky plugin install mem0` → 装好 → `lucky memory add/list` 可用 → agent 有 `memory_*` 工具。**此项依赖社区产物,不强求本期阻塞**;框架能力由上面示例验证覆盖。

## 9. 演进路线(后续可能)

以下为本期未覆盖、设计上留有扩展点的方向,按需推进:

- **独立 plugin registry kind**:本期 install 的 registry 短名复用 skill kind 拉 skills.sh 兼容 hub;后续可加专属 `plugin` registry kind 与适配器。
- **插件热重载**:install 后目前需重启(loader 仅 bootstrap 跑一次);后续可仿 mcp-client 的 connectServer/disconnectServer 做运行时增删。
- **插件签名校验/沙箱/权限声明**:本期信任用户主动 install 的 `~/.lucky` 内容;后续可加 manifest 签名 + 权限声明 + 执行隔离。
- **现有载体迁入插件**:`config.mcpServers` 与 `workspaces/skills/` 本期并行兼容、不动;后续可逐步迁移成插件形式,最终单一入口。
- **非 Node 插件的语言桥**:若确需跑 Hermes 风格 Python 插件,后续可探索 Python 子进程 + RPC,或统一规劝为 MCP server(本期已支持消费)。
