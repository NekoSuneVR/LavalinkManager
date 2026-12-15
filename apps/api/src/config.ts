import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { generateMasterKey } from '@lavalink-manager/crypto';
import { z } from 'zod';

const environmentSchema = z.object({
  LM_HOST: z.string().default('127.0.0.1'),
  LM_PORT: z.coerce.number().int().min(0).max(65_535).default(4000),
  LM_PUBLIC_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3000'),
  LM_DATABASE_URL: z.string().min(1).default('./data/manager.db'),
  LM_MASTER_KEY: z.string().optional(),
  LM_MASTER_KEY_FILE: z.string().min(1).default('./data/keys/master.key'),
  LM_TRUST_PROXY: z.string().default('loopback'),
  LM_LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
});

export interface Config {
  readonly host: string;
  readonly port: number;
  /** Origin that browsers use, without a trailing slash. */
  readonly publicUrl: string;
  readonly databaseUrl: string;
  readonly masterKey: string | undefined;
  readonly masterKeyFile: string;
  readonly trustProxy: string[] | false;
  readonly logLevel: string;
}

export function loadConfig(environment: NodeJS.ProcessEnv): Config {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  const env = parsed.data;
  return {
    host: env.LM_HOST,
    port: env.LM_PORT,
    publicUrl: new URL(env.LM_PUBLIC_URL).origin,
    databaseUrl: env.LM_DATABASE_URL,
    masterKey: env.LM_MASTER_KEY,
    masterKeyFile: env.LM_MASTER_KEY_FILE,
    trustProxy:
      env.LM_TRUST_PROXY === 'none' ? false : env.LM_TRUST_PROXY.split(',').map((s) => s.trim()),
    logLevel: env.LM_LOG_LEVEL,
  };
}

export interface MasterKeys {
  readonly keys: string[];
  /** True when a key file was created just now. The administrator must back it up. */
  readonly generated: boolean;
}

/** Keys are separated by commas or new lines, newest first. `#` starts a comment in a file. */
export function loadMasterKeys(config: Config): MasterKeys {
  const split = (text: string) =>
    text
      .split(/[\n,]/)
      .map((line) => line.replace(/#.*/, '').trim())
      .filter((line) => line !== '');

  if (config.masterKey) return { keys: split(config.masterKey), generated: false };
  if (existsSync(config.masterKeyFile)) {
    return { keys: split(readFileSync(config.masterKeyFile, 'utf8')), generated: false };
  }
  const key = generateMasterKey();
  mkdirSync(dirname(config.masterKeyFile), { recursive: true, mode: 0o700 });
  writeFileSync(config.masterKeyFile, `${key}\n`, { mode: 0o600, flag: 'wx' });
  chmodSync(config.masterKeyFile, 0o600);
  return { keys: [key], generated: true };
}
