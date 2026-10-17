import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests/deployed',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120000,
  expect: { timeout: 30000 },
  use: {
    baseURL: process.env.E2E_BASE_URL,
    channel: 'chrome', headless: true,
    // Traces/HARs can retain Clerk cookies and authentication headers.
    trace: 'off', screenshot: 'off', video: 'off',
  },
  reporter: 'list',
})
