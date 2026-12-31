# 成熟度与缺口

这份文档回答两个问题：**哪些接口能用**，**哪些还不是生产级 1.0**。

## 状态表

| 表面 | 状态 | 说明 |
|---|---|---|
| Cordis 宿主树（Loader/Include/patch overlay） | **稳定** | 按 dsh 方式组合；profile、bundle patch、热 reload 已用真实 host 插件验证 |
| Profile / bundle patch | **稳定** | `$DSH_HOME/profiles/web（或 desktop）`；组合顺序固定 |
| 热加载范围 | **部分** | 已安装的 host 插件走 dsh `hmr` 行热替换；client 插件按 dsh `client-hmr` 形态以 `rev` 对账、单条替换（`plugins:rebuilt`）；内置页面/窗口是构建期 roster，需要重建 web 文档并整页 reload |
| 插件管理器（安装/卸载/更新/版本/来源） | **稳定（有环境前提）** | pnpm 12 在 Windows 上有已知 node_modules 问题；包校验/回滚/allowBuilds 已测 |
| Client Cordis kernel | **Beta** | Context、effect 归属、热重载可用；bundle 协议仍是低层脚本 |
| 固定 require 表 | **稳定但受限** | 7 个模块；不是通用 npm 解析 |
| Console 页面注册表 | **稳定** | 14 个内置页面使用；icon 必须来自现有集合 |
| OS 窗口 | **内置稳定 / 第三方 Beta** | 清单 + `ctx.windows` 可用；内置窗口已改为自挂载，第三方仍走 main 兜底 |
| 宠物 surfaces/actions/tools | **稳定** | 内置宠物窗口使用；`client-tool` 路径可用 |
| `ctx.slots` | **实验** | 新加；只覆盖宠物窗口；没有 dsh 式声明/inject/locale |
| 主题与令牌 | **稳定** | 令牌来自 dsh；亮/暗/跟随系统运行时已验证 |
| 托盘菜单注入 | **Beta** | 新 API；已用真实 host 插件端到端验证；无子菜单/图标 |
| SDK / API 版本协商 | **缺失** | 包版本 0.1.0；没有兼容性检查 |
| 安装插件的 CSS/资源管线 | **缺失** | 只能注入 `<style>` 或内联；不能加载 CSS 文件/相对资源 |
| 插件测试 harness | **缺失** | 仓库只有 typecheck/lint/test；第三方需自建 smoke |
| 权限/沙箱/签名 | **缺失（设计为受信代码）** | host 与 client 都是全权限 |

## 这不是“全部生产成熟”

如果“生产成熟”意味着 1.0 稳定 API、权限模型、兼容承诺、测试 harness，那么当前**不是**。可以用于：

- 内部/自用 host 插件（托盘、自动化、数据扩展）；
- 已验证场景的 console 页面和宠物 surface；
- 受控分发的 client 插件。

不建议：

- 把 `ctx.slots` 当稳定契约发布；
- 依赖 client runtime 的深层 store 实现；
- 在不可信来源上自动安装 host 插件；
- 假设 API 在 minor 版本不会变。

## 与 dsh 的关系

**沿用 dsh/Cordis**：

- Cordis Context/fiber/effect、Loader/Include、patch overlay；
- profile 布局与 bundle 顺序；
- `lucky.client` ↔ `dsh.client` 的清单形状；
- 安装来源语法（`parseInstallSpec` 从 dsh 移植）；
- 主题令牌与亮暗模式。

**Lucky 自有**：

- `ctx.pages` / `ctx.windows` / `ctx.petSurfaces` / `ctx.petActions` / `ctx.petTools` 注册表；
- 直接挂在宿主 `ctx` 上的产品服务（`ctx.tray`、`ctx.personas`、`ctx.adapters`、`ctx.luckyConfig`）；
- 托盘菜单注入；
- `ctx.slots` 的最小实现（宠物窗口）；
- 插件管理器 UI/API。

所以：**核心是 dsh/Cordis 形态，但 UI 组合还没完全变成 dsh 的 slot 系统。** 本文档不把 Lucky 自有扩展点称为 “dsh API”。

## 下一阶段建议

1. 给 client bundle 提供官方构建 helper/lint，解决 JSX/require 表的 ergonomics。
2. 把 `ctx.slots` 升级为带声明、作用域、locale 的 dsh 式 slot 服务，并迁移 pages/windows。
3. 增加 API 版本字段与兼容检查；SDK 走 semver。
4. 提供官方插件模板、测试 harness 和示例仓库。
5. 设计 host 权限/能力声明（至少文档化数据访问范围）。
6. 托盘支持子菜单/图标/动态状态。
