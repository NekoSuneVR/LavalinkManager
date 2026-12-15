import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runScenario } from './scenario.js';

const dataFolder = await mkdtemp(join(tmpdir(), 'lm-live-'));
try {
  await runScenario({
    socketPath: process.env.LM_DOCKER_SOCKET ?? '/var/run/docker.sock',
    dataFolder,
    log: (line) => {
      console.log(line);
    },
    probe: true,
  });
} catch (error) {
  console.log(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await rm(dataFolder, { recursive: true, force: true });
}
