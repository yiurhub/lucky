import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { luckySourcePlugin } from './vitest.shared.ts'

const root = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  plugins: [luckySourcePlugin()],
  resolve: {
    alias: [
      // The published dsh client entry is a browser module-loader bundle
      // (`window.__ModuleLoader__.load`); tests load the same TS source entry
      // the web build aliases.
      {
        find: /^@deepseek-ai\/dsh-client-ui-primitives\/client$/u,
        replacement: join(root, 'node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/index.ts'),
      },
      {
        find: /^@deepseek-ai\/dsh-client-ui-slots\/client$/u,
        replacement: join(root, 'node_modules/@deepseek-ai/dsh-client-ui-slots/src/client/index.ts'),
      },
    ],
  },
  test: {
    environment: 'node',
    setupFiles: ['./scripts/test-dom-environment.ts'],
    include: [
      'packages/*/*/tests/**/*.spec.{ts,tsx}',
      'plugins/*/tests/**/*.spec.{ts,tsx}',
      'apps/*/tests/**/*.spec.{ts,tsx}',
      'scripts/**/*.spec.ts',
    ],
    // Node 24 aborts in its CJS lexer from worker threads; forked workers avoid
    // that shared thread path (dsh's pool choice).
    pool: 'forks',
    fileParallelism: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
