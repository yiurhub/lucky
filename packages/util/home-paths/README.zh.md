---
description: "lucky 用户数据根目录（~/.lucky）的唯一派生处，供所有需要其下路径的包共用。"
kind: "package-reference"
---

# @lucky/home-paths

[English](README.md) | 中文

## 概述

`@lucky/home-paths` 只回答一个问题，并且只在一个地方回答：lucky 把用户文件放在哪里？`getLuckyDir()` 返回当前用户主目录与 `.lucky` 的拼接。其他所有模块——配置 store、日志器、计划存储、技能与 MCP 存储——都基于该结果构造路径，因此主目录一旦迁移也只需迁移一次。它只计算字符串，别无其他：不创建目录、不读环境变量，自身也没有任何依赖。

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
import { getLuckyDir } from '@lucky/home-paths';
import { join } from 'node:path';

const configPath = join(getLuckyDir(), 'config.json');
```

### 何时选择它

凡是用户存储下的路径都用它，且仅限这些路径。别的东西不属于这里：子目录名、文件格式以及是否创建它，都留在拥有该存储的模块里；`@lucky/settings` 会再导出本函数，因此面向配置的模块只需 import 一次而不是两次。

### 它提供什么

- **`getLuckyDir()`**——lucky 用户数据根目录的绝对路径：操作系统主目录与 `.lucky` 的拼接。同步、纯粹，且足够廉价，可以每次使用时调用。

### 可观察的成功与失败

它不会失败。在正常机器上它返回的路径是存在的，因为第一个写入方会创建根目录；需要目录已存在的嵌入方应调用存储自己的确保步骤（`@lucky/settings` 中的 `ensureLuckyDir`），而不是这里的辅助函数。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

可观察行为已在[使用本包](#use-this-package)中完整覆盖；本节说明它们是如何产生的。

### 设计理念

一个函数，一处事实来源。取值在每次调用时由 `os.homedir()` 加字面量 `.lucky` 段派生，不缓存也不配置——重点在于读者能在实现中看到完整规则，而不是它可配置。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | `getLuckyDir`——唯一的导出 |
| — | 未发布运行时不变式伴生模块；本模块不持有状态、事件或缓存，运行时无处可供交叉核对。 |

### 为什么要单独成包

根目录会被后端、dsh 插件以及 Electron 客户端主进程读取，它们彼此必须对"某个文件在哪里"达成一致——插件里重复一份 `join(homedir(), '.lucky')`，一旦规则变化就会静默漂移。dsh 在自己的 `util/home-paths` 中保持同样的拆分，本包的布局即来自那里。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [util/ 家族](../README.zh.md)——本领域中的三个库包。
- [settings 包](../../settings/settings/README.zh.md)——主要消费者，它再导出 `getLuckyDir` 并据此构造全部配置路径。
- [util core 包](../core/README.zh.md)——日志器与计划存储，两者的文件都置于该根目录之下。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词表层。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了该辅助函数何时不是合适的工具。它们是当前的包约束，不是任务清单。

- **没有覆盖入口**——根目录始终是操作系统主目录加 `.lucky`。既没有环境变量也没有显式参数，因此测试、便携安装或第二份配置想指向别的目录，只能改变进程的主目录。
- **不提供其他能力**——与 dsh 的同名包不同，本包不提供显示形式、波浪号展开、缓存子目录或监听路径规范化。需要其中任一项的调用方在其使用处自行编写。
- **它不创建目录**——每个消费者都要在写入前自行确保根目录存在；这里没有 ensure 辅助函数。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本包之所以作为独立的叶子包存在，正是为了让只需要一个路径的包（例如 `@lucky/util-core` 的日志器）不必依赖配置契约。若根目录将来需要变得可配置，改动只会落在这里而不是别处——这正是值得保留的性质。

</details>
