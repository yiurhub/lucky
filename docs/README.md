# Lucky 插件开发文档源

这些 markdown 是控制台 **插件开发** 页（设置导航底部、插件上方）的唯一内容源。`pnpm build:docs` 把它们和 `docs/site.json` 的导航结构打成 `apps/web/public/plugin-docs/manifest.json`，由应用内的原生页面用 dsh `MarkdownText` 渲染——没有独立文档服务，也没有 iframe。

- 页面插件：`packages/client/ui-settings-docs`
- 文档构建：`pnpm build:docs`（`scripts/build-docs.mjs` → `apps/web/public/plugin-docs/manifest.json`）
- 站点结构：`docs/site.json`

API 的状态与已知缺口见 `reference/maturity.md`；不要把实验 API 当稳定契约。

面向仓库自身的 agent 开发/设计文档在 `docs/agents/`（不进入文档站）：入口见根 `AGENTS.md`。
