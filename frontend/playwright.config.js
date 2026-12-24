import { defineConfig } from '@playwright/test';

const port = 3042;
const railway = process.env.KRIKBUZZ_LIVE_TEST === '1';
export default defineConfig({
  timeout: railway ? 45000 : 30000,
  testDir: './e2e',
  workers: 1,
  use: {
    baseURL: railway ? 'https://app-production-7bdbed3d.up.railway.app' : `http://127.0.0.1:${port}`,
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    trace: railway ? 'off' : 'retain-on-failure'
  },
  webServer: railway ? undefined : {
    command: 'node e2e/serve.cjs',
    url: `http://127.0.0.1:${port}/api/health`,
    env: { TEST_PORT: String(port) },
    timeout: 25_000
  }
});
