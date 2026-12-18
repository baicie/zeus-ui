import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

/**
 * 独立配置：不修改根 vitest.config.ts（该 fixture 由检查脚本构建并启动）。
 * `CONSUMER_TARBALL_URL` 缺失时 spec 自身会抛错，不能静默通过。
 */
export default defineConfig({
  root: resolve(import.meta.dirname, '../..'),
  test: {
    name: 'consumer-tarball',
    environment: 'node',
    include: ['e2e/consumer-tarball/consumer-tarball.spec.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    pool: 'forks',
    fileParallelism: false,
  },
})
