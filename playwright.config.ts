import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './tests',
  timeout: 25000,
  expect: { timeout: 5500 },
  use: {
    browserName: 'webkit',
    baseURL: 'http://127.0.0.1:14720',
    viewport: { width: 1312, height: 784 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --port 14720 --host 127.0.0.1',
    url: 'http://127.0.0.1:14720',
    reuseExistingServer: true,
  },
})
