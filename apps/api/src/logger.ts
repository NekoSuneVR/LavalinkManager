import type { Redactor } from '@lavalink-manager/crypto';
import { type DestinationStream, type Logger, pino } from 'pino';

/** Every object and message is redacted before it is written. */
export function createLogger(
  level: string,
  redactor: Redactor,
  destination?: DestinationStream,
): Logger {
  return pino(
    {
      level,
      base: null,
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label) => ({ level: label }),
        log: (object) => redactor.value(object) as Record<string, unknown>,
      },
      hooks: {
        logMethod(args, method) {
          const cleaned = args.map((arg: unknown) =>
            typeof arg === 'string' ? redactor.text(arg) : arg,
          );
          method.apply(this, cleaned as Parameters<typeof method>);
        },
      },
    },
    destination ?? pino.destination(1),
  );
}
