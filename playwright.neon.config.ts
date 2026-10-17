import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests/neon-browser', workers: 1, fullyParallel: false,
  timeout: 90000, expect: { timeout: 20000 },
  use: { channel: 'chrome', headless: true, trace: 'off', screenshot: 'off', video: 'off' },
  reporter: 'list',
})
