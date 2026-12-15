import { createLogger, Redactor } from '@lavalink-manager/crypto';

import { runAgent } from './agent.js';
import { type Config, loadConfig } from './config.js';
import { VERSION } from './version.js';

async function start(config: Config): Promise<void> {
  const redactor = new Redactor();
  if (config.token) redactor.register(config.token);
  const logger = createLogger(config.logLevel, redactor);
  const stopping = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM'] as const) {
    process.once(name, () => {
      logger.info('Stopping');
      stopping.abort();
    });
  }
  logger.info({ version: VERSION, manager: config.managerUrl }, 'Agent started');
  try {
    await runAgent(config, logger, stopping.signal);
    process.exit(0);
  } catch (error) {
    logger.fatal({ err: error }, 'The agent stopped');
    process.exit(1);
  }
}

try {
  await start(loadConfig(process.env));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
