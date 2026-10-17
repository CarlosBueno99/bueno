import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests/migration-ui',
  workers: 1,
  fullyParallel: false,
  timeout: 120000,
  expect: { timeout: 30000 },
  use: {
    baseURL: process.env.FRONTEND_URL,
    channel: 'chrome', headless: true,
    trace: 'off', screenshot: 'off', video: 'off',
  },
  reporter: 'list',
})
