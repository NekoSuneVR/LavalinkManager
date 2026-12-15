import { setTimeout as delay } from 'node:timers/promises';

import type { Logger } from 'pino';

import type { Config } from './config.js';
import { connect } from './connection.js';
import { Docker } from './docker.js';
import { Enrolment, type Identity } from './identity.js';
import { downloadFromManager } from './network.js';
import { readReport } from './report.js';
import { Runner } from './runner.js';

export interface Timings {
  readonly retryMs: number;
  readonly maxRetryMs: number;
  /** How long to wait after the manager refused this agent. */
  readonly refusedMs: number;
  /** How often to look for an enrolment token. */
  readonly tokenMs: number;
}
const defaultTimings: Timings = {
  retryMs: 1000,
  maxRetryMs: 60_000,
  refusedMs: 60_000,
  tokenMs: 5000,
};

/** Enrols, connects, and connects again after every interruption, until the signal says stop. */
export async function runAgent(
  config: Config,
  logger: Logger,
  signal: AbortSignal,
  timings: Timings = defaultTimings,
): Promise<void> {
  const docker = new Docker(config.dockerSocket);
  const enrolment = new Enrolment(config, logger);
  /** One for each manager, kept between connections because commands go on without one. */
  const runners = new Map<string, Runner>();
  let failures = 0;
  let waiting = false;

  const pause = (ms: number) => delay(ms, undefined, { signal }).catch(() => undefined);
  const backOff = () => {
    const longest = Math.min(timings.maxRetryMs, timings.retryMs * 2 ** failures);
    failures = Math.min(failures + 1, 20);
    // Spread out, so that not all agents return at once after the manager restarts.
    return pause(longest * (0.5 + Math.random() / 2));
  };

  while (!signal.aborted) {
    let identity: Identity | null;
    try {
      identity = await enrolment.identify();
    } catch (error) {
      logger.warn(`Could not enrol: ${error instanceof Error ? error.message : 'unknown problem'}`);
      await backOff();
      continue;
    }
    if (!identity) {
      if (!waiting) logger.warn('Waiting for an enrolment token');
      waiting = true;
      await pause(timings.tokenMs);
      continue;
    }
    waiting = false;

    const { managerId } = identity;
    const runner =
      runners.get(managerId) ??
      new Runner(docker, managerId, config.dataFolder, logger, (ticket, stop) =>
        downloadFromManager(config, ticket, stop),
      );
    runners.set(managerId, runner);
    const ending = await connect({
      config,
      identity,
      runner,
      logger,
      signal,
      readReport: () => readReport(docker, config.dataFolder, managerId),
      onWelcome: () => {
        failures = 0;
      },
    });
    await (ending === 'refused' ? pause(timings.refusedMs) : backOff());
  }
}
