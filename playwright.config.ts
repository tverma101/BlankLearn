import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e/browser',
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'retain-on-failure',
    // Silent suite: no audible output, and the microphone is a fake device so recording tests need no permission or hardware.
    launchOptions: { args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }
  },
  webServer: [
    {
      command: 'npm run dev:server',
      url: 'http://127.0.0.1:4242/api/health',
      // A host-level PORT (for example from an IDE) must not move the API
      // away from the Vite proxy this test expects.
      env: { PORT: '4242' },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000
    },
    {
      command: 'npm run dev:client',
      url: 'http://localhost:5173',
      env: { PORT: '4242' },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000
    },
    {
      command: 'npx tsx tests/e2e/mock-ai-server.ts --port 4319',
      url: 'http://127.0.0.1:4319/health',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000
    }
  ]
});
