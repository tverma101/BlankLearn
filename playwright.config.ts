import { defineConfig } from '@playwright/test';

// Tests run against a built copy of the app: each test opens a fresh page, and
// the dev server's hundreds of small modules cost about 40% more CPU than the
// bundle, which builds in a second.
//
// These ports are not the dev ones, so a run never tests another checkout's
// `npm run dev`. E2E_WEB_PORT, E2E_API_PORT and E2E_MOCK_PORT move a run aside
// so two checkouts can test at once; a server already on a port set that way is reused.
const web = process.env.E2E_WEB_PORT || '5183';
const api = process.env.E2E_API_PORT || '4252';
const mock = Number(process.env.E2E_MOCK_PORT || '4319');
process.env.E2E_MOCK_PORT ??= String(mock);
const reuse = (name: string) => !process.env.CI && Boolean(process.env[name]);

// Three is the best speed for the CPU spent on a 10-core Mac: a fourth worker
// saves 10% of the time and leaves no fast core free. CI splits the suite over machines instead.
const workers = process.env.CI ? 1 : 3;

export default defineConfig({
  testDir: 'tests/e2e/browser',
  fullyParallel: false,
  workers,
  // Playwright's own CI settings: a leftover test.only fails the run, and a test that only
  // passes on a second try is listed as "flaky" instead of failing work it has nothing to do with.
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${web}`,
    // Recording every test is costly. Locally, rerun a failure with `--last-failed --trace on`.
    trace: process.env.CI ? 'retain-on-failure' : 'off',
    // The offline worker downloads the whole app on a first visit; the test about it turns it back on.
    serviceWorkers: 'block',
    // Silent suite: no audible output, and the microphone is a fake device so recording tests need no permission or hardware.
    launchOptions: { args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }
  },
  webServer: [
    {
      command: 'npx tsx src/server/index.ts',
      url: `http://127.0.0.1:${api}/api/health`,
      // A host-level PORT (for example from an IDE) must not move the API
      // away from the proxy this test expects. Parallel browser workers share
      // loopback, so disable the per-IP rate limiter for E2E runs.
      env: { PORT: api, RATE_LIMIT_MAX: '0' },
      reuseExistingServer: reuse('E2E_API_PORT'),
      timeout: 120_000
    },
    {
      command: `npx vite build --outDir dist-e2e --emptyOutDir --logLevel warn && npx vite preview --outDir dist-e2e --port ${web} --strictPort`,
      url: `http://localhost:${web}`,
      // BLANKLEARN_SILENT stubs speechSynthesis in the page (vite.config.ts); --mute-audio covers the rest.
      env: { PORT: api, BLANKLEARN_SILENT: '1' },
      reuseExistingServer: reuse('E2E_WEB_PORT'),
      timeout: 120_000
    },
    // One per worker: tests read and clear the mock's request log.
    ...Array.from({ length: workers }, (_, i) => ({
      command: `npx tsx tests/e2e/mock-ai-server.ts --port ${mock + i}`,
      url: `http://127.0.0.1:${mock + i}/health`,
      reuseExistingServer: false,
      timeout: 30_000
    }))
  ]
});
