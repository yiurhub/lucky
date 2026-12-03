---
description: "lucky 后端与其 dsh 插件共同引用的跨领域辅助函数：进程日志器、提示词注入扫描、缓冲解码、中止截止时间、应用包定位器、系统浏览器交接，以及一个小型原语。"
kind: "package-reference"
---

# @lucky/util-core

[English](README.md) | 中文

## 概述

`@lucky/util-core` 收纳那些被不止一棵树需要、且没有别的归属的小型辅助函数：基于 pino 的进程日志器、守护 memory 笔记与技能安装的提示词注入模式扫描、兼容 GBK 的缓冲解码器、中止截止时间组合器、应用包定位器、系统浏览器交接，以及一个单函数原语（数组比较）。路由、包或插件按名字 import 它，同一份日志器、路径或模式在各处生效。它刻意是打包体而不是服务：不在 `ctx` 上注册任何东西，除日志器的文件目标外不持有单例，也不携带任何领域语义。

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
import logger from '@lucky/util-core';                    // 默认导出就是日志器工厂
import { installProcessLog } from '@lucky/util-core';
import { hasInjectionPattern } from '@lucky/util-core/scan.js';
import { decodeBuffer } from '@lucky/util-core/bash/decode.js';
import { appPackageJson } from '@lucky/util-core/app-paths.js';

const log = logger('registry');                            // 记录携带 scope:"registry"
installProcessLog({ category: 'shutdown', events: ['SIGINT', 'SIGTERM'], fatal: false });
```

### 何时选择它

当某个辅助函数同时被后端与插件需要，或被多个必须达成一致的包需要时，就用它。不要把领域逻辑放进来：知道技能、persona、会话或 provider 的辅助函数属于那个包，两个同级包共享的辅助函数属于拥有该概念的那个包。汇总出口与子路径等价——子路径形式的存在是为了让插件只取一个函数而不加载 pino。

### 配置

日志器从环境变量读取级别与目标；不会向 `~/.lucky/config.json` 写入任何内容。

| 变量 | 默认 | 效果 |
|---|---|---|
| `LUCKY_LOG_LEVEL` | `warn` | 本包创建的所有日志器的 pino 级别 |
| `LUCKY_LOG_STDOUT` | 未设 | 设为 `1` 时记录发往 stdout（非生产环境带美化输出），而不是日志文件 |
| `LUCKY_WORKER_LOG_FILE` | 未设 | 把记录写入该文件——cluster/worker 逃生口 |

### @lucky/util-core 提供什么

- **日志器**（`logger.ts`）—— 默认导出（`logger(name)` → 一个 pino 实例，其记录携带 `scope: "<name>"`）、具名类型 `ScopedLogger`、绑定 scope 的唯一方式 `scoped(instance, name)`（pino 会拼接子绑定而不是替换，因此必须唯一）、供自持目标的进程复用的 pino 选项 `logOptions(level)`、用于调用方自有轮转文件的 `fileLogger(name, path)`、把 `process` 事件接进按类别命名日志文件的 `installProcessLog(opts)`，以及只注册一次进程监听器的 `onceProcessOn(category, event, handler)`。
- **注入扫描**（`scan.ts`）—— `hasInjectionPattern(content)`：固定模式清单；命中的字符串在写入时被拒，在读取时渲染为被拦截的占位内容。
- **缓冲解码**（`bash/decode.ts`）—— `decodeBuffer(buf)`：UTF-8，当 UTF-8 解码产生替换字符时回退到 GBK。
- **中止截止时间**（`abort.ts`）—— `withTimeout(signal, ms)`：把父信号与截止时间合成一个信号，外加一个 `cancel()`，以及 `TimeoutError`。
- **应用路径**（`app-paths.ts`）—— `appPackageJson()`：`lucky` 应用包在 node 解析中的唯一锚点，从 `process.argv[1]` 向上查找。仅子路径——不在汇总出口中。
- **原语**—— 用于 mtime 向量比较的 `arraysEqual`（`token/compare.ts`）。

### 可观察的成功与失败

日志记录默认落在 `~/.lucky/logs/process.log`，绝不写 stdout，因此 serve 提示行与 CLI 输出保持可读；文件在进程启动时一旦超过 5 MB 即轮转，保留三代。`installProcessLog` 按类别幂等——同类别再次调用只合并新增的事件名；致命事件会被记录、回显到 stderr，并在 200 ms 排空后以状态码 1 退出，同时有一个闭锁让第二个致命事件立即退出而不是递归。`fileLogger` 在缓存未命中路径上永不抛错，因为它的调用方是最后一道防线。`decodeBuffer` 除非确实含替换字符，否则原样返回 UTF-8 文本，因此干净的解码永远不必走 GBK 分支。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中完整覆盖；本节说明它们是如何产生的。

### 设计理念

这里的每个模块都是纯函数或惰性创建的单例，模块之间没有共享状态：日志器唯一的状态是它缓存的文件目标，其余辅助函数则完全不持有状态。正因如此，这个打包体可以从任何地方安全 import——包括加载进 dsh 树的插件，否则第二份模块实例就会成为问题。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 汇总出口——日志器默认导出，随后是 logger、scan、abort、browser、decode 与 token 模块 |
| [`src/logger.ts`](src/logger.ts) | 日志器工厂、它的文件目标与轮转、`fileLogger`、`installProcessLog`、`onceProcessOn`、`ScopedLogger` |
| [`src/scan.ts`](src/scan.ts) | 提示词注入模式清单与 `hasInjectionPattern` |
| [`src/bash/decode.ts`](src/bash/decode.ts) | 带回退到 GBK 的 UTF-8 解码 |
| [`src/abort.ts`](src/abort.ts) | `withTimeout` 与 `TimeoutError` |
| [`src/app-paths.ts`](src/app-paths.ts) | `appPackageJson`——`lucky` 包锚点，从进程入口向上查找 |
| [`src/browser.ts`](src/browser.ts) | `openDefaultBrowser`——`open` 包的系统浏览器交接（dsh 自己用的 opener），查询串不会被截断 |
| [`src/token/compare.ts`](src/token/compare.ts) | `arraysEqual` |

### 日志器机制

`logger(name)` 按固定顺序确定级别与目标：显式的 `LUCKY_WORKER_LOG_FILE`，其次 `LUCKY_LOG_STDOUT=1`，再次默认文件目标，最后是纯 stdout。文件目标在首次使用时创建，轮转也在此发生——超限日志依次 `.2`→`.3`、`.1`→`.2`、当前→`.1` 并截断，全部尽力而为，因此日志从不阻塞。每条记录恰好携带 `level`、`ts`、`scope`、`fields` 与 `text`：`base` 关闭，因此没有 pid、hostname 或 `name` 字段，调用自带的对象嵌在 `fields` 下——与 `@lucky/contracts/log.ts` 交给渲染层的形状一致。`installProcessLog` 维护每类别已捕获事件的映射与每类别的致命闭锁；它捕获的记录形状固定，而类别、目标与事件集合由调用方决定。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [util/ 家族](../README.zh.md)——本领域中的三个库包。
- [events 包](../events/README.zh.md)——lucky 在其多份构建产物间共享的另一个跨领域单例。
- [home-paths 包](../home-paths/README.zh.md)——本包中所有路径辅助函数所依据的根目录。

-----

<a id="model-experience"></a>
## 模型体验

间接地经由消费者体现。`hasInjectionPattern` 决定一条 memory 笔记或一次技能安装是否在写入时被拒、在读取时渲染为被拦截的占位内容，因此它塑造了能进入提示词的内容；本包自身不拼装任何提示词文本。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了这个打包体何时不适合使用、或需要额外运维注意。它们是当前的包约束，不是任务清单。

- **它是打包体而不是单一接缝**——各模块生命周期互不相关，也没有共享契约；import 汇总出口会把它们全部拉进来（含 pino 与 iconv-lite）。只需要一个函数的消费者应使用子路径。
- **有一个辅助函数目前没有调用方**—— `withTimeout` 与 `TimeoutError` 除了自身模块之外无人调用。它们是为对齐而保留的移植，不是活跃路径。
- **日志文件优先且级别为 warn**——除非 `LUCKY_LOG_LEVEL` 另行指定，info 与 debug 记录会被丢弃，因此日志缺行是默认行为而不是症状。
- **`decodeBuffer` 依靠猜测**——GBK 回退以 UTF-8 解码中的替换字符为判据，因此一个合法包含 U+FFFD 的真 UTF-8 缓冲会被当作 GBK 重新解码，而非 GBK 的传统编码则回落到原始 UTF-8 文本。
- **`installProcessLog` 会结束进程**—— `fatal` 保持默认时，捕获 `uncaughtException` 或 `unhandledRejection` 会在排空窗口后终止进程；被动记录器必须传 `fatal: false`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本包是刻意不拆分的打包体：这些模块落在这里，是因为不止一棵树需要它们，而它们各自都不足以撑起一个包——仅 `logger.ts` 就被插件、路由、CLI 与 dsh 宿主引用。代价是宽而无关联的公开接口，以及会把 pino 拖进任何 import 方的汇总出口；替代方案是五个单文件包，那更糟。若此处的某个模块长出领域语义或出现第二种实现，那才是把它拆出去的信号，而不是让这个包继续膨胀。

</details>
