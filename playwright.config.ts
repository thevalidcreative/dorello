import { defineConfig, devices } from '@playwright/test'

/** The website in every engine. Set E2E_URL to test a deployed copy instead of a local build. */
const url = process.env.E2E_URL ?? 'http://localhost:4173'
export default defineConfig({
  testDir: 'e2e', timeout: 180_000, expect: { timeout: 15_000 }, workers: process.env.CI ? 1 : 2, retries: process.env.CI ? 1 : 0, forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['github'], ['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: url, screenshot: 'only-on-failure', trace: 'off', acceptDownloads: true },
  ...(process.env.E2E_URL ? {} : { webServer: { command: 'npm run preview -- --port 4173 --strictPort', url, reuseExistingServer: true } }),
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } } },
    { name: 'webkit', use: devices['Desktop Safari'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'iphone', use: devices['iPhone 15'] },
    { name: 'android', use: devices['Pixel 7'] },
  ],
})
