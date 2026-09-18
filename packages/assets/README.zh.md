---
description: "lucky 两个 app 共同发布的品牌美术资源——favicon 与安装包图标——由一个包拥有、经 `import.meta.url` 解析，任何 app 都不再伸手进另一个的目录树。"
kind: "package-reference"
---

# @lucky/assets

[English](README.md) | 中文

## 概要

用本包获取 app 美术资源，而无须知道它存放在哪里。它导出 favicon 与 PNG 图标的绝对 URL 与文件系统路径，均相对包自身位置解析，于是后端可以服务该图标、Electron 主进程可以为窗口盖章、渲染器可以把该文件作为资源导入、打包器可以把路径交给 electron-builder——全部来自同一份拷贝。除这四个常量外本包不含代码，也不含依赖；它是一个曾按 app 各存一份的文件的唯一归属地。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发者备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

```ts
import { faviconPath, iconPath } from '@lucky/assets';
```

### 何时选择

只要需要本包中的文件就用它。不要把资源拷贝进某个 app 树，也不要手工拼出指向另一个包目录的路径：app 包之间不互相发布源码，因此手工拼出的路径在工作区里能用、在打包产物中会断——这正是本包要消除的故障。

### assets 提供什么

- **`faviconPath`**——`.ico` 的绝对路径，供任何接受文件系统路径的地方使用：后端的 `/favicon.ico` 路由、控制台图标辅助脚本、`BrowserWindow` 的 `icon`、electron-builder 的目标配置。
- **`faviconUrl`**——同一个文件的 `file:` URL，供接受 URL 的 API 使用。
- **`iconPath`** / **`iconUrl`**——同一美术资源的 PNG 形态，即 macOS 与 Linux 的 electron-builder 目标所需的形态；那些目标无法读取 `.ico`。
- **`@lucky/assets/favicon.ico`**——子路径导出，便于打包器把该文件当作静态资源导入（`renderer/brand.ts` 就是这样导入并拿回一个打包后的 URL）。

### 可观察的成功与失败

解析就是一次 `new URL('./assets/…', import.meta.url)` 加 `fileURLToPath`，因此消费方要么拿到一个确实存在的文件路径，要么拿到一个不存在的路径——没有查找、没有兜底、没有错误分支。这是刻意的：资源缺失应在使用点失败，那里的修法一目了然，而不是悄悄解析到别的目录里的那份拷贝。

## 理解实现

<details>
<summary>实现内幕 — 点击展开</summary>

### 设计理念

一个自带 `assets/` 目录、经 `import.meta.url` 解析的包，是让一张图从任何 app 都可达的方式——dsh 用它来托管 badge 美术资源。替代方案是每个 app 各存一份再加一步构建同步，而它没有归属者：两份漂移时没有任何东西会失败，通常要到打包布局里才暴露。

本包以手写 JavaScript 加一份 `.d.ts` 发布，而不是 TypeScript，因为它没有任何需要编译的逻辑——四个常量及其类型就是全部接口，多一步构建只会在源码与消费方之间多出一个生成产物，别无所得。

### 源码导览

| 文件 | 职责 |
|---|---|
| [`index.js`](index.js) | 四个导出：`faviconUrl`、`faviconPath`、`iconUrl`、`iconPath`，各自从 `import.meta.url` 解析 |
| [`index.d.ts`](index.d.ts) | 它们的类型（`URL` / `string`） |
| [`assets/favicon.ico`](assets/favicon.ico) | 后端所服务、桌面端用作窗口外观的品牌图标 |
| [`assets/icon.png`](assets/icon.png) | 同一美术资源的 PNG，供无法读取 `.ico` 的目标使用 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [@lucky/api-server](../api/server/README.md)——在 `/favicon.ico` 服务该图标。
- [`apps/server/src/index.ts`](../../apps/server/src/index.ts)——用它为后端控制台窗口盖章。
- [`apps/desktop/src/main/window-options.ts`](../../apps/desktop/src/main/window-options.ts) 与 [`renderer/brand.ts`](../../apps/desktop/renderer/brand.ts)——桌面端的两个消费方。
- [`apps/desktop/electron-builder.config.mjs`](../../apps/desktop/electron-builder.config.mjs)——打包消费方。

-----

<a id="model-experience"></a>
## 模型体验

无——没有提示词接口。

## 已知限制与待办

<a id="known-limitations-and-deferred-work"></a>

- **两个文件，没有查找**——新增资源意味着手工加一个导出；没有目录扫描，也没有清单。
- **`import.meta.url` 必须在消费方的构建中存活**——改写或内联该表达式的打包器会破坏解析；桌面端因此对子路径用导入形式、对主进程用常量形式。
- **未施加 Windows 路径规范化**——`fileURLToPath` 已处理盘符形态，但把 `faviconPath` 拼进字符串的消费方得自己负责。
- **ICO 是唯一由 web 服务的资源**——`/favicon.ico` 在 API 服务中手工接线，因此第二个由 web 服务的文件需要自己的路由。

<a id="dev-note"></a>
### 开发者备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

要守住的规则是一文件一归属：若这份美术资源在某个 app 树里出现第二份拷贝，漂移会在整个发布周期里隐形，直到发行版露出错误的图标。待定问题：ICO 的 web 路由是否应作为辅助函数搬到这里（它目前住在 API 服务中，而那是唯一需要它的消费方）。

</details>
