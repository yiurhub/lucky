# 安装与更新

## 控制台

控制台 → 插件：

- 列表只显示已安装插件；内置插件单独列出；页头显示安装位置（`$DSH_HOME/profiles/web（或 desktop）`）。
- 「搜索插件」打开弹窗，搜索结果来自 npm 的 `lucky-agent` 关键字。
- 直接来源（绝对路径、tarball、git）也可以在搜索框里粘贴。
- 点「检查」先走 `inspect`：展示包的版本、能力面（client/host/bundle）和问题；确认后才安装。
- 安装时 pnpm 日志实时流进弹窗；卸载/更新的输出显示在插件页。
- bundle 行有「启用/停用」（`dsh.profile.bundles` 选择），不卸载也能下线。
- 依赖含构建脚本时出现「安装脚本需要许可」，允许后写入 `pnpm-workspace.yaml` 的 `allowBuilds` 并重跑安装。

## API

见 [插件管理器 API](/api/plugin-manager)。

## 安装来源

- npm：`pkg`、`@scope/pkg@^1.2.0`
- 绝对路径：`C:/work/my-plugin`（相对路径拒绝）
- tarball：`pkg.tgz` / `https://…/pkg.tgz`
- git：`github:owner/repo`、`git+https://…`、`git@host:…`

版本更新由 pnpm 解析；没有 Lucky 自创的版本范围语法。

## 安装校验

管理器会拒绝：

- 没有 client/host/bundle 任一入口（`lucky.client`、host 入口、`dsh.bundle.patch`）；
- host 入口但没有 `dsh.bundle.patch`；
- registry 包不存在或没有匹配版本；
- 含未批准的构建脚本（不会静默执行）。

失败会回滚已写入的依赖与 bundle 列表。

## 更新与卸载

- 更新：插件列表的「更新」调用 `pnpm update`；版本历史用「版本」查看。
- 卸载：确认弹窗；pnpm remove，并从 `dsh.profile.bundles` 移除。
- 启用/停用：只改 `dsh.profile.bundles`，不动包。
- 两者都会触发 `plugins:changed`：host tree reload，客户端按 rev 对账、只替换变更的插件条目。

## 热重载边界

- Host 代码修改：重新构建包 → 更新/重装（或 watch 构建触发 dsh `hmr` 行）→ reload；进程不重启。
- Client 代码修改：重新构建 `client.js` 后后端即可发现 `rev` 变化并广播 `plugins:rebuilt`，无需重装。
- 不要依赖模块顶层缓存；reload 会重建。
