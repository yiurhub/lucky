# 快速开始

## 环境

- Node.js 22+
- pnpm（仓库用 `nodeLinker: hoisted`；所有依赖提升到根 `node_modules`）
- 一个能运行的 Lucky：`pnpm dev`、`pnpm web` 或桌面版

## 最小客户端插件

一个 client-only 插件由三部分组成：清单、bundle 源文件、构建产物。

```json
{
  "name": "lucky-plugin-hello",
  "version": "0.1.0",
  "type": "module",
  "keywords": ["lucky-agent"],
  "exports": { "./client": "./lib/client.js" },
  "lucky": { "client": { "platform": "web" } },
  "peerDependencies": { "react": "^18.3.1" },
  "files": ["lib", "package.json"]
}
```

完整源码与构建命令见 [最小客户端插件](/examples/minimal-client-plugin)。

## 安装

打开控制台 → 插件 → 搜索插件，或直接输入：

- 本地绝对路径
- `github:owner/repo`
- `https://…/pkg.tgz`
- npm 包名

也可以在插件页的“安装来源”卡片里粘贴上述 spec。安装由 `@lucky/plugin-manager` 通过 pnpm 完成。

## 验证

1. 构建产物存在：`lib/client.js`。
2. 安装后 `/client-plugins/manifest.json` 返回该插件行。
3. 浏览器 DevTools 里确认 `window.__ModuleLoader__` 已加载 bundle。
4. 打开你的页面/窗口，或查看插件页的加载失败列表。

## 开发循环

- 改 **host** 代码：`pnpm dev:web` 的 watch 构建重建 `lib/`，dsh `hmr` 行热替换对应插件行；打进后端进程的模块需要重启进程。
- 改 **client** 代码：重新构建 `client.js`；后端按 rev 轮询发现变化后广播 `plugins:rebuilt`，客户端只替换该插件条目（无需整页刷新）。
- 不要依赖模块顶层状态；热重载会 dispose 再 apply。

## 下一步

- [包结构](/guide/package-anatomy)
- [客户端插件](/guide/client-plugins)
- [宿主插件](/guide/host-plugins)
- [样式与主题](/guide/styling)
