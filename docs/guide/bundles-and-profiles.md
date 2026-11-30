# Bundle 与 Profile

## Profile 布局

```text
~/.lucky/profiles/default/
  package.json          dependencies + lucky.profile.bundles
  cordis.patch.yml      profile 级 patch
  cordis.yml            profile root include
  pnpm-workspace.yaml
  node_modules/
```

插件管理器把所有 lucky-agent 插件装进这个 pnpm root。一个 package 的 host 面孔通过 `lucky.bundle.patch` 提供组合行。

## 组合顺序

1. `lucky.profile.bundles` 中每个包的 patch 文件（按列表顺序）
2. `profiles/default/cordis.patch.yml`
3. `~/.lucky/cordis.patch.yml`

这是 dsh 的 patch overlay 语义；不要自己写第二套合并逻辑。

## 最小 patch

```yaml
- insert:
    - id: lucky-plugin-example
      name: lucky-plugin-example
```

- `id` 是树内唯一行 id。
- `name` 是包的导入名；从 profile 根解析。
- 需要字段/配置时按 dsh 的 patch 语法写（`insert` / `update` / `remove`），不要发明 `lucky` 专属字段。

## 生命周期

- 安装：pnpm add → 校验 → 写 dependencies + bundles → `plugins:changed` → `reloadLuckyPlugins()`。
- 卸载：pnpm remove → 从 bundles 移除 → reload。
- 更新：pnpm update → 重新对账 bundles → reload。
- 热重载会 dispose 旧 fiber 再 apply 新树；进程不重启。

## 手工排障

优先通过插件管理器；只有调试才手改 profile。手改后：

- 确认 `cordis.patch.yml` 是合法 YAML 数组；
- 确认包在 `node_modules` 中且 `main`/`exports` 可解析；
- 调用进程内 `reloadLuckyPlugins()` 或重启 backend。

profile 的 `lucky.profile.bundles` 与 dependencies 必须一致；管理器会维护，不要只改一边。
