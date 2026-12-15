import { EventEmitter } from 'node:events';

import type { Job } from '@lavalink-manager/shared';

interface EventMap {
  job: [job: Job];
  /** Sessions, roles or API keys of a user changed. Open connections must check again. */
  accessChanged: [];
}

export class Events extends EventEmitter<EventMap> {
  constructor() {
    super();
    this.setMaxListeners(0);
  }
}
