import { defineConfig } from '@playwright/test';
import { starterChatStorage } from './tests/support/starter-chat-storage';
const baseURL = 'http://127.0.0.1:4173';
export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false, workers: 1,
  use: { baseURL, contextOptions: { storageState: starterChatStorage(baseURL) }, trace: 'retain-on-failure' },
  webServer: {
    command: 'node --import tsx tests/e2e-server.ts',
    url: 'http://127.0.0.1:4173/api/session', reuseExistingServer: false, timeout: 30_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
  },
});
