---
description: "lucky 的审批规则引擎：~/.lucky/permissions.json 中的分层 allow/deny 规则、聊天驱动与网关读取的工具调用裁决，以及自动放行快速路径背后的 bash 安全检查。"
kind: "package-reference"
---

# @lucky/permissions

[English](README.md) | 中文

## 概述

每次工具调用，`@lucky/permissions` 只回答一个问题：这次调用能否不经人工确认就执行？它在 `~/.lucky/permissions.json` 中保存五个优先级层次的 allow/deny 规则，把调用与规则匹配，由 `evaluateToolApproval` 返回裁决——`allow`、`deny` 或 `prompt`。同一个包还携带该判断所需的 bash 分析：把安全命令自动放行的只读分类器、注入与 zsh 危险命令的拒绝清单，以及防止 `FOO=bar rm -rf /` 藏在环境变量前缀之后的包装器剥离。它是规则引擎和决策函数，不是闸门：它从不弹窗，从不向 dsh 索要预设，也不拥有任何 UI。规则按 shell 家族处理：`bash`/`pwsh`/`powershell`/`shell` 记录并匹配命令前缀，其它工具的允许始终才是整工具规则。授予权限是 dsh 的事；本包只能拒绝、按规则放行，或把问题交出去。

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
import { evaluateToolApproval, matchPermissionPattern, rememberApproval } from '@lucky/permissions';

const { verdict, layer, reason } = evaluateToolApproval('bash', { command: 'rm -rf /' });
// → { verdict: 'deny', reason: 'Blocked by policy permission rule' }

matchPermissionPattern('bash', { command: 'git status' });   // → 命中的规则，或 null
rememberApproval('bash', { command: 'npm test -- --watch' }); // → 为 `npm test` 持久化一条 allow 规则
```

### 何时选择它

凡是工具调用即将执行、而尚无人批准之处都使用它：聊天驱动的审批应答器、网关的挂起流程，以及位于 dsh 原生审批瀑布之前的应答器，都经 `matchPermissionPattern` 决策、经 `rememberApproval` 落下一份授权。不要用它决定*有哪些*权限——那是 dsh 的预设与策略层，本包刻意不携带任何预设词表。只需要判断命令能否无人值守运行而不需要完整裁决的调用方，应改用 `isReadOnlyBash`。

### 挂载与配置

没有可挂载的组合行——本包按名字 import。需要配置的是存储文件 `~/.lucky/permissions.json`，它以原子方式写入并保留上一版本的 `.bak`，由防抖的目录 `fs.watch`（过滤 `permissions.json` 及其原子写入临时名）重新读取：

```json
{
  "mode": "default",
  "policy": [],
  "user": [{ "toolName": "bash", "ruleContent": "git status", "behavior": "allow", "createdAt": 1755000000000 }],
  "project": [],
  "local": [],
  "session": []
}
```

| 层 | 优先级 | 写入方 |
|---|---|---|
| `policy` | 最高 | 树内无写入方——手工编辑的组织覆盖层，CC 无对应物 |
| `user` | 2 | 目标为 `userSettings` 的 `PermissionUpdate` |
| `project` | 3 | 目标 `projectSettings` |
| `local` | 4 | 目标 `localSettings`（「允许始终」的默认目标） |
| `session` | 最低 | 目标 `session` |

`mode` 是持久化的 `PermissionMode`（`default` | `plan` | `accept-edits` | `bypass-permissions`）；磁盘上无法识别的值回退为 `default`。规则中的 `ruleContent` 可选：对 `bash` 它是命令前缀（末尾的 `:*` 会被剥掉），对其他工具则匹配任何等于或以其开头的字符串参数。

### @lucky/permissions 提供什么

- **裁决**（`match.ts`）—— `evaluateToolApproval(toolName, args)` 返回 `{ verdict, layer?, reason }`：命中规则与 bash 快速路径的组合。当前树内无人调用它——已接线的应答器用的是 `matchPermissionPattern`，它返回命中的规则及其所在层，但不含那些 bash 路径。
- **存储**（`store.ts`）—— `loadPermissions` / `loadPermissionMode`（按 mtime 缓存的内存单例）、`writePermissions` / `writePermissionMode`（原子写入并保留 `.bak`），以及启动时用的 `initPermissionStore`。
- **授权落地**—— `rememberApproval(toolName, args, destination?)` 把一次已批准的调用变成 allow 规则，`applyPermissionUpdates(updates)` 把 CC 形状的 `addRules` / `removeRules` 应用到目标层。
- **bash 分类器**（`readonly-bash.ts`）—— `isReadOnlyBash(command)`：理解复合命令与引号，且对任何运行时取值不可知的写法持悲观态度。
- **bash 安全清单**（`bash/security.ts`）—— `COMMAND_SUBSTITUTION_PATTERNS`、`ZSH_DANGEROUS_COMMANDS`、`checkBashInjection`、`isZshDangerousCommand`。
- **包装器剥离**（`bash/wrappers.ts`）—— `stripSafeWrappers`、`startsWithBareShellPrefix`，以及 `BARE_SHELL_PREFIXES` / `SAFE_ENV_VARS` 集合。
- **类型**（`types.ts`）—— CC 对齐的规则与更新形状（`PermissionRule`、`PermissionLayers`、`PermissionUpdate`、`PermMatch`、`ApprovalVerdict`、`PermissionMode`）以及 `VALID_MODES`。

### 可观察的成功与失败

任一层的 `deny` 规则都会拦下调用——deny 胜过 allow、ask 与只读快速路径，因此规则只可能收紧。命中的 `ask` 规则会强制弹窗，胜过 allow 规则与只读自动放行。在组合后的裁决里，没有规则命中的 bash 命令在其它任何路径放行之前仍会经过三道拒绝快速路径：命令替换或进程替换等注入模式、zsh 模块内建命令、以及 `cd` 之后紧跟写操作的复合命令。剥掉安全包装器后，被判定为只读的命令以 `Read-only command` 为由放行；`cd X && rm …` 这类复合命令转为弹窗；其余没有 allow 规则的情况返回 `prompt`。这些路径都在 `evaluateToolApproval` 里，当前树内无调用方抵达；走 `matchPermissionPattern` 的调用方只看得到规则层。面对手工编辑的文件，`matchPermissionPattern` 永不抛错：畸形规则在加载时被丢弃，解析失败则保留内存中最近一次的良好状态。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中完整覆盖；本节说明它们是如何产生的。

### 设计理念

三个决定定义了本包。**deny 全局优先且最先检查**——这正是插件能以"纯风险闸门"身份位于 dsh 瀑布之前、只会拿走决定权的原因。**本包从不授予**——allow 规则以裁决形式交给调用方，授予权始终属于 dsh 的预设与调用方自己的应答器。**bash 分析是过滤器而不是解析器**——CC 的 tree-sitter AST 与逐 flag 白名单被明确放弃（lucky 没有沙箱作为后盾）；留下的是正则集合加一次引号感知的遍历，并在任何运行时取值不可知处刻意偏向悲观。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 汇总出口——类型、store、匹配器，以及两个 bash 模块 |
| [`src/types.ts`](src/types.ts) | CC 对齐的权限类型与 `VALID_MODES` 列表 |
| [`src/store.ts`](src/store.ts) | `~/.lucky/permissions.json` 单例：加载即规范化、mtime 缓存、`fs.watch` 重载、原子 `.bak` 写入 |
| [`src/match.ts`](src/match.ts) | 层匹配、前缀提取、授权持久化、`evaluateToolApproval` 决策，以及 `cd`+写操作复合守卫 |
| [`src/readonly-bash.ts`](src/readonly-bash.ts) | 只读正则集合与其门禁所需的引号感知；为匹配层导出 `splitCompound` |
| [`src/bash/security.ts`](src/bash/security.ts) | 注入模式、zsh 危险集合，以及一次性的 `checkBashInjection` 扫描 |
| [`src/bash/wrappers.ts`](src/bash/wrappers.ts) | 安全环境变量与包装器剥离，以及裸 shell 前缀集合 |

### 决策顺序

`evaluateToolApproval` 先查各层规则，因此显式的 deny 或 ask 规则会短路后续一切。对 bash，随后按序运行：对原始命令的注入扫描、包装器剥离、对剥离后基础命令的 zsh 危险检查、`cd`+写操作复合守卫，最后是对剥离后命令的只读分类器。只有到这一步，allow 规则才会生效，除此之外一律返回 `prompt`。剥离被刻意放在注入扫描与分类器之间：扫描看到的是 shell 真正会执行的载荷，分类器看到的则是被包装器藏起来的命令。

### 匹配与持久化

层匹配按 `policy` → `user` → `project` → `local` → `session` 走，保留找到的第一条 allow，但遇到 deny 或 ask 立即返回。落地一次授权会把 CC 目标映射到某一层（默认 `localSettings`），并按工具名、内容与行为去重，因此重复批准同一次调用是空操作。bash 授权存储提取出的命令前缀——第一个复合片段中剥掉重定向与 flag 之后的稳定头部——当提取不出前缀时什么都不写，因为一条裸 `bash` allow 规则会放行所有命令。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [permissions/ 家族](../README.zh.md)——本包在其领域中的位置。
- [settings 包](../../settings/settings/README.zh.md)——本包获取主目录路径所用的配置契约。
- [events 包](../../util/events/README.zh.md)——dsh 侧权限预设与模式变化所广播的总线。

-----

<a id="model-experience"></a>
## 模型体验

间接相关。`deny` 裁决以工具调用被拒的形式到达模型，`prompt` 则表现为一次审批请求；规则本身不添加任何提示词文本。本包返回的 `reason` 字符串（`Blocked by <layer> permission rule`、`Read-only command`、`Bash injection blocked (<pattern>)`）由发起调用的应答器负责呈现。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了规则引擎何时不适合使用、或需要额外运维注意。它们是当前的包约束，不是任务清单。

- **默认不附带任何 `ask` 规则**——加载器保留 `allow`、`deny` 与 `ask` 三类规则，`matchPermissionPattern` 让 `ask` 优先于 `allow` 命中，`evaluateToolApproval` 把它映射为 `prompt`；写入它的是控制台的加规则行，而树内唯一一处 `applyPermissionUpdates` 调用加的是 `allow` 规则。
- **bash 分类器是正则集合而非解析器**——没有 AST、没有逐 flag 校验、没有沙箱（这三块 CC 实现被刻意放弃）。凡不在只读清单中的命令一律弹窗；对清单中命令的某种新颖改写方式，正是这一设计接受的失效模式。
- **只有 `allowed-always` 会被记住**—— `rememberApproval` 会按调用方给出的目标（默认 `localSettings`）写入 allow 规则；`allowed-once` 与 `reject` 都不写。
- **守卫只覆盖特定形状**——注入扫描、zsh 黑名单与 `cd`+写操作守卫各自捕捉各自的模式；它们是叠加在规则层之上的定向过滤器，而不是通用的 shell 分析。
- **store 按文件系统事件重载**——对 `~/.lucky` 的防抖目录 `fs.watch`（过滤 `permissions.json` 及其原子写入临时名）在保存时重新加载，解析失败时内存状态得以保留，因此手工编辑在写入后很快生效，而损坏的文件会被静默忽略而不是被暴露出来。不投递监视事件的文件系统要到下次进程启动才刷新。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

bash 部分是来自 Claude Code 的逐字移植（`bashSecurity.ts`、`bashPermissions.ts`、`readOnlyValidation.ts`），每个文件都注明了来源行号——当 CC 的行为就是参照时，应当移植而不是重新推导。被舍弃的内容与被采纳的内容同样刻意：tree-sitter 解析、约两千行的逐 flag 白名单和沙箱检查在 lucky 没有对应物，因此只读正则集合独自承担了这部分负荷。加载器与匹配器都接受 `ask` 规则，控制台的加规则行也提供它；默认不附带任何 `ask` 规则。

</details>
