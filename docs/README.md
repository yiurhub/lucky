# Lucky 插件开发文档源

这些 markdown 是 VitePress 文档站的唯一内容源。构建产物放到 `apps/web/public/plugin-docs/`，由控制台 **插件开发** 页（设置导航底部、插件上方）以 iframe 加载；使用 VitePress 的标准 Vue 文档布局（导航、侧边栏、搜索）。

- 页面插件：`packages/client/ui-settings-docs`
- 文档构建：`pnpm build:docs`（`scripts/build-docs.mjs` → VitePress → `apps/web/public/plugin-docs/`）
- 单独预览：`pnpm docs:dev` → http://127.0.0.1:5174/
- 修改 markdown 后运行 `pnpm build:docs && pnpm --filter @lucky/web build`。

API 的状态与已知缺口见 `reference/maturity.md`；不要把实验 API 当稳定契约。

面向仓库自身的 agent 开发/设计文档在 `docs/agents/`（VitePress 通过 `srcExclude` 排除，不进入文档站）：入口见根 `AGENTS.md`。
