/**
 * Uses a new installation of deploy/compose.yml like a person would: it creates the first account,
 * waits for the agent, runs a real Lavalink server and deletes it again. Only for an empty,
 * disposable installation. CI runs it on AMD64 and ARM64.
 */
/* global console, fetch, WebSocket */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

const url = process.env.LM_SMOKE_URL ?? 'http://localhost:3000';
const password = randomBytes(18).toString('hex');
let cookie = '';

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const compose = (...args) => docker('compose', '-f', 'deploy/compose.yml', ...args);
const containersOfInstances = () =>
  docker('ps', '-a', '-q', '--no-trunc', '--filter', 'label=lavalink-manager.instance');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${url}/api/v1${path}`, {
    method,
    headers: {
      origin: url,
      ...(cookie ? { cookie } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = response.headers.getSetCookie();
  if (set.length > 0) cookie = set.map((item) => item.split(';')[0]).join('; ');
  const text = await response.text();
  if (!response.ok) {
    throw Object.assign(new Error(`${method} ${path}: ${response.status} ${text}`), {
      status: response.status,
    });
  }
  return text === '' ? null : JSON.parse(text);
}

/** Repeats until `check` returns something. Errors count as "not yet". */
async function until(what, seconds, check) {
  const end = Date.now() + seconds * 1000;
  let last;
  for (;;) {
    try {
      const result = await check();
      if (result) {
        console.log(`ok    ${what}`);
        return result;
      }
    } catch (error) {
      if (error.final) throw error;
      last = error;
    }
    if (Date.now() > end) throw new Error(`Too slow: ${what}`, { cause: last });
    await sleep(1000);
  }
}

const online = async () =>
  (await api('/hosts')).find((host) => host.local && host.state === 'online');

await until('the dashboard passes requests on to the API', 60, () => api('/health'));
const page = await fetch(`${url}/login`);
assert(page.ok && (await page.text()).includes('<html'), 'The sign-in page does not load');

const code = await until(
  'the log has a setup code',
  10,
  () => /Setup code: ([\w-]+)/.exec(compose('logs', '--no-color', 'backend'))?.[1],
);
await api('/setup', {
  method: 'POST',
  body: { code, username: 'smoke', displayName: 'Smoke test', password },
});
assert(cookie !== '', 'No session after the setup');
console.log('ok    created the first account');

await until('live updates connect through the dashboard', 10, async () => {
  const socket = new WebSocket(`${url.replace('http', 'ws')}/api/v1/ws`, {
    headers: { cookie, origin: url },
  });
  try {
    return await new Promise((resolve, reject) => {
      socket.onopen = () => resolve(true);
      socket.onerror = () => reject(new Error('The WebSocket was refused'));
    });
  } finally {
    socket.close();
  }
});

const host = await until('the agent on this server enrolled by itself', 60, online);
console.log(`      ${JSON.stringify(host.report).slice(0, 400)}`);

await until('found a Lavalink version that can run', 240, async () => {
  const resolved = await api('/versions/resolve', { method: 'POST', body: {} });
  if (!resolved.release || !resolved.image || resolved.problems.length > 0) {
    throw new Error(resolved.problems.join(' '));
  }
  return true;
});

const { id } = await api('/instances', {
  method: 'POST',
  body: { hostId: host.id, name: 'Smoke test' },
});
const instance = await until('a real Lavalink server runs', 300, async () => {
  const current = await api(`/instances/${id}`);
  if (current.problem) {
    throw Object.assign(new Error(current.problem.message), { final: true });
  }
  return current.state === 'running' && current.activity === null && current;
});
console.log(
  `      Lavalink ${instance.deployed.version}, checked by the agent: ${instance.deployed.verified}`,
);

const secret = await api(`/instances/${id}/password/reveal`, { method: 'POST' });
const [binding] = instance.deployed.bindings;
const node = `http://${binding.address}:${binding.port}`;
const info = await fetch(`${node}/v4/info`, { headers: { authorization: secret.password } });
assert(info.ok, `Lavalink answered ${info.status}`);
console.log(`ok    Lavalink accepts its password on ${node}`);
const refused = await fetch(`${node}/v4/info`, { headers: { authorization: 'wrong' } });
assert([401, 403].includes(refused.status), 'Lavalink accepts a wrong password');

const before = containersOfInstances();
assert(before !== '', 'The container of the instance has no label');
compose('up', '-d', '--force-recreate', '--wait');
await until('account, host and agent survive new containers', 60, online);
assert(containersOfInstances() === before, 'Replacing the manager replaced the instance');
assert(
  (await fetch(`${node}/version`, { headers: { authorization: secret.password } })).ok,
  'Lavalink stopped',
);
console.log('ok    Lavalink kept running while the manager was replaced');

await api('/auth/reauthenticate', { method: 'POST', body: { password } });
await api(`/instances/${id}?storage=true`, { method: 'DELETE' });
await until('deleted the instance', 120, async () => {
  try {
    await api(`/instances/${id}`);
    return false;
  } catch (error) {
    return error.status === 404;
  }
});
assert(containersOfInstances() === '', 'Its container is still there');
console.log('Everything works.');
// Open connections would keep Node.js running.
process.exit(0);
