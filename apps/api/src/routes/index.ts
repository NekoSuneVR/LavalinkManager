import type { App } from '../app.js';
import type { Context } from '../context.js';
import { accountRoutes } from './account.js';
import { apiKeyRoutes } from './api-keys.js';
import { auditRoutes } from './audit.js';
import { authRoutes } from './auth.js';
import { jobRoutes } from './jobs.js';
import { providerRoutes } from './providers.js';
import { realtimeRoutes } from './realtime.js';
import { roleRoutes } from './roles.js';
import { secretRoutes } from './secrets.js';
import { setupRoutes } from './setup.js';
import { systemRoutes } from './system.js';
import { userRoutes } from './users.js';

export function registerRoutes(app: App, context: Context, signInLimit: number): void {
  setupRoutes(app, context, signInLimit);
  authRoutes(app, context, signInLimit);
  providerRoutes(app, context, signInLimit);
  accountRoutes(app, context, signInLimit);
  userRoutes(app, context);
  roleRoutes(app, context);
  apiKeyRoutes(app, context);
  secretRoutes(app, context);
  auditRoutes(app, context);
  jobRoutes(app, context);
  systemRoutes(app, context);
  realtimeRoutes(app, context);
}
