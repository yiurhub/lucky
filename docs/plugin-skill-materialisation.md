# 插件 skill 物化机制

> 状态:设计分析 · 范围:`lucky plugin install` 把插件里的 `SKILL.md` 复制到 `~/.lucky/workspaces/skills/` 的路径选择

## 1. 现象

`~/.lucky/plugins/<name>/skills/<slug>/SKILL.md` 在 install 后会被复制为 `~/.lucky/workspaces/skills/plugin-<name>-<slug>/SKILL.md`,旁边留 `.skill-source.json` 标记来源。`lucky plugin uninstall <name>` 用这个 sidecar 反向清理。

ponytail 装完后 `workspaces/skills/` 多了 6 个 `plugin-ponytail-*` 目录,ponytail 自己的 plugin.json 声明 `provides: ["skill"]`。

## 2. 为什么 copy(而不直接读插件目录)

`src/services/skill.ts:152` 的 `list()` 只扫一个目录 `~/.lucky/workspaces/skills/<name>/SKILL.md`,不递归看 plugin 目录。让 loader 多扫一个根在写一行,但后续 5 个子系统都得跟:

- `workspaces/skills/` 的 mtime watcher — 热重载
- `~/.lucky/skills.json` 的 `disabled` 列表 — 启停
- skill FTS 索引(若启用)
- `lucky skill install / list / uninstall / search` 的 CLI 路径
- 备份与迁移脚本(备份插件目录 ≠ 备份技能数据)

单一根目录 = 这五处只对一份数据。`uninstall` 用 `.skill-source.json` 的 `source: "plugin:ponytail:ponytail-audit"` 反查(`plugin-install.ts:209`),所以"plugin 的 skill 不见了原 plugin 还在"这条边界靠 sidecar 守。

## 3. 命名 `plugin-<pluginName>-<skillSlug>`

不是 `plugin-<pluginName>`。避免插件内的 skill 名(`ponytail`)和用户自己装的同名技能撞车。slug 来自 `skills/` 子目录名。

## 4. 同一件事两套代码

- `plugin-install.ts:89` `materialiseSkill()` — 单文件老路径,写 `plugin-<pluginName>`,只处理根目录一个 `SKILL.md`
- `plugin-adapter.ts:106` Claude Code 适配器 — 多技能新路径,写 `plugin-<pluginName>-<skillSlug>`,遍历 `skills/<n>/SKILL.md`

`install()` 流程里这两条分支各自决定命名,没有统一抽象。ponytail 是 Claude Code 格式,走的是后者;纯 skill-only 插件走前者。短期不致命,长期容易再分裂。

## 5. 边界与坑

- **改源不生效**。装完改 `~/.lucky/plugins/ponytail/skills/ponytail/SKILL.md`,`workspaces/skills/plugin-ponytail-ponytail/SKILL.md` **不会同步**。没有 re-sync watcher,没有 `lucky plugin refresh`。要么重装,要么直接编辑副本(下次重装会被覆盖)。
- **双份存储**。磁盘上 SKILL.md 内容出现在 plugin 目录(源头)和 `workspaces/skills/`(投喂给 loader)两处。备份 plugin 目录不够,漏改的副本会让"源头"和"投喂"长期分叉。
- **uninstall 的清理半径**。`plugin-install.ts:205` 的 `uninstall()` 删 plugin 目录 + 删 `workspaces/skills/plugin-<name>`(注意:这里用的是 `plugin-<name>` 短名,不是 `plugin-<name>-<slug>`)。如果将来 skill-only 路径产出了 `plugin-<name>-<slug>`,uninstall 会漏。
- **迁移性**。`workspaces/skills/plugin-ponytail-ponytail` 离开本机去新机器时,如果新机器的 `plugins/ponytail/` 不存在,skill loader 仍能从 `workspaces/skills/` 读出来 — 但反查 `uninstall` 时 `.skill-source.json` 指的 plugin 路径不存在,uninstall 退化成"只删 skills 副本,plugin 目录不动"。

## 6. 替代方案(代码未选)

| 方案 | 改动 | 代价 |
|------|------|------|
| skill.ts 多根扫描 + origin tag | skill.ts 加一个根,frontmatter 标 origin | 上面 5 个子系统都跟;TS 路径解析逻辑要重排 |
| 符号链接代替 copy | `ln -s ../../plugins/<name>/skills/<slug> workspaces/skills/plugin-<name>-<slug>` | 跨机迁移/备份时链接全断;Windows 权限也是个常见坑 |
| plugin-loader 直接把 SKILL.md 注入 `<available_skills>` 索引 | bootstrap 时合并两个数据源 | skill 工具 `load()` 现在按"读文件系统"实现,要绕;动态增删插件时索引不更新 |
| copy 不变 + 加 re-sync hook | plugin 目录 mtime 变了重写副本 | 多一层 watcher,plugin 频繁改动会刷副本;不解决"跨机只有副本没源头" |

## 7. 当前选择的隐含承诺

"skill loader 只认一个目录,plugins 不开独立通道"这一条简化换来了:

- 单根热重载 / 单根备份 / 单根启停
- `lucky skill *` CLI 不用为插件分支
- skill 工具的 `load()` 行为一致(读文件 → 返回 markdown body)

代价:

- 源改后副本不跟(无 re-sync)
- 同一事两套代码路径(materialiseSkill vs adaptClaudePlugin)
- 副本脱离源头后 uninstall 行为退化成"只清副本"

短期可接受;plugin 生态变大后这两条会变成主要报障来源。最便宜的修补是给 `plugin install` 加个 `--sync` 参数,或加一个 `lucky plugin sync <name>` 把当前插件的 skills 全量重写到 workspaces/skills/。