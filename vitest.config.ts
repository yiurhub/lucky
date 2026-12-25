import { defineConfig } from 'vitest/config'
import { luckySourcePlugin } from './vitest.shared.ts'

export default defineConfig({
  plugins: [luckySourcePlugin()],
  test: {
    environment: 'node',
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
