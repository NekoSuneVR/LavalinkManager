import { signProof } from '@lavalink-manager/crypto';
import {
  agentCloseCodes,
  agentProof,
  decodeMessage,
  encodeMessage,
  type HostReport,
  MAX_AGENT_MESSAGE_BYTES,
  REPORT_MS,
  SILENCE_MS,
  SUPPORTED_PROTOCOLS,
  toAgentSchema,
} from '@lavalink-manager/shared';
import type { Logger } from 'pino';
import { WebSocket } from 'ws';

import type { Config } from './config.js';
import type { Identity } from './identity.js';
import { managerConnection } from './network.js';
import type { Runner } from './runner.js';
import { VERSION } from './version.js';

/** `refused`: trying again soon is pointless. `lost`: an ordinary interruption. */
export type Ending = 'refused' | 'lost';

interface Options {
  readonly config: Config;
  readonly identity: Identity;
  readonly runner: Runner;
  readonly readReport: () => Promise<HostReport>;
  readonly logger: Logger;
  readonly signal: AbortSignal;
  readonly onWelcome: () => void;
}

const refusals: Record<number, string> = {
  [agentCloseCodes.unauthorised]:
    'The manager does not accept this agent. Either it does not know it, or LM_MANAGER_URL is not an address that the manager uses.',
  [agentCloseCodes.revoked]: 'An administrator shut out this agent. Enrol it with a new token.',
  [agentCloseCodes.replaced]:
    'Another agent connected with the same identity. Was the data folder copied to another host?',
  [agentCloseCodes.unsupported]: 'The manager and this agent are too far apart. Update the agent.',
};

/** Holds one connection until it ends. */
export function connect(options: Options): Promise<Ending> {
  const { config, identity, runner, readReport, logger, signal, onWelcome } = options;
  const address = new URL('/agent/v1/connect', config.managerUrl);
  address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(address, {
    handshakeTimeout: 15_000,
    maxPayload: MAX_AGENT_MESSAGE_BYTES,
    perMessageDeflate: false,
    followRedirects: false,
    ...managerConnection(config.managerUrl, config.privateOnly),
  });
  const send = (message: Parameters<typeof encodeMessage>[0]) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(encodeMessage(message));
  };

  let heardAt = Date.now();
  const heard = () => {
    heardAt = Date.now();
  };
  const watchdog = setInterval(() => {
    if (Date.now() - heardAt < SILENCE_MS) return;
    logger.warn('The manager is silent. Connecting again.');
    socket.terminate();
  }, 5000);

  let reports: ReturnType<typeof setInterval> | undefined;
  const sendReport = async () => {
    send({ type: 'report', payload: await readReport() });
  };
  const reportInBackground = () => {
    sendReport().catch((error: unknown) => {
      logger.error({ err: error }, 'Could not read the state of this host');
    });
  };

  const onMessage = (text: string) => {
    const message = decodeMessage(toAgentSchema, text);
    switch (message?.type) {
      case undefined:
        logger.warn('Ignored a message that this version does not understand');
        break;
      case 'challenge':
        send({
          type: 'authenticate',
          payload: {
            agentId: identity.agentId,
            managerUrl: config.managerUrl,
            signature: signProof(
              identity.key.privateKey,
              agentProof(config.managerUrl, identity.agentId, message.payload.nonce),
            ),
            protocols: [...SUPPORTED_PROTOCOLS],
            agentVersion: VERSION,
          },
        });
        break;
      case 'welcome':
        logger.info({ host: message.payload.hostName }, 'Connected to the manager');
        onWelcome();
        runner.link = {
          result: (operationId, result) => {
            send({ type: 'result', payload: { operationId, result } });
          },
          progress: (operationId, percent, text) => {
            send({ type: 'progress', payload: { operationId, percent, message: text } });
          },
          sendReport,
        };
        reportInBackground();
        reports = setInterval(reportInBackground, REPORT_MS);
        break;
      case 'command':
        runner.handle(message.payload).catch((error: unknown) => {
          logger.error({ err: error }, 'Could not handle a command');
        });
        break;
      case 'cancel':
        runner.cancel(message.payload.operationId);
        break;
    }
  };

  const stop = () => {
    socket.close(1001);
    // A broken connection would take long to close.
    setTimeout(() => {
      socket.terminate();
    }, 2000).unref();
  };
  signal.addEventListener('abort', stop);

  return new Promise((resolve) => {
    socket.on('message', (data: Buffer) => {
      heard();
      onMessage(data.toString());
    });
    socket.on('ping', heard);
    socket.on('error', (error: Error) => {
      if (!signal.aborted) logger.warn(`Connection problem: ${error.message}`);
    });
    socket.on('close', (code) => {
      clearInterval(watchdog);
      clearInterval(reports);
      signal.removeEventListener('abort', stop);
      runner.link = null;
      const refusal = refusals[code];
      if (refusal) logger.error(refusal);
      else if (!signal.aborted) logger.info({ code }, 'The connection to the manager ended');
      resolve(refusal ? 'refused' : 'lost');
    });
  });
}
