# Cookbook: adding a package

1. Pick the domain directory: `packages/<domain>/<name>` (domain repeats the seam word when the capability has one: `tts/tts`, `skill/skill`). Package name `@lucky/<name>`.
2. Copy an existing package's shape (`package.json`, `tsconfig.json`, `README.md`, `README.zh.md`, `README.i18n.yaml`, `src/index.ts`, `tests/`). `exports` map: `types` → `src/index.ts`, `default` → `lib/index.js`; further modules are subpath exports (`./frontmatter.js`). NodeNext: `.js` specifiers, `"type": "module"`.
3. Register the package in the workspace build: `scripts/build-plugins.mjs` builds `packages/*/*` libs; add to the owning `tsconfig` aggregate (`tsconfig.host.json` for Node packages, `tsconfig.client.json` for browser packages) if it is not glob-covered.
4. Peer/dependency pins for `@deepseek-ai/dsh*` mirror the `pnpm-workspace.yaml` catalog line — never float `*`. Workspace deps use `workspace:*`.
5. Run `pnpm install` (lockfile), `pnpm typecheck`, add the README pair and re-record hashes (`git hash-object`), then `pnpm build:plugins` and targeted vitest.
6. If the package is a console seam or capability with a plugin, add the `plugins/lucky-*` row and the comment row in `plugins/lucky-bundle/cordis.patch.yml`; document the row in the package README.
