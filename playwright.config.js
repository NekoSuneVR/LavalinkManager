import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

import { defineConfig } from '@playwright/test';

const url = 'http://localhost:3100';

// Workers load this file too, and only the first process may choose the folder.
process.env.LM_E2E_DIR ??= mkdtempSync(join(tmpdir(), 'lm-e2e-'));
const data = process.env.LM_E2E_DIR;

/**
 * Runs the built API and dashboard with an empty database. Run `pnpm build` first. The API needs
 * port 4000, because the dashboard stores that address when it is built.
 */
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: false,
  workers: 1,
  // Generous, because a busy machine is slow but not wrong.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: url,
    // An installed browser, so that nothing has to be downloaded. For example: chrome or msedge.
    channel: process.env.LM_E2E_BROWSER ?? 'chrome',
    trace: 'retain-on-failure',
    locale: 'en-GB',
  },
  webServer: [
    {
      command: 'node apps/api/dist/main.js',
      env: {
        LM_PUBLIC_URL: url,
        LM_DATABASE_URL: join(data, 'manager.db'),
        LM_MASTER_KEY_FILE: join(data, 'master.key'),
        LM_ARTIFACT_FOLDER: join(data, 'artifacts'),
        // Tests bring their own versions, so that they work without the internet.
        LM_VERSION_CHECKS: 'off',
        LM_LOCAL_AGENT_TOKEN_FILE: join(data, 'agent', 'token'),
      },
      // Playwright stores the code in process.env.SETUP_CODE.
      wait: { stdout: /Setup code: (?<setup_code>[\w-]+)/ },
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      command: 'pnpm --filter @lavalink-manager/web exec next start -H 127.0.0.1 -p 3100',
      url: `${url}/login`,
      reuseExistingServer: false,
    },
  ],
});
