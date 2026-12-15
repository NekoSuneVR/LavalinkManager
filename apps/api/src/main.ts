import { Redactor } from '@lavalink-manager/crypto';
import { openDatabase } from '@lavalink-manager/db';

import { buildApp } from './app.js';
import { loadConfig, loadMasterKeys } from './config.js';
import { createLogger } from './logger.js';
import { prepareSetup } from './routes/setup.js';

const config = loadConfig(process.env);
const redactor = new Redactor();
const logger = createLogger(config.logLevel, redactor);

try {
  const database = await openDatabase(config.databaseUrl);
  if (database.backupPath) {
    logger.info({ path: database.backupPath }, 'Backed up the database before updating it');
  }
  const { keys, generated } = loadMasterKeys(config);
  for (const key of keys) redactor.register(key);
  if (generated) {
    logger.warn(
      { path: config.masterKeyFile },
      'Created a new encryption key. Back up this file separately: stored credentials cannot be recovered without it.',
    );
  }

  const { app, context } = await buildApp({
    config,
    database,
    masterKeys: keys,
    logger,
    redactor,
  });
  await context.jobs.schedule('system.prune', 'system.prune', '30 3 * * *');
  const setupCode = await prepareSetup(context);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    logger.info('Stopping');
    app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        logger.error({ err: error }, 'Could not stop cleanly');
        process.exit(1);
      },
    );
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  await app.listen({ host: config.host, port: config.port });
  context.jobs.start();
  if (setupCode) {
    logger.warn(`Open ${config.publicUrl}/setup to create the first account.`);
    logger.warn(`Setup code: ${setupCode}`);
  }
} catch (error) {
  logger.fatal({ err: error }, 'Could not start');
  process.exitCode = 1;
}
