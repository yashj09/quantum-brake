import { defineConfig } from 'vitest/config'

// Reads from live Aevum RPC, so it stays out of `pnpm -r test` and CI: pnpm --filter @quantum-brake/brake-sdk test:live
export default defineConfig({ test: { include: ['test/live/*.test.ts'], testTimeout: 30_000 } })
