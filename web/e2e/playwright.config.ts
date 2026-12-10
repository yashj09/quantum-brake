import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results',
  timeout: 180_000,
  workers: 1,
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
})
