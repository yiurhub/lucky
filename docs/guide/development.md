# 开发与发布流程

本页是 Lucky 仓库的开发、修复、分支、提交、版本与发布约定，沿用 dsh（deepseek-harness）的仓库流程：小步提交、分支开发、受保护历史、统一版本基线，以及由人创建发布 tag。`CLAUDE.md` 是日常工作的常驻约定，发布脚本在 `scripts/release/`。

## 核心原则

- `master` 始终可发布、可构建；开发与修复从最新 `origin/master` 开分支，不直接在 `master` 上提交。
- 一次改动只解决一个问题，提交保持原子、可审查；不混入无关格式化、构建产物或本机文件。
- 复用现有实现与 dsh 的设计，不另造并行机制；改动影响行为时，测试、文档与注释同步更新。
- 失败要显式暴露：校验、构建与脚本出错时修复根因，不绕过 gate。

## 分支管理

```bash
git fetch origin --prune
git switch -c fix/<scope> origin/master   # 或 feat/ docs/ chore/ refactor/ test/ release/
```

- 分支前缀：`feat/` 新功能，`fix/` 缺陷修复，`docs/` 仅文档，`chore/` 维护/依赖/流程，`refactor/` 不改变行为的重构，`test/` 仅测试。
- 并行开发各用一个 worktree，一个分支一个工作目录：`git worktree add ../lucky-<branch> <branch>`；不在同一检出里来回切分支。
- 同步上游用 rebase，并启用 `git config rerere.enabled true` 复用冲突解决记录；rebase 后逐个检查复用的冲突结果。
- 改写已推送分支只能用 `git push --force-with-lease`；远端已前移时中止，禁止使用裸 `--force`。只有分支作者明确要求时才用 merge-forward。
- 已审查的修复保持独立提交；只 amend 自己尚未推送、尚未审查的提交。
- 合并进 `master` 后删除该分支（本地与远端），并用 `git fetch --prune` 清理远端已删引用：

```bash
git switch master && git pull --ff-only
git branch -d <branch> && git push origin --delete <branch>
git fetch origin --prune
```

合并前确认分支已完全合入（`git branch --merged master`）；未合并分支只有在确认废弃后才强制删除。

## 提交规范

提交信息使用 Conventional Commits：`type(scope): summary`。

- `type`：`feat`、`fix`、`chore`、`docs`、`refactor`、`test`、`perf`、`revert`。
- `scope`：受影响的面或包，例如 `desktop`、`tray`、`mcp`、`gateway`、`release`、`dsh`。
- `summary` 用祈使句说明结果；原因、取舍与影响范围写进正文；破坏性变更加 `BREAKING CHANGE:` 脚注。
- 只暂存相关文件；不提交 `lib/`、`dist/`、`.build/`、`.env*`、`node_modules/`、`~/.lucky/` 数据或 `.tmp-*` 草稿。
- 每个文件恰好一个结尾换行；提交前运行 `git diff --cached --check`。
- 不跳过或禁用仓库检查；需要修正时改代码而不是绕过检查。

## 开发热更新

沿用 dsh 的形态，没有 vite dev server：窗口加载的是后端（或桌面壳 `lucky-app://`）提供的构建产物。

- **Host 模块**：`plugins/lucky-bundle/cordis.patch.yml` 的 `hmr` 行（dsh 的 `@deepseek-ai/dsh-hmr`）监听 `plugins/` 与 `packages/`；`pnpm dev:web` / `pnpm dev` 里的 `node scripts/build-plugins.mjs --watch` 重建 `plugins/*/lib` 与 `packages/*/*/lib`，对应条目在宿主树热替换（dispose + 重新导入），进程本身不需要重启。
- **Web 文档与已安装 client 插件**：`vite build --watch` 重建 `apps/web/dist`；后端 `packages/api/server/src/web-build-watch.ts` 沿用 dsh `client-hmr` 的 stat 轮询（`mtime` / `ctime` / `size` 哈希成 `rev`，500ms，打包态降为每小时），监视每个已安装插件的 `client.js` 和 `apps/web/dist/index.html`，变化时在总线发出 `plugins:rebuilt` `{ id, rev }`（dsh rebuilt 帧形状）。
- **浏览器**：内置插件 `@lucky/client-plugins-hmr` 监听 `plugins:changed`（图变更，按 `rev` 对账，只替换变更项）与 `plugins:rebuilt`（只替换该插件条目）；`id` 为 `@lucky/web` 时说明内置插件所在的文档已重建，整页 reload。每次事件 socket（重）连都会重新对账一次作为基线。

## 开发与修复流程

1. **先读再改**：从真实调用链确认根因；涉及 dsh 行为时读安装的 `node_modules/@deepseek-ai/*` 或 deepseek-harness 源码，不凭想象实现。
2. **开分支**：从最新 `origin/master` 建分支，工作区保持干净。
3. **最小实现**：优先删除与复用，遵循 `CLAUDE.md` 的 dsh-first、最小代码与 Windows-first 约定；不引入未请求的抽象或兼容层。
4. **同步消费者**：接口、字段、组件属性或文档描述变化时，更新全部调用方、README 对（`README.md` + `README.zh.md`）与相关注释，不留下过时描述。
5. **写可失败的测试**：非平凡逻辑留下能在缺陷回归时失败的检查；修复缺陷时先让新测试在旧实现上失败，再验证修复后通过。
6. **运行与改动面匹配的检查**：
   - 静态门禁：`pnpm check`（`typecheck` + `lint` + `check:versions`）。
   - 定向测试：`pnpm exec vitest run <测试文件>`；改完 API 或共享逻辑时跑 `pnpm test`。
   - 构建：改过 node 侧消费的包之后运行 `pnpm build:plugins` 或 `pnpm build`。`lib/` 是构建产物，node 侧按 `exports` 读 `lib/*.js`，tsx 测试读 `src/`，不重建会命中过期的 `lib/`。
7. **审查差异**：提交前检查 `git diff`，确认没有无关改动、调试残留、过期注释或文档；涉及桌面/浏览器渲染的改动只在用户允许时启动 GUI 目检。
8. **提交与合并**：按提交规范提交，rebase 到最新 `master`，在 `master` 上合并并推送；合并后删除工作分支。

## 国际化（i18n）

界面文案统一走 `@lucky/client-runtime/i18n.js`（沿用 dsh client-locale 的形态：按命名空间注册的扁平 `key → 模板` 词典、`{name}` 插值、英文回退、响应式切换）。和主题一样，i18n 控制是 lucky 的通用提供层，dsh 是默认实现层：语言偏好镜像到 dsh 的 `locale` 设置（`preference` 字段），其它引擎可通过实现 `AgentLocaleService`（`ctx.localeSync`）接入；dsh 自身设置页切换语言也会同步到 lucky 的所有窗口：

- 每个包/面板在自己的 `locales.ts` 里导出 `zh` 与 `en`（键集一致，`en` 以 `zh` 的键类型约束），模块加载时调用 `registerMessages('<namespace>', { zh, en })`；非组件代码用 `bindMessages('<namespace>')` 的稳定 `t`，React 组件内用 `useT('<namespace>')` 以订阅语言切换。查找顺序为：功能词典当前语言 → 功能词典 `en` → dsh 公共词典（`@deepseek-ai/dsh-client-locale` 的 `zh`/`en`）当前语言 → dsh 公共词典 `en`；已注册的额外语言包 id（如 `ja`）也同样可用。
- 键用语义化的扁平命名（`panel.title`、`form.saveFailed` 等），带变量用 `{name}` 占位，不要拼接字符串；可复用的公共词优先复用 dsh 公共词典里的键（`cancel`、`close`、`copy`、`retry` 等）；英文给出自然、简洁的译文。
- 不翻译数据标识、模型名、日志与协议字段；技术缩写（LLM、TTS、API Key、JSON）保持原样；禁止以 emoji 充当图标或文案装饰。
- 客户端 `@lucky/locale-sync` 插件在启动时读取 `locale.get` 并监听 `locale.changed`，`setLocale` 通过 `locale.set` 写入 dsh 设置；没有后端时会话仍用同源 `dsh:locale` 与 `storage` 事件同步。语言切换入口在设置 → 通用。

## 版本管理

- Lucky 只有一个版本基线：根 `package.json`、`packages/**/package.json`、`apps/*/package.json`、`plugins/*/package.json` 共享同一版本，`pnpm check:versions` 与 `pnpm release:verify` 检查漂移。
- 不手改单个 manifest 的版本号；用统一入口：

```bash
pnpm release:verify
pnpm release:lucky --dry-run patch   # 先看计划
pnpm release:lucky patch             # 写 manifest + pnpm-lock.yaml 并提交 release(lucky): <version>
```

- 发布脚本只修改工作树并提交 `release(lucky): <version>`；该提交合入 `master` 后由人创建并推送 tag `lucky-v<version>`，发布流程从该 tag 运行（`pnpm release:verify` 在有 `GITHUB_REF` 时校验 tag 与版本一致）。
- 破坏性变更提升 major 并在变更说明列出受影响的 ctx 服务、RPC 字段或窗口契约；预发布版本使用 semver 预发布后缀（如 `1.1.0-rc.1`），npm dist-tag 自动为 `next`。
- Lucky 的默认 dsh agent 版本只在 `pnpm-workspace.yaml` 的 catalog `@deepseek-ai/dsh` 声明一次；`pnpm release:dsh-agent <x.y.z>` 会同步 catalog、字面 pin 与插件 peer 范围并刷新 lockfile（需要 registry 访问），合并后同样由人打 `lucky-v<version>` tag。

## Desktop 发版

- Desktop 版本跟随 Lucky 统一版本；测试与每日构建用 `--build-version`（或 `LUCKY_DESKTOP_BUILD_VERSION`）扩展产品版本，不改 manifest；日期用实际创建时的 Asia/Shanghai 日期，序号按基准和日期从 1 递增：
  - 默认服务器 feed：`<version>-test.<date>.<seq>`（例如 `1.0.0-test.20261230.1`）。
  - GitHub Releases 的 nightly：`<version>-nightly.<date>.<seq>`（例如 `1.0.0-nightly.20261230.1`），因为 electron-updater 的 GitHubProvider 用 semver 预发布标识 `nightly` 选择通道。
- 生产发布使用 manifest 版本。生产 artifact 上传成功后记录 `lucky-v<version>` tag；GitHub Releases 更新来源的正式 Release 也用 `lucky-v<version>` 作为 tag（标题 `v<version>`），nightly 发布用 `v<version>`（semver 预发布标识 `nightly`）并标记 prerelease。
- 更新来源在打包时通过 `LUCKY_DESKTOP_UPDATE_SOURCE=default|github` 选择；仓库用 `LUCKY_DESKTOP_UPDATE_GITHUB_REPO`（默认 `yiurhub/lucky`）覆盖。细节见 `apps/desktop/README.md`。

## 发版前检查单

- [ ] 工作区干净，`master` 已同步 `origin/master`，待发版本已合入。
- [ ] `pnpm check`、`pnpm test`、`pnpm build` 通过（或记录了按改动面裁剪的检查及原因）。
- [ ] `pnpm release:verify` 通过，版本基线与 dsh agent 默认版本一致。
- [ ] 无遗留 `FIXME`；`TODO`/`XXX` 均为有意保留。
- [ ] 受影响的 README 对、JSDoc 与 docs 已同步。
- [ ] 发布后在正确提交上创建并推送 tag；已合并分支已清理。
