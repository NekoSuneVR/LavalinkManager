import type { Permission } from '@lavalink-manager/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';

import type { Context } from '../context.js';
import { ApiError, forbidden, unauthenticated } from '../errors.js';
import { can, type Principal } from '../services/access.js';
import type { Actor } from '../services/audit.js';
import { FRESH_MS } from '../services/sessions.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Defaults to `any`, so a route that forgets this is closed instead of open. */
    auth?: 'none' | 'any' | 'session';
    permission?: Permission;
    /** Requires a password or provider check within the last few minutes. */
    fresh?: boolean;
  }
  interface FastifyRequest {
    principal: Principal | null;
  }
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface CookieJar {
  readonly session: string;
  readonly flow: string;
  readonly secure: boolean;
}

/** The `__Host-` prefix makes browsers refuse the cookie from other subdomains. */
export const cookiesFor = (publicUrl: string): CookieJar => {
  const secure = publicUrl.startsWith('https:');
  const prefix = secure ? '__Host-' : '';
  return { session: `${prefix}lm_session`, flow: `${prefix}lm_flow`, secure };
};

export function setCookie(
  reply: FastifyReply,
  jar: CookieJar,
  name: 'session' | 'flow',
  value: string,
  maxAgeSeconds: number,
): void {
  reply.setCookie(jar[name], value, {
    path: '/',
    httpOnly: true,
    secure: jar.secure,
    // Lax, because returning from a sign-in provider is a navigation from another site.
    sameSite: 'lax',
    maxAge: maxAgeSeconds,
  });
}

export function clearCookie(reply: FastifyReply, jar: CookieJar, name: 'session' | 'flow'): void {
  reply.clearCookie(jar[name], { path: '/', httpOnly: true, secure: jar.secure, sameSite: 'lax' });
}

export function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw unauthenticated();
  return request.principal;
}

export function actorOf(request: FastifyRequest): Actor {
  const { principal, ip } = request;
  if (!principal) return { type: 'anonymous', id: null, name: 'Not signed in', ip };
  return principal.type === 'user'
    ? { type: 'user', id: principal.userId, name: principal.name, ip }
    : { type: 'api-key', id: principal.credentialId, name: principal.name, ip };
}

function assertSession(principal: Principal): void {
  if (principal.type !== 'user') {
    throw new ApiError(403, 'session_required', 'An API key cannot do this');
  }
}

export function assertFresh(principal: Principal): void {
  assertSession(principal);
  if (Date.now() - principal.authenticatedAt > FRESH_MS) {
    throw new ApiError(403, 'reauthentication_required', 'Confirm your password to continue');
  }
}

export const authPlugin = fp<{ context: Context }>(
  (app, { context }) => {
    const jar = cookiesFor(context.config.publicUrl);
    app.decorateRequest('principal', null);

    app.addHook('onRequest', async (request) => {
      const { auth = 'any', permission, fresh } = request.routeOptions.config;
      const authorization = request.headers.authorization;

      if (authorization !== undefined) {
        const token = /^Bearer (\S+)$/i.exec(authorization)?.[1];
        request.principal = token ? await context.sessions.fromApiKey(token) : null;
        if (!request.principal) throw unauthenticated();
      } else {
        // Browsers send cookies by themselves, so prove that our own page made the request.
        const changesState = !SAFE_METHODS.has(request.method) || request.ws;
        if (changesState && request.headers.origin !== context.config.publicUrl) {
          throw new ApiError(
            403,
            'invalid_origin',
            `Requests must come from ${context.config.publicUrl}`,
          );
        }
        const token = request.cookies[jar.session];
        if (token) request.principal = await context.sessions.fromSession(token);
      }

      if (auth === 'none') return;
      const principal = principalOf(request);
      if (auth === 'session') assertSession(principal);
      if (permission && !can(principal, permission)) throw forbidden();
      if (fresh) assertFresh(principal);
    });
  },
  { name: 'auth', dependencies: ['@fastify/cookie'] },
);
