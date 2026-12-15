import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createLogger, generateMasterKey, Redactor, totpCode } from '@lavalink-manager/crypto';
import { type OpenDatabase, openDatabase } from '@lavalink-manager/db';

import { openTestPostgres } from '../../../packages/db/test/support.js';
import { type App, type AppOptions, buildApp } from '../src/app.js';
import type { Context } from '../src/context.js';
import { prepareSetup } from '../src/routes/setup.js';

export const ORIGIN = 'http://localhost:3000';
export const PASSWORD = 'correct horse battery';

export const databaseKinds = ['sqlite', 'postgres'] as const;
export type Kind = (typeof databaseKinds)[number];

export function testDatabase(kind: Kind): Promise<OpenDatabase> {
  return kind === 'sqlite' ? openDatabase(':memory:') : openTestPostgres();
}

export interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | number | undefined>;
  readonly text: string;
  // Tests read many different shapes, and a wrong one fails the test anyway.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly body: any;
}

/** Behaves like a browser: keeps cookies and sends the dashboard's origin. */
export class Client {
  readonly cookies = new Map<string, string>();
  headers: Record<string, string> = { origin: ORIGIN };

  constructor(private readonly app: App) {}

  async send(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: object,
  ): Promise<Reply> {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const response = await this.app.inject({
      method,
      url: path.startsWith('/api/') ? path : `/api/v1${path}`,
      headers: { ...this.headers, ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { payload: body }),
    });
    for (const { name, value } of response.cookies) {
      if (value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const isJson = String(response.headers['content-type']).includes('application/json');
    return {
      status: response.statusCode,
      headers: response.headers,
      text: response.body,
      body: isJson && response.body !== '' ? JSON.parse(response.body) : null,
    };
  }

  get = (path: string) => this.send('GET', path);
  post = (path: string, body?: object) => this.send('POST', path, body);
  put = (path: string, body?: object) => this.send('PUT', path, body);
  patch = (path: string, body?: object) => this.send('PATCH', path, body);
  delete = (path: string) => this.send('DELETE', path);

  login = (username: string, password = PASSWORD) =>
    this.post('/auth/login', { username, password });
}

export interface TestApp {
  readonly app: App;
  readonly context: Context;
  readonly masterKey: string;
  /** Everything the server logged. */
  readonly logs: string[];
  readonly setupCode: string;
  client(): Client;
  signedIn(username: string): Promise<Client>;
}

export const bareTestApp = async (
  kind: Kind = 'sqlite',
  overrides: Partial<AppOptions> = {},
): Promise<TestApp> => {
  const logs: string[] = [];
  const redactor = new Redactor();
  const masterKey = generateMasterKey();
  const { app, context } = await buildApp({
    config: {
      host: '127.0.0.1',
      port: 0,
      publicUrl: ORIGIN,
      agentUrls: [ORIGIN],
      agentImage: 'lavalink-manager-agent:local',
      localAgentTokenFile: undefined,
      databaseUrl: ':memory:',
      artifactFolder: join(tmpdir(), `lm-artifacts-${randomUUID()}`),
      versionChecks: false,
      masterKey: undefined,
      masterKeyFile: '',
      trustProxy: ['loopback'],
      logLevel: 'debug',
    },
    database: overrides.database ?? (await testDatabase(kind)),
    masterKeys: [masterKey],
    logger: createLogger('debug', redactor, { write: (line) => void logs.push(line) }),
    redactor,
    rateLimits: { general: 100_000, signIn: 100_000 },
    jobTimings: { pollMs: 10, leaseMs: 300, retryBaseMs: 10 },
    ...overrides,
  });
  const client = () => new Client(app);
  return {
    app,
    context,
    masterKey,
    logs,
    setupCode: (await prepareSetup(context)) ?? '',
    client,
    async signedIn(username) {
      const signedIn = client();
      const response = await signedIn.login(username);
      if (response.body?.status !== 'signed-in') throw new Error(response.text);
      return signedIn;
    },
  };
};

/** A manager with the owner account `ada`. */
export async function createTestApp(kind?: Kind, overrides?: Partial<AppOptions>) {
  const test = await bareTestApp(kind, overrides);
  const response = await test.client().post('/setup', {
    code: test.setupCode,
    username: 'ada',
    displayName: 'Ada',
    password: PASSWORD,
  });
  if (response.status !== 204) throw new Error(response.text);
  return test;
}

export async function createUser(test: TestApp, username: string, roleIds: string[]) {
  const owner = await test.signedIn('ada');
  const created = await owner.post('/users', {
    username,
    displayName: username,
    password: PASSWORD,
    roleIds,
  });
  if (created.status !== 201) throw new Error(created.text);
  return { client: await test.signedIn(username), id: created.body.id as string };
}

/** Turns on two-factor for a signed-in client. */
export async function enableTwoFactor(client: Client) {
  const setup = await client.post('/account/two-factor/setup');
  const secret = setup.body.secret as string;
  const codeAt = (offset: number) => totpCode(secret, Math.floor(Date.now() / 30_000) + offset);
  // The previous code is still accepted, and leaves the current one unused for the test.
  const enabled = await client.post('/account/two-factor/enable', { code: codeAt(-1) });
  if (enabled.status !== 200) throw new Error(enabled.text);
  return {
    recoveryCodes: enabled.body.recoveryCodes as string[],
    // One ahead, so that a test running across a 30-second boundary still passes.
    code: () => codeAt(1),
  };
}

export async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error('Timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
