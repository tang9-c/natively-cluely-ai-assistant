import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  use: { channel: 'chrome' },
  testMatch: 'realtime-reply.spec.ts',
  webServer: { command: 'npm run dev -- --port 5180 --strictPort', url: 'http://localhost:5180' },
});
