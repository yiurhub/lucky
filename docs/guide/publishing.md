# 发布

## 发布前清单

- `keywords` 含 `lucky-agent`，让它出现在插件页的 npm 搜索里；识别本身看包声明的 lucky 面。
- client/host 入口已构建；`files` 包含运行时产物与 patch。
- client 产物是**单文件自注册脚本**（调用 `__ModuleLoader__.load`）。
- host 产物是可直接 import 的 Node 模块；`dsh.bundle.patch` 存在。
- `peerDependencies.react` 为 18.x（client）。
- README 描述安装来源、权限/网络行为、支持的 Lucky 版本。
- 没有把开发依赖、`src`、测试或本机路径打进包。

## 版本

- 使用 semver；`pnpm update` 按 package.json 的范围解析。
- 没有 Lucky 专属的兼容性元数据或 API 版本协商；在 README 写清测试过的 Lucky/Cordis 版本。
- 破坏性改动提升 major，并在变更说明里列出受影响的 ctx 服务/slot 名。

## 发布

```bash
npm publish
```

包名可以是 `lucky-plugin-*` 或 `@scope/lucky-*`；没有命名强制规则，但建议带 `lucky-plugin` 便于搜索。

## 安装验证

发布后从一个干净环境：

1. 在插件页搜索包名，或输入 `pkg@version`。
2. 安装；确认 `/client-plugins/manifest.json` 清单与 `plugins.list` RPC 均有行。
3. 打开对应页面/窗口/托盘项，检查浏览器 console 和 backend 日志。
4. 卸载，确认 profile 清理且窗口恢复。

## Host 权限声明

当前没有权限清单。README 必须明确 host 插件能做什么（文件、网络、子进程）；安装者只能靠审查源码和包来源判断。
