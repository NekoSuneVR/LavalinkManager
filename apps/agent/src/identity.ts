import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

import {
  type AgentKey,
  generateAgentKey,
  hashToken,
  keyFingerprint,
} from '@lavalink-manager/crypto';
import { enrolResponseSchema, errorSchema } from '@lavalink-manager/shared';
import type { Logger } from 'pino';
import { z } from 'zod';

import type { Config } from './config.js';
import { managerConnection } from './network.js';
import { JsonFile, readIfPresent } from './storage.js';
import { VERSION } from './version.js';

const keySchema = z.object({ publicKey: z.string(), privateKey: z.string() });
const identitySchema = enrolResponseSchema.extend({ key: keySchema, tokenHash: z.string() });
export type Identity = z.infer<typeof identitySchema>;

const fileSchema = z.object({
  identity: identitySchema.nullable(),
  /** Saved before asking, so that a lost answer can be asked for again with the same key. */
  pending: z.object({ tokenHash: z.string(), key: keySchema }).nullable(),
});

/** The manager answered, and will give the same answer again. */
class Refused extends Error {}

function post(config: Config, path: string, body: object): Promise<unknown> {
  const url = new URL(path, config.managerUrl);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = send(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(15_000),
        ...managerConnection(config.managerUrl, config.privateOnly),
      },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          text += chunk;
          if (text.length > 64 * 1024) response.destroy(new Error('The answer is too large'));
        });
        response.on('error', reject);
        response.on('end', () => {
          const status = response.statusCode ?? 0;
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            reject(new Error(`The manager answered ${status} with something that is not JSON`));
            return;
          }
          if (status === 200) resolve(json);
          else {
            const error = errorSchema.safeParse(json);
            const message = error.success ? error.data.error.message : `Status ${status}`;
            reject(status === 401 ? new Refused(message) : new Error(message));
          }
        });
      },
    );
    outgoing.on('error', reject);
    outgoing.end(JSON.stringify(body));
  });
}

export class Enrolment {
  readonly #file: JsonFile<typeof fileSchema>;
  /** Tokens that the manager refused, so that each is tried only once. */
  readonly #refused = new Set<string>();

  constructor(
    private readonly config: Config,
    private readonly logger: Logger,
  ) {
    this.#file = new JsonFile(config.dataFolder, 'identity.json', fileSchema);
  }

  async #token(): Promise<string | null> {
    if (this.config.token) return this.config.token;
    if (!this.config.tokenFile) return null;
    const token = (await readIfPresent(this.config.tokenFile))?.trim();
    return token === undefined || token === '' ? null : token;
  }

  /**
   * Returns who this agent is, and enrols first if there is a new token. Null means that there is
   * nothing to work with yet. Throws if the manager could not be reached.
   */
  async identify(): Promise<Identity | null> {
    const saved = (await this.#file.read()) ?? { identity: null, pending: null };
    const token = await this.#token();
    if (!token) return saved.identity;
    const tokenHash = hashToken(token);
    if (saved.identity?.tokenHash === tokenHash || this.#refused.has(tokenHash)) {
      return saved.identity;
    }

    const key: AgentKey =
      saved.pending?.tokenHash === tokenHash ? saved.pending.key : generateAgentKey();
    await this.#file.write({ ...saved, pending: { tokenHash, key } });
    try {
      const answer = enrolResponseSchema.parse(
        await post(this.config, '/agent/v1/enrol', {
          token,
          publicKey: key.publicKey,
          agentVersion: VERSION,
        }),
      );
      const identity = { ...answer, key, tokenHash };
      await this.#file.write({ identity, pending: null });
      this.logger.info(
        { host: answer.hostName, fingerprint: keyFingerprint(key.publicKey) },
        'Enrolled with the manager',
      );
      return identity;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.#refused.add(tokenHash);
      this.logger.error(`The manager refused the enrolment token: ${error.message}`);
      return saved.identity;
    }
  }
}
