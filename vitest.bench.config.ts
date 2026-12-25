import { defineConfig } from 'vitest/config'
import { luckySourcePlugin } from './vitest.shared.ts'

/**
 * Performance benchmarks. Run with `pnpm bench` (`vitest bench -c
 * vitest.bench.config.ts`). Benchmarks isolate temp HOME/sockets themselves.
 */
export default defineConfig({
  plugins: [luckySourcePlugin()],
  test: {
    environment: 'node',
    include: ['**/*.bench.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/lib/**', '**/.build/**'],
    fileParallelism: true,
    maxWorkers: 2,
    testTimeout: 600_000,
    hookTimeout: 120_000,
    disableConsoleIntercept: true,
  },
})
