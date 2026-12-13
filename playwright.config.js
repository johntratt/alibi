// End-to-end tests: real Chromium with the unpacked extension loaded. See test/e2e/.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 60_000,
  workers: 1, // one persistent browser profile at a time
  reporter: [['list'], ['json', { outputFile: 'test-results/e2e.json' }]],
  webServer: {
    command: 'node tools/serve.js 8765',
    url: 'http://localhost:8765/test/e2e/page.html',
    reuseExistingServer: true,
  },
});
