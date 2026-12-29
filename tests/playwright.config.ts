import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  workers: 1, // the files build on the same disposable installation, in name order
  maxFailures: 1, // later tests need the data of earlier ones
  timeout: 60_000,
  reporter: [['list'], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    actionTimeout: 8_000,
    baseURL: 'http://localhost:18080', screenshot: 'only-on-failure', trace: 'retain-on-failure',
    // Optional: use an installed Chromium or Chrome instead of the one from `npx playwright install chromium`.
    launchOptions: { executablePath: process.env['QORVEX_TEST_BROWSER'] || undefined },
  },
});
