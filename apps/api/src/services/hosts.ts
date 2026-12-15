import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  hashToken,
  keyFingerprint,
  parseAgentPublicKey,
  randomToken,
  verifyProof,
} from '@lavalink-manager/crypto';
import { type Db, flag, newId } from '@lavalink-manager/db';
import {
  agentCloseCodes,
  agentProof,
  type Enrolment,
  type enrolRequestSchema,
  type enrolResponseSchema,
  type Host,
  type HostReport,
  hostReportSchema,
  type hostStates,
} from '@lavalink-manager/shared';
import type { Logger } from 'pino';
import { z } from 'zod';

import type { Config } from '../config.js';
import { ApiError, badRequest, conflict, isUniqueViolation, notFound } from '../errors.js';
import type { Events } from '../events.js';
import type { Agents } from './agents.js';
import { type Audit, systemActor } from './audit.js';
import { serialise, type Settings } from './settings.js';

const TOKEN_MS = 15 * 60_000;
const LOCAL_CHECK_MS = 60_000;
const LOCAL_HOST_NAME = 'This server';

/** Written by this version. A report of an older one may miss fields, and is then left out. */
function readReport(json: string | null): HostReport | null {
  if (json === null) return null;
  const parsed = hostReportSchema.safeParse(JSON.parse(json));
  return parsed.success ? parsed.data : null;
}

export class Hosts {
  #managerId = '';

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly agents: Agents,
    private readonly audit: Audit,
    private readonly settings: Settings,
    private readonly events: Events,
    private readonly logger: Logger,
  ) {}

  /** Call once before anything else. Each manager marks its containers with its own ID. */
  async prepare(): Promise<void> {
    await this.db
      .insertInto('settings')
      .values({ key: 'manager.id', value: JSON.stringify(newId()), updated_at: Date.now() })
      .onConflict((c) => c.column('key').doNothing())
      .execute();
    this.#managerId = await this.settings.get('manager.id', z.string(), '');
  }

  // Reading --------------------------------------------------------------------------------------

  async list(db: Db = this.db, id?: string): Promise<Host[]> {
    let hosts = db.selectFrom('hosts').selectAll();
    let agents = db.selectFrom('agents').selectAll();
    if (id !== undefined) {
      hosts = hosts.where('id', '=', id);
      agents = agents.where('host_id', '=', id);
    }
    const agentRows = await agents.orderBy('enrolled_at', 'desc').execute();
    const rows = await hosts.orderBy('local', 'desc').orderBy('name').execute();
    return rows.map((host) => {
      const own = agentRows.filter((agent) => agent.host_id === host.id);
      const agent = own.find((item) => item.revoked_at === null) ?? own[0];
      let state: (typeof hostStates)[number] = 'waiting';
      if (agent?.revoked_at) state = 'revoked';
      else if (agent) state = this.agents.isOnline(host.id) ? 'online' : 'offline';
      return {
        id: host.id,
        name: host.name,
        local: host.local === 1,
        state,
        createdAt: host.created_at,
        agent: agent
          ? {
              id: agent.id,
              version: agent.version,
              fingerprint: keyFingerprint(agent.public_key),
              enrolledAt: agent.enrolled_at,
              lastSeenAt: agent.last_seen_at,
              remoteAddress: agent.remote_address,
              revokedAt: agent.revoked_at,
            }
          : null,
        report: readReport(host.report),
        reportedAt: host.reported_at,
      };
    });
  }

  async get(id: string, db: Db = this.db): Promise<Host> {
    const [host] = await this.list(db, id);
    if (!host) throw notFound('Host');
    return host;
  }

  /** Tells open dashboards that something about a host changed. */
  async announce(id: string): Promise<void> {
    const [host] = await this.list(this.db, id);
    this.events.emit('host', { id, state: host?.state ?? null });
  }

  // Changing -------------------------------------------------------------------------------------

  async create(trx: Db, name: string, local = false): Promise<string> {
    const id = newId();
    try {
      await trx
        .insertInto('hosts')
        .values({
          id,
          name,
          local: flag(local),
          report: null,
          reported_at: null,
          created_at: Date.now(),
        })
        .execute();
    } catch (error) {
      throw nameTaken(error);
    }
    return id;
  }

  async rename(trx: Db, id: string, name: string): Promise<void> {
    try {
      await trx.updateTable('hosts').set({ name }).where('id', '=', id).execute();
    } catch (error) {
      throw nameTaken(error);
    }
  }

  async remove(trx: Db, id: string): Promise<void> {
    const instance = await trx
      .selectFrom('instances')
      .select('name')
      .where('host_id', '=', id)
      .executeTakeFirst();
    if (instance) {
      throw conflict('in_use', `The instance ${instance.name} is on this host. Remove it first.`);
    }
    await trx
      .deleteFrom('role_assignments')
      .where('scope', '=', 'host')
      .where('scope_id', '=', id)
      .execute();
    await trx.deleteFrom('hosts').where('id', '=', id).execute();
  }

  async revoke(trx: Db, id: string): Promise<void> {
    await trx
      .updateTable('agents')
      .set({ revoked_at: Date.now() })
      .where('host_id', '=', id)
      .where('revoked_at', 'is', null)
      .execute();
    // Otherwise someone with an unused token could come straight back.
    await this.#dropUnusedTokens(trx, id);
  }

  /** Call after the transaction that revoked or deleted it. */
  shutOut(id: string): void {
    this.agents.disconnect(id, agentCloseCodes.revoked, 'The agent was shut out');
  }

  // Enrolment ------------------------------------------------------------------------------------

  async #dropUnusedTokens(trx: Db, hostId: string): Promise<void> {
    await trx
      .deleteFrom('enrolment_tokens')
      .where('host_id', '=', hostId)
      .where('agent_id', 'is', null)
      .execute();
  }

  /** Each host has one usable token at a time. */
  async createToken(trx: Db, hostId: string): Promise<Enrolment> {
    await this.#dropUnusedTokens(trx, hostId);
    const token = `lme_${randomToken()}`;
    const now = Date.now();
    const expiresAt = now + TOKEN_MS;
    await trx
      .insertInto('enrolment_tokens')
      .values({
        id: newId(),
        host_id: hostId,
        token_hash: hashToken(token),
        created_at: now,
        expires_at: expiresAt,
        agent_id: null,
      })
      .execute();
    return {
      token,
      expiresAt,
      managerUrl: this.config.publicUrl,
      image: this.config.agentImage,
    };
  }

  /** Exchanges a token for an agent. Asking again with the same key gives the same answer. */
  async enrol(
    request: z.output<typeof enrolRequestSchema>,
    ip: string,
  ): Promise<z.output<typeof enrolResponseSchema>> {
    const publicKey = parseAgentPublicKey(request.publicKey);
    if (!publicKey) throw badRequest('invalid_key', 'The public key is not valid');
    const refused = new ApiError(
      401,
      'invalid_token',
      'The token is wrong, already used or expired. Make a new one in the dashboard.',
    );

    const enrolled = await this.db.transaction().execute(async (trx) => {
      await serialise(trx, 'enrolment');
      const token = await trx
        .selectFrom('enrolment_tokens')
        .innerJoin('hosts', 'hosts.id', 'enrolment_tokens.host_id')
        .select(['enrolment_tokens.id', 'host_id', 'agent_id', 'expires_at', 'hosts.name'])
        .where('token_hash', '=', hashToken(request.token))
        .executeTakeFirst();
      if (!token || token.expires_at <= Date.now()) throw refused;
      const answerFor = (agentId: string, isNew: boolean) => ({
        agentId,
        isNew,
        hostId: token.host_id,
        hostName: token.name,
      });

      const known = await trx
        .selectFrom('agents')
        .select(['id', 'revoked_at'])
        .where('public_key', '=', publicKey)
        .executeTakeFirst();
      if (token.agent_id !== null) {
        if (known?.id !== token.agent_id || known.revoked_at !== null) throw refused;
        return answerFor(known.id, false);
      }
      if (known) throw conflict('key_in_use', 'This key already belongs to an agent');

      await trx
        .updateTable('agents')
        .set({ revoked_at: Date.now() })
        .where('host_id', '=', token.host_id)
        .where('revoked_at', 'is', null)
        .execute();
      const agentId = newId();
      await trx
        .insertInto('agents')
        .values({
          id: agentId,
          host_id: token.host_id,
          public_key: publicKey,
          version: request.agentVersion,
          remote_address: ip,
          enrolled_at: Date.now(),
          last_seen_at: null,
          revoked_at: null,
        })
        .execute();
      await trx
        .updateTable('enrolment_tokens')
        .set({ agent_id: agentId })
        .where('id', '=', token.id)
        .execute();
      await this.audit.record(trx, {
        actor: { ...systemActor, ip },
        action: 'host.agent-enrolled',
        target: { type: 'host', id: token.host_id, name: token.name },
        details: { agentId, fingerprint: keyFingerprint(publicKey) },
      });
      return answerFor(agentId, true);
    });
    const { agentId, hostId, hostName, isNew } = enrolled;
    if (isNew) {
      this.agents.disconnect(hostId, agentCloseCodes.revoked, 'Another agent took its place');
      await this.announce(hostId);
    }
    return { agentId, hostName, managerId: this.#managerId };
  }

  // Connections ----------------------------------------------------------------------------------

  /** Returns the close code to use if the agent may not connect. */
  async authenticate(
    proof: { agentId: string; managerUrl: string; signature: string },
    nonce: string,
  ): Promise<{ hostId: string; hostName: string } | { refused: number }> {
    const agent = await this.db
      .selectFrom('agents')
      .innerJoin('hosts', 'hosts.id', 'agents.host_id')
      .select(['host_id', 'public_key', 'revoked_at', 'hosts.name'])
      .where('agents.id', '=', proof.agentId)
      .executeTakeFirst();
    const text = agentProof(proof.managerUrl, proof.agentId, nonce);
    if (
      !agent ||
      !this.config.agentUrls.includes(proof.managerUrl) ||
      !verifyProof(agent.public_key, text, proof.signature)
    ) {
      return { refused: agentCloseCodes.unauthorised };
    }
    if (agent.revoked_at !== null) return { refused: agentCloseCodes.revoked };
    return { hostId: agent.host_id, hostName: agent.name };
  }

  /** Returns false if the agent was revoked or deleted in the meantime. */
  async markSeen(agentId: string, details: { version?: string; ip?: string } = {}) {
    const result = await this.db
      .updateTable('agents')
      .set({
        last_seen_at: Date.now(),
        ...(details.version === undefined ? {} : { version: details.version }),
        ...(details.ip === undefined ? {} : { remote_address: details.ip }),
      })
      .where('id', '=', agentId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows === 1n;
  }

  async saveReport(hostId: string, agentId: string, report: HostReport): Promise<void> {
    if (!(await this.markSeen(agentId))) return;
    await this.db
      .updateTable('hosts')
      .set({ report: JSON.stringify(report), reported_at: Date.now() })
      .where('id', '=', hostId)
      .execute();
    this.events.emit('host', { id: hostId, state: 'online' });
  }

  // The server that runs the manager itself ------------------------------------------------------

  /**
   * Registers this server and leaves a token in a file for the agent next to the manager. It is
   * renewed until the agent used it. Returns a function that stops this.
   */
  async offerLocalToken(file: string): Promise<() => void> {
    let expiresAt = 0;
    const check = async () => {
      const host = await this.db.transaction().execute(async (trx) => {
        await serialise(trx, 'local-host');
        const existing = await trx
          .selectFrom('hosts')
          .select('id')
          .where('local', '=', 1)
          .executeTakeFirst();
        if (existing) return existing;
        // An administrator who deleted it does not want it back after a restart.
        const before = await trx
          .selectFrom('settings')
          .select('key')
          .where('key', '=', 'local-host.created')
          .executeTakeFirst();
        if (before) return null;
        const id = await this.create(trx, LOCAL_HOST_NAME, true);
        await this.settings.set(trx, 'local-host.created', true);
        await this.audit.record(trx, {
          actor: systemActor,
          action: 'host.created',
          target: { type: 'host', id, name: LOCAL_HOST_NAME },
        });
        return { id };
      });
      const enrolled =
        host &&
        (await this.db
          .selectFrom('agents')
          .select('id')
          .where('host_id', '=', host.id)
          .executeTakeFirst());
      if (!host || enrolled) {
        clearInterval(timer);
        await rm(file, { force: true });
        return;
      }
      if (expiresAt - Date.now() > TOKEN_MS / 3) return;
      const created = await this.db.transaction().execute((trx) => this.createToken(trx, host.id));
      await mkdir(dirname(file), { recursive: true });
      // The agent can run as another user, so the folder has to keep others out.
      await writeFile(`${file}.new`, created.token, { mode: 0o644 });
      await chmod(`${file}.new`, 0o644);
      await rename(`${file}.new`, file);
      ({ expiresAt } = created);
    };
    const timer = setInterval(() => {
      check().catch((error: unknown) => {
        this.logger.error({ err: error }, 'Could not renew the token of the local agent');
      });
    }, LOCAL_CHECK_MS);
    timer.unref();
    await check();
    return () => {
      clearInterval(timer);
    };
  }
}

const nameTaken = (error: unknown): unknown =>
  isUniqueViolation(error)
    ? conflict('name_taken', 'There is already a host with this name')
    : error;
