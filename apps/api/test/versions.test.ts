import { existsSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';

import { newId } from '@lavalink-manager/db';
import {
  createInstanceSchema,
  type Distribution,
  type Job,
  type Release,
  type ResolvedSoftware,
} from '@lavalink-manager/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { parseImageName, Registry } from '../src/services/registry.js';
import { retryTime } from '../src/services/upstream.js';
import { FakeUpstream, makeJar, makeServerJar } from './fake-upstream.js';
import {
  type Client,
  createTestApp,
  createUser,
  databaseKinds,
  ORIGIN,
  type TestApp,
  waitFor,
} from './helpers.js';

const LAVALINK = 'lavalink-devs/Lavalink';
const IMAGE = 'lavalink-devs/lavalink';
const COMMIT = 'eec6abe5000000000000000000000000000000aa';

describe.each(databaseKinds)('Versions on %s', (kind) => {
  let test: TestApp;
  let owner: Client;
  let upstream: FakeUpstream;

  beforeAll(async () => {
    upstream = await new FakeUpstream().start();
    for (const tag of ['3.4', '3.7.13', '4.1.2', '4.0.0-beta.5', '4.2.2', '4.3.0']) {
      upstream.release(LAVALINK, tag);
    }
    for (const suffix of ['', '-alpine', '-distroless']) {
      upstream.image(IMAGE, `4.3.0${suffix}`, {
        architectures: suffix === '' ? ['amd64', 'arm/v7', 'arm64/v8'] : ['amd64', 'arm64'],
        env: suffix === '-alpine' ? ['JAVA_HOME=/usr/lib/jvm/zulu25'] : ['JAVA_VERSION=17.0.1'],
      });
      upstream.image(IMAGE, `dev${suffix}`, { revision: COMMIT });
    }
    upstream.image(IMAGE, '3.7.13', { single: true, architectures: ['amd64'] });
    test = await createTestApp(kind, { upstream: upstream.options });
    owner = await test.signedIn('ada');
    test.context.jobs.start();
  });
  afterEach(() => {
    upstream.override = null;
  });
  afterAll(async () => {
    await test.app.close();
    await upstream.stop();
    await rm(test.context.config.artifactFolder, { recursive: true, force: true });
  });

  /** Runs a check through the job, as the dashboard does. */
  const refresh = async () => {
    // Otherwise a second check within a minute does nothing.
    await test.context.db.updateTable('distribution_checks').set({ checked_at: 0 }).execute();
    const job = await owner.post('/jobs', { type: 'versions.refresh' });
    expect(job.status).toBe(202);
    const id = job.body.id as string;
    const finished = async () => (await owner.get(`/jobs/${id}`)).body as Job;
    await waitFor(async () => ['succeeded', 'failed'].includes((await finished()).state));
    return finished();
  };
  const list = async (query = '') => (await owner.get(`/versions${query}`)).body as Release[];
  const find = async (version: string, query = '?distribution=official') => {
    const found = (await list(query)).find((item) => item.version === version);
    if (!found) throw new Error(`${version} is missing`);
    return found;
  };
  const build = async (id: string) => {
    const all = (await owner.get('/distributions')).body as Distribution[];
    const found = all.find((item) => item.id === id);
    if (!found) throw new Error(`${id} is missing`);
    return found;
  };
  const resolve = async (software: object) => {
    const answer = await owner.post('/versions/resolve', software);
    expect(answer.status).toBe(200);
    return answer.body as ResolvedSoftware;
  };
  const addBuild = async (input: object) => {
    const created = await owner.post('/distributions', { trusted: true, ...input });
    expect(created.status, created.text).toBe(201);
    return created.body.id as string;
  };

  it('knows official Lavalink and Discord before anything was checked', async () => {
    expect(await list()).toEqual([]);
    expect(await build('official')).toMatchObject({
      name: 'Lavalink',
      builtIn: true,
      check: { state: 'never', succeededAt: null },
    });
    expect((await owner.get('/platforms')).body).toMatchObject([{ id: 'discord', builtIn: true }]);
    const nothing = await resolve({});
    expect(nothing.release).toBeNull();
    expect(nothing.problems).toHaveLength(1);
  });

  it('finds releases with their images, Java and architectures', async () => {
    const job = await refresh();
    expect(job).toMatchObject({ state: 'succeeded', message: 'Found 7 new versions' });
    expect((await list()).map((item) => item.version)).toEqual([
      '4.3.0',
      '4.2.2',
      '4.1.2',
      '4.0.0-beta.5',
      '3.7.13',
      '3.4',
      'eec6abe',
    ]);

    const latest = await find('4.3.0');
    expect(latest).toMatchObject({
      channel: 'stable',
      age: 'current',
      server: 'v4',
      minimumJava: 17,
      withdrawn: false,
      files: [{ name: 'Lavalink.jar', source: 'upstream' }],
    });
    expect(latest.images.map(({ variant, java }) => [variant, java])).toEqual([
      ['ubuntu', 17],
      ['alpine', 25],
      ['distroless', 17],
    ]);
    expect(latest.images[0]?.architectures).toEqual(['amd64', 'arm/v7', 'arm64']);
    expect(latest.images[1]?.reference).toMatch(
      /^ghcr\.io\/lavalink-devs\/lavalink:4\.3\.0-alpine@sha256:[a-f0-9]{64}$/,
    );
    // An old image with one manifest instead of a list.
    expect((await find('3.7.13')).images).toMatchObject([{ architectures: ['amd64'], java: 17 }]);
    expect((await owner.get(`/versions/${latest.id}`)).body.notes).toBe('Notes of 4.3.0');
    expect((await build('official')).check?.state).toBe('ok');
  });

  it('marks old versions, and those that Discord no longer accepts', async () => {
    const age = async (version: string) => {
      const { age, compatibility } = await find(version);
      return [age, compatibility[0]?.platformId, compatibility[0]?.status];
    };
    expect(await age('4.3.0')).toEqual(['current', 'discord', 'compatible']);
    expect(await age('4.2.2')).toEqual(['outdated', 'discord', 'compatible']);
    expect(await age('4.1.2')).toEqual(['outdated', 'discord', 'unsupported']);
    expect(await age('3.7.13')).toEqual(['legacy', 'discord', 'unsupported']);
    expect(await age('3.4')).toEqual(['legacy', 'discord', 'unsupported']);
    // Nobody knows which version a nightly build corresponds to.
    expect(await age('eec6abe')).toEqual(['current', 'discord', 'unverified']);
  });

  it('asks again without repeating what did not change', async () => {
    const requests = await upstream.during(refresh);
    expect(requests.filter((line) => line.includes('/github/'))).toHaveLength(1);
    // Only the headers of the nightly tags, because the other images were checked today.
    expect(requests.filter((line) => line.startsWith('HEAD'))).toHaveLength(3);
    expect(
      requests.filter((line) => /manifests|blobs/.test(line) && line.startsWith('GET')),
    ).toEqual([]);
  });

  it('notices new, changed and withdrawn releases', async () => {
    upstream.release(LAVALINK, '4.4.0-rc.1', { prerelease: true });
    const all = upstream.releases.get(LAVALINK) ?? [];
    const removed = all.findIndex((item) => item.tag_name === '4.2.2');
    all.splice(removed, 1);
    expect((await refresh()).message).toBe('Found 1 new version');
    expect(await find('4.4.0-rc.1')).toMatchObject({ channel: 'prerelease', age: 'current' });
    expect((await find('4.2.2')).withdrawn).toBe(true);
    expect((await list('?channel=prerelease')).map((item) => item.version)).toEqual(['4.4.0-rc.1']);
    expect((await resolve({ version: { mode: 'pinned', version: '4.2.2' } })).warnings).toContain(
      'The project has withdrawn Lavalink 4.2.2.',
    );
  });

  it('keeps earlier nightly builds, and waits until all variants are from the same commit', async () => {
    const next = `1111111${COMMIT.slice(7)}`;
    upstream.image(IMAGE, 'dev', { revision: next, created: '2026-02-01T00:00:00Z' });
    await refresh();
    expect(await find('1111111')).toMatchObject({
      channel: 'nightly',
      age: 'current',
      url: `https://github.com/${LAVALINK}/commit/${next}`,
      images: [{ variant: 'ubuntu' }],
    });
    expect((await find('eec6abe')).age).toBe('outdated');
    upstream.image(IMAGE, 'dev-alpine', { revision: next });
    await refresh();
    expect((await find('1111111')).images.map((item) => item.variant)).toEqual([
      'ubuntu',
      'alpine',
    ]);
  });

  it('chooses a version for a channel or a pin', async () => {
    const chosen = async (version: object) => (await resolve({ version })).release?.version ?? null;
    const standard = await resolve({});
    expect(standard).toMatchObject({
      release: { version: '4.3.0' },
      image: { variant: 'ubuntu' },
      compatibility: [{ platformId: 'discord', status: 'compatible' }],
      problems: [],
      warnings: [],
    });
    expect(await chosen({ mode: 'channel', channel: 'prerelease' })).toBe('4.4.0-rc.1');
    expect(await chosen({ mode: 'channel', channel: 'beta' })).toBe('4.4.0-rc.1');
    expect(await chosen({ mode: 'channel', channel: 'nightly' })).toBe('1111111');

    const digest = standard.image?.digest;
    const pin = { mode: 'pinned', version: '4.3.0' };
    expect((await resolve({ version: { ...pin, digest } })).problems).toEqual([]);
    const other = `sha256:${'0'.repeat(64)}`;
    expect((await resolve({ version: { ...pin, digest: other } })).problems[0]).toContain(
      'was replaced',
    );
    expect((await resolve({ version: { mode: 'pinned', version: '9.9.9' } })).problems).toEqual([
      'Lavalink 9.9.9 was not found.',
    ]);
    expect(
      (await resolve({ version: { mode: 'pinned', version: '3.7.13' } })).warnings[0],
    ).toContain('old generation');
    expect((await owner.post('/versions/resolve', { variant: 'windows' })).status).toBe(400);
    expect((await owner.post('/versions/resolve', { platformIds: [] })).status).toBe(400);
    expect((await owner.post('/versions/resolve', { platformIds: ['nope'] })).status).toBe(404);
  });

  it('waits when GitHub has had enough, and keeps what it knows', async () => {
    const reset = Math.floor(Date.now() / 1000) + 1800;
    upstream.override = (request, response) => {
      if (!request.url?.startsWith('/github')) return false;
      response
        .writeHead(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) })
        .end('{"message":"API rate limit exceeded"}');
      return true;
    };
    const job = await refresh();
    expect(job).toMatchObject({ state: 'succeeded' });
    expect(job.message).toContain('Not allowed to check yet: Lavalink');
    expect((await build('official')).check).toMatchObject({
      state: 'limited',
      retryAt: reset * 1000,
    });
    expect((await list()).length).toBeGreaterThan(5);

    // Does not even ask before the time is over, also not for another repository.
    const fork = await addBuild({ name: 'Limited', repository: 'someone/limited' });
    expect(await upstream.during(refresh)).toEqual([]);
    expect((await build(fork)).check?.state).toBe('limited');
    await owner.delete(`/distributions/${fork}`);
    await test.context.db.deleteFrom('settings').where('key', '=', 'github.retry-at').execute();
    await test.context.db.updateTable('distribution_checks').set({ retry_at: null }).execute();
    upstream.override = null;
    await refresh();
    expect((await build('official')).check).toMatchObject({ state: 'ok', error: null });
  });

  it('follows a fork, and does not claim to know it', async () => {
    const repository = 'someone/fork';
    const image = 'ghcr.io/someone/fork';
    const refused = await owner.post('/distributions', { name: 'Fork', repository });
    expect(refused.body.error.details[0].message).toBe('Confirm that you trust this code');
    const id = await addBuild({ name: 'Fork', repository, image });
    // One build with a problem does not stop the others.
    const failed = await refresh();
    expect(failed).toMatchObject({ state: 'failed', error: 'Could not check Fork' });
    expect((await build(id)).check?.error).toBe(
      `GitHub has no public repository called ${repository}`,
    );
    expect((await build('official')).check?.state).toBe('ok');

    upstream.release(repository, 'v4.3.0');
    upstream.image('someone/fork', 'v4.3.0');
    await refresh();
    const query = `?distribution=${id}`;
    expect(await find('4.3.0', query)).toMatchObject({
      server: null,
      minimumJava: null,
      images: [{ variant: 'default' }],
      compatibility: [{ status: 'unverified' }],
    });

    const saved = await owner.put(`/distributions/${id}`, {
      name: 'Fork',
      repository,
      image,
      followsLavalinkVersions: true,
      trusted: true,
    });
    expect(saved.status).toBe(200);
    expect(await find('4.3.0', query)).toMatchObject({
      server: 'v4',
      compatibility: [{ status: 'compatible' }],
    });
    // Its releases never mix with the official ones.
    expect((await resolve({ distributionId: id })).image?.reference).toContain(`${image}:v4.3.0@`);

    // Another source makes everything known about the old one worthless.
    const moved = { name: 'Fork', repository: 'other/fork', image: '', trusted: true };
    await owner.put(`/distributions/${id}`, moved);
    expect(await list(query)).toEqual([]);
    expect((await owner.delete(`/distributions/${id}`)).status).toBe(204);
  });

  it('finds the versions of an image that has no repository', async () => {
    for (const tag of ['1.0.0', '1.1.0', '1.1.0-alpine', 'latest', 'edge']) {
      upstream.image('someone/plain', tag, { created: `2025-0${tag.charAt(2)}-01T00:00:00Z` });
    }
    const id = await addBuild({
      name: 'Plain',
      image: 'ghcr.io/someone/plain',
      nightlyTag: 'edge',
    });
    await refresh();
    const found = await list(`?distribution=${id}`);
    expect(found.map((item) => [item.version, item.channel])).toEqual([
      ['1.1.0', 'stable'],
      ['1.0.0', 'stable'],
      // No commit is known, so it is named after its content.
      [expect.stringMatching(/^[a-f0-9]{12}$/), 'nightly'],
    ]);
    expect(found[0]?.publishedAt).toBe(Date.UTC(2025, 0));
    await owner.delete(`/distributions/${id}`);
  });

  it('looks up the images of one version when asked', async () => {
    const { id } = await find('4.1.2');
    await test.context.db
      .updateTable('releases')
      .set({ images_checked_at: null })
      .where('id', '=', id)
      .execute();
    upstream.image(IMAGE, '4.1.2');
    const checked = await owner.post(`/versions/${id}/check`);
    expect(checked.body.images).toMatchObject([{ variant: 'ubuntu' }]);
    expect(await upstream.during(() => owner.post(`/versions/${id}/check`))).toEqual([]);
  });

  describe('JAR files', () => {
    const send = async (path: string, file: Buffer, client = owner) => {
      const cookie = [...client.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
      const response = await test.app.inject({
        method: 'POST',
        url: `/api/v1/distributions/${path}`,
        headers: { origin: ORIGIN, cookie, 'content-type': 'application/java-archive' },
        payload: file,
      });
      return { status: response.statusCode, body: response.json() };
    };
    const stored = () => {
      const { artifactFolder } = test.context.config;
      return existsSync(artifactFolder) ? readdirSync(artifactFolder) : [];
    };

    it('stores a server file and reads what it says about itself', async () => {
      const id = await addBuild({ name: 'Own builds', followsLavalinkVersions: true });
      expect((await build(id)).check).toBeNull();
      const uploaded = await send(`${id}/files?name=..%2Fevil%2FMy<1>.jar`, makeServerJar('4.2.1'));
      expect(uploaded.status).toBe(201);
      expect(uploaded.body).toMatchObject({
        version: '4.2.1',
        server: 'v4',
        files: [{ name: 'My_1_.jar', source: 'uploaded' }],
        compatibility: [{ status: 'compatible' }],
      });
      const sha256 = uploaded.body.files[0].sha256 as string;
      expect(stored()).toEqual([`${sha256}.jar`]);
      expect((await resolve({ distributionId: id })).problems).toEqual([]);

      // The same file can be used twice, and is deleted with the last version that uses it.
      const again = await send(
        `${id}/files?name=a.jar&version=4.2.1-own&sha256=${sha256.toUpperCase()}`,
        makeServerJar('4.2.1'),
      );
      expect(again.status).toBe(201);
      expect((await owner.delete(`/versions/${again.body.id as string}`)).status).toBe(204);
      expect(stored()).toHaveLength(1);
      expect((await owner.delete(`/distributions/${id}`)).status).toBe(204);
      expect(stored()).toEqual([]);
    });

    it('refuses other files, and leaves nothing behind', async () => {
      const id = await addBuild({ name: 'Refused' });
      const code = async (query: string, file: Buffer, build = id) =>
        (await send(`${build}/files?${query}`, file)).body.error?.code as string | undefined;
      const server = makeServerJar('4.0.0');
      const plugin = makeJar({ 'META-INF/MANIFEST.MF': 'Manifest-Version: 1.0\n' });

      expect(await code('name=a.exe', server)).toBe('invalid_jar');
      expect(await code('name=a.jar', Buffer.from('#!/bin/sh\necho no jar'))).toBe('invalid_jar');
      expect(await code('name=a.jar', server.subarray(0, server.length - 30))).toBe('invalid_jar');
      expect(await code('name=a.jar', Buffer.alloc(0))).toBe('invalid_jar');
      expect(await code('name=a.jar', plugin)).toBe('not_a_server');
      expect(await code('name=a.jar', makeServerJar(null))).toBe('version_needed');
      expect(await code(`name=a.jar&sha256=${'0'.repeat(64)}`, server)).toBe('wrong_checksum');
      expect(await code('name=a.jar', server, 'official')).toBe('has_online_source');
      expect(stored()).toEqual([]);

      expect((await send(`${id}/files?name=a.jar`, server)).status).toBe(201);
      expect(await code('name=a.jar', makeServerJar('4.0.0', 'other'))).toBe('version_taken');
      expect(stored()).toHaveLength(1);
      const source = { name: 'Refused', repository: 'a/b', trusted: true };
      expect((await owner.put(`/distributions/${id}`, source)).body.error.code).toBe('has_uploads');
    });

    it('stops when a file is too large', async () => {
      const { Readable } = await import('node:stream');
      const file = Readable.from([Buffer.alloc(600), Buffer.alloc(600)]);
      await expect(test.context.artifacts.receive(file, 1000)).rejects.toThrow('larger than');
      expect(stored().filter((name) => name.endsWith('.part'))).toEqual([]);
    });
  });

  it('stores distribution and platforms for each instance', async () => {
    const { db, instances, catalogue } = test.context;
    const hostId = newId();
    await db
      .insertInto('hosts')
      .values({
        id: hostId,
        name: hostId,
        local: 0,
        report: null,
        reported_at: null,
        created_at: 1,
      })
      .execute();
    const id = await db
      .transaction()
      .execute((trx) =>
        instances.create(trx, createInstanceSchema.parse({ hostId, name: 'Music' })),
      );
    expect(await instances.software(id)).toEqual({
      distributionId: 'official',
      platformIds: ['discord'],
      variant: null,
      version: { mode: 'channel', channel: 'stable' },
    });

    const platform = await owner.post('/platforms', {
      name: 'Example',
      requiredPlugins: ['com.example:plugin'],
      extraWebSocketPaths: ['/v4/example/audio'],
    });
    expect(platform.status).toBe(201);
    const platformId = platform.body.id as string;
    const distributionId = await addBuild({ name: 'In use' });
    const software = {
      distributionId,
      platformIds: [platformId, 'discord'],
      variant: null,
      version: { mode: 'pinned' as const, version: '4.2.1', digest: null },
    };
    const { settings, bindings, revision } = await instances.get(id);
    await db.transaction().execute((trx) =>
      instances.change(trx, id, {
        software,
        settings,
        bindings,
        revision,
        confirmExposure: false,
      }),
    );
    expect(await instances.software(id)).toEqual(software);

    // Nothing that an instance needs can disappear.
    for (const path of [
      `/platforms/${platformId}`,
      `/distributions/${distributionId}`,
      `/hosts/${hostId}`,
    ]) {
      const refused = await owner.delete(path);
      expect(refused.body.error.code, path).toBe('in_use');
      expect(refused.body.error.message).toContain('Music');
    }
    expect((await catalogue.platform(platformId)).instanceCount).toBe(1);
    await db.deleteFrom('instances').where('id', '=', id).execute();
    expect((await owner.delete(`/platforms/${platformId}`)).status).toBe(204);
  });

  it('protects what belongs to the manager, and checks input', async () => {
    const code = async (answer: ReturnType<Client['post']>) =>
      (await answer).body.error.code as string;
    expect(await code(owner.delete('/distributions/official'))).toBe('built_in');
    expect(await code(owner.delete('/platforms/discord'))).toBe('built_in');
    expect(await code(owner.post('/platforms', { name: 'discord' }))).toBe('name_taken');
    const { id } = await find('4.3.0');
    expect(await code(owner.delete(`/versions/${id}`))).toBe('not_uploaded');
    for (const input of [
      { repository: '../..' },
      { repository: 'https://github.com/a/b' },
      { image: 'ghcr.io/a/b:latest' },
      { nightlyTag: 'dev' },
    ]) {
      const answer = await owner.post('/distributions', { name: 'X', trusted: true, ...input });
      expect(answer.status, JSON.stringify(input)).toBe(400);
    }
  });

  it('refuses a registry on a private address', async () => {
    const id = await addBuild({ name: 'Inside', image: '10.0.0.1:5000/thing' });
    await refresh();
    expect((await build(id)).check).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('Private addresses are not allowed'),
    });
    await owner.delete(`/distributions/${id}`);
  });

  it('checks permissions', async () => {
    const { client: reader } = await createUser(test, `reader-${kind}`, ['server-manager']);
    expect((await reader.get('/versions')).status).toBe(200);
    expect((await reader.get('/distributions')).status).toBe(200);
    expect((await reader.post('/versions/resolve', {})).status).toBe(200);
    const input = { name: 'No', trusted: true };
    expect((await reader.post('/distributions', input)).status).toBe(403);
    expect((await reader.post('/platforms', { name: 'No' })).status).toBe(403);
    expect((await reader.delete('/distributions/official')).status).toBe(403);
    expect((await test.client().get('/versions')).status).toBe(401);
  });
});

describe('registry client', () => {
  it.each([
    ['ghcr.io/a/b', 'ghcr.io', 'a/b'],
    ['alpine', 'docker.io', 'library/alpine'],
    ['fredboat/lavalink', 'docker.io', 'fredboat/lavalink'],
    ['docker.io/alpine', 'docker.io', 'library/alpine'],
    ['localhost:5000/a', 'localhost:5000', 'a'],
  ])('finds the registry of %s', (image, registry, path) => {
    expect(parseImageName(image)).toEqual({ registry, path });
  });

  it('does not accept content that differs from its digest', async () => {
    const upstream = await new FakeUpstream().start();
    try {
      upstream.image('a/b', '1.0.0');
      const registry = new Registry(upstream.options);
      upstream.override = (request, response) => {
        if (!request.url?.includes('/manifests/sha256:')) return false;
        response.end('{"config":{"digest":"sha256:0"}}');
        return true;
      };
      await expect(registry.inspect('ghcr.io/a/b', '1.0.0')).rejects.toThrow('wrong content');
    } finally {
      await upstream.stop();
    }
  });

  it('understands the different ways to say "later"', () => {
    const now = 1_000_000_000_000;
    const at = (status: number, headers: Record<string, string>) =>
      retryTime({ status, headers, body: Buffer.alloc(0) }, now);
    expect(at(429, { 'retry-after': '120' })).toBe(now + 120_000);
    expect(at(429, {})).toBe(now + 900_000);
    expect(at(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1000000060' })).toBe(
      now + 60_000,
    );
    // Years, because of a wrong clock or a bad answer.
    expect(at(429, { 'retry-after': '99999999' })).toBe(now + 86_400_000);
    expect(at(403, { 'x-ratelimit-remaining': '12' })).toBeNull();
    expect(at(200, { 'retry-after': '5' })).toBeNull();
  });
});
