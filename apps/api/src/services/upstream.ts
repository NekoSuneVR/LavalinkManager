import {
  fetchOutbound,
  type OutboundOptions,
  type OutboundResponse,
} from '../security/outbound.js';

/** Lets tests use their own servers instead of the internet. */
export interface UpstreamOptions {
  readonly githubApi?: string;
  /** Address to use for a registry, by its name. */
  readonly registries?: Readonly<Record<string, string>>;
  readonly allowedPrivateHosts?: readonly string[];
}

/** The other side refuses more requests for now. Not a failure: try again later. */
export class LimitedError extends Error {
  constructor(
    readonly host: string,
    readonly retryAt: number,
  ) {
    super(`${host} accepts no more requests for now`);
  }
}

const DEFAULT_WAIT_MS = 15 * 60_000;
const MAX_WAIT_MS = 24 * 3_600_000;

const single = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;
export const header = (response: OutboundResponse, name: string): string | undefined =>
  single(response.headers[name]);

/** When to try again, or `null` if the answer has nothing to do with a limit. */
export function retryTime(response: OutboundResponse, now = Date.now()): number | null {
  if (response.status !== 429 && response.status !== 403) return null;
  const after = header(response, 'retry-after');
  const reset = header(response, 'x-ratelimit-reset');
  const exhausted = header(response, 'x-ratelimit-remaining') === '0';
  let at: number;
  if (after !== undefined && /^\d+$/.test(after)) at = now + Number(after) * 1000;
  else if (exhausted && reset !== undefined && /^\d+$/.test(reset)) at = Number(reset) * 1000;
  else if (response.status === 429 || exhausted) at = now + DEFAULT_WAIT_MS;
  else return null;
  // Never trust the other side, or a wrong clock, with a wait of weeks.
  return Math.min(Math.max(at, now + 1000), now + MAX_WAIT_MS);
}

/** Like `fetchOutbound`, with errors that a person can understand. */
export async function request(
  address: string | URL,
  options: OutboundOptions,
): Promise<OutboundResponse> {
  try {
    return await fetchOutbound(address, options);
  } catch (error) {
    const { host } = new URL(address);
    throw new Error(`Could not reach ${host}: ${error instanceof Error ? error.message : ''}`, {
      cause: error,
    });
  }
}
