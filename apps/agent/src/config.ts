import { z } from 'zod';

/** Compose passes on an unset variable as empty text. */
const optional = z
  .string()
  .trim()
  .transform((text) => (text === '' ? undefined : text))
  .optional();
const yesNo = z.enum(['true', 'false']).default('false');

const environmentSchema = z.object({
  LM_MANAGER_URL: z.url({ protocol: /^https?$/ }),
  LM_ENROL_TOKEN: optional,
  LM_ENROL_TOKEN_FILE: optional,
  LM_AGENT_DATA: z.string().min(1).default('./data'),
  LM_DOCKER_SOCKET: z
    .string()
    .min(1)
    .default(process.platform === 'win32' ? '\\\\.\\pipe\\docker_engine' : '/var/run/docker.sock'),
  LM_ALLOW_HTTP: yesNo,
  LM_LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error']).default('info'),
});

export interface Config {
  /** Origin of the manager, without a trailing slash. */
  readonly managerUrl: string;
  readonly token: string | undefined;
  readonly tokenFile: string | undefined;
  readonly dataFolder: string;
  readonly dockerSocket: string;
  /** The connection is not encrypted, so it must stay inside a private network. */
  readonly privateOnly: boolean;
  readonly logLevel: string;
}

const isLoopback = (hostname: string) =>
  hostname === 'localhost' || hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname);

export function loadConfig(environment: NodeJS.ProcessEnv): Config {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  const env = parsed.data;
  const url = new URL(env.LM_MANAGER_URL);
  const encrypted = url.protocol === 'https:';
  if (!encrypted && !isLoopback(url.hostname) && env.LM_ALLOW_HTTP !== 'true') {
    throw new Error(
      'LM_MANAGER_URL must start with https://. For a manager in your own private network or VPN, you can set LM_ALLOW_HTTP=true.',
    );
  }
  return {
    managerUrl: url.origin,
    token: env.LM_ENROL_TOKEN,
    tokenFile: env.LM_ENROL_TOKEN_FILE,
    dataFolder: env.LM_AGENT_DATA,
    dockerSocket: env.LM_DOCKER_SOCKET,
    privateOnly: !encrypted,
    logLevel: env.LM_LOG_LEVEL,
  };
}
