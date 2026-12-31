# 安全模型

Lucky 插件默认是**受信任代码**，不是沙箱应用。

## 宿主插件

- 运行在 backend 的 Node 进程，拥有文件系统、网络、子进程、环境变量与所有 lucky 数据的完整权限。
- `ctx` 上的 lucky 产品服务不是权限边界；它们只是便利服务面。
- 安装 host 插件前必须审查源码与发布者；没有签名验证、权限清单或运行时沙箱。
- 构建脚本同样是代码执行；插件管理器会要求显式 `allowBuilds` 批准，但批准后脚本以你的用户权限运行。

## 客户端插件

- bundle 运行在窗口渲染进程，拥有 DOM、localStorage、fetch、`window.lucky` 桥的全部权限。
- 没有 CSP 例外之外的隔离；理论上可以读取页面上其他插件/窗口的数据。
- 客户端 bundle 被 Blob 加载；同源 fetch 可用。
- 不要从不可信 URL 加载 bundle；安装来源即信任来源。

## 安装来源

- npm 包、绝对路径、tarball、git 都会经 pnpm 安装到 profile；npm 的供应链风险同样存在。
- 没有 registry 白名单或签名策略；`allowBuilds` 只控制构建脚本，不控制运行时代码。
- 安装前可在临时 profile/测试机审查包内容。

## 最小权限实践

- Host 插件只声明需要的服务，不读取无关文件。
- Client 插件不把用户 token/密钥写入 DOM 或 URL。
- 托盘/窗口 handler 不执行未转义的 shell 命令。
- 卸载插件后清理它写入的持久数据（Lucky 没有自动清理）。
