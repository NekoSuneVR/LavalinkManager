import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { type Browser, expect, type Page, test as base } from '@playwright/test';

import { FakeDocker } from '../apps/agent/test/fake-docker.js';
import { makeServerJar } from '../apps/api/test/fake-upstream.js';
import { totpCode } from '../packages/crypto/src/totp.js';

const OWNER = { username: 'ada', name: 'Ada Lovelace', password: 'correct horse battery' };
const HELPER = { username: 'grace', name: 'Grace Hopper', password: 'another good password' };

/** Every page must work without errors in the console, including blocked scripts and styles. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // The browser logs each refused request. Being signed out, or refused, is part of the tests.
    if (message.type() !== 'error' || /status of 40[0139]/.test(message.text())) return;
    // A page can ask once more for what was just deleted. A missing script is still a problem.
    const isMissing = message.text().includes('status of 404');
    if (isMissing && message.location().url.includes('/api/v1/')) return;
    problems.push(message.text());
  });
  return problems;
}

let visitors = 0;
const test = base.extend<{ problems: string[] }>({
  // Each test is another visitor. Together they would exceed the limit for one address.
  // eslint-disable-next-line no-empty-pattern -- Playwright insists on a pattern here.
  extraHTTPHeaders: async ({}, use) => {
    visitors += 1;
    await use({ 'x-forwarded-for': `198.51.100.${visitors}` });
  },
  problems: [
    async ({ page }, use) => {
      const problems = watch(page);
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
test.describe.configure({ mode: 'serial' });

async function signIn(page: Page, user: typeof OWNER) {
  await page.goto('/login');
  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password').fill(user.password);
  // Opening another page too early would cancel the request.
  const answered = page.waitForResponse('**/api/v1/auth/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await answered;
}
async function freshPage(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  return { page, problems: watch(page) };
}
/** Takes pictures only when a person wants to look at the design. */
async function picture(page: Page, name: string) {
  const folder = process.env.LM_E2E_PICTURES;
  if (folder) await page.screenshot({ path: join(folder, `${name}.png`), fullPage: true });
}

test('setup creates the owner', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL('/setup');
  await picture(page, 'setup');

  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByLabel('Password')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Setup code')).toBeFocused();

  await page.getByLabel('Your name').fill(OWNER.name);
  await page.getByLabel('Username').fill(OWNER.username);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByLabel('Setup code').fill('wrong-code');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('p[role=alert]')).toContainText('The setup code is not correct');

  await page.getByLabel('Setup code').fill(process.env.SETUP_CODE ?? '');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('ada completed the setup')).toBeVisible();

  await page.goto('/setup');
  await expect(page.getByRole('heading', { name: 'Setup is complete' })).toBeVisible();
});

test('signing in returns to the page you wanted', async ({ page }) => {
  await page.goto('/users');
  await expect(page).toHaveURL('/login?next=%2Fusers');
  await page.getByLabel('Username').fill(OWNER.username);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('p[role=alert]')).toContainText(
    'The username or password is not correct',
  );
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/users');
  await expect(page.getByRole('cell', { name: OWNER.name })).toBeVisible();

  await page.goto('/login?next=https://evil.example/');
  await expect(page).toHaveURL('/');
});

test('a new user sees only what their role allows', async ({ page, browser }) => {
  await signIn(page, OWNER);
  await page.getByRole('link', { name: 'Users' }).click();
  await page.getByRole('button', { name: 'Add user' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill(HELPER.name);
  await dialog.getByLabel('Username').fill(OWNER.username);
  await dialog.getByLabel('Password').fill(HELPER.password);
  await dialog.getByRole('button', { name: 'Create user' }).click();
  await expect(dialog.getByText('Choose at least one role.')).toBeVisible();
  await dialog.getByLabel('Monitoring').click();
  await dialog.getByRole('button', { name: 'Create user' }).click();
  await expect(dialog.locator('p[role=alert]')).toContainText('already in use');
  await dialog.getByLabel('Username').fill(HELPER.username);
  await dialog.getByRole('button', { name: 'Create user' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('row', { name: HELPER.name })).toContainText('Monitoring');
  await picture(page, 'users');

  const helper = await freshPage(browser);
  await signIn(helper.page, HELPER);
  const navigation = helper.page.getByRole('navigation', { name: 'Main' });
  await expect(navigation.getByRole('link')).toHaveText([
    'Overview',
    'Instances',
    'Versions',
    'Builds and platforms',
    'Docker hosts',
    'Agents',
    'Addresses and ports',
    'Networks',
    'Jobs',
    'API keys',
    'Settings',
    'About',
  ]);
  await helper.page.goto('/users');
  await expect(helper.page.getByText('You do not have access to this page')).toBeVisible();

  // Disabling the account ends the open session.
  await helper.page.goto('/jobs');
  await expect(helper.page.getByText('Live', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Actions for grace' }).click();
  await page.getByRole('menuitem', { name: 'Disable' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Disable' }).click();
  await expect(page.getByRole('row', { name: HELPER.name })).toContainText('Disabled');
  await expect(helper.page).toHaveURL(/\/login/);
  expect(helper.problems).toEqual([]);
});

test('jobs update live', async ({ page, browser }) => {
  await signIn(page, OWNER);
  const other = await freshPage(browser);
  await signIn(other.page, OWNER);
  await other.page.getByRole('link', { name: 'Jobs', exact: true }).click();
  await expect(other.page.getByText('Live', { exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Jobs', exact: true }).click();
  await page.getByRole('button', { name: 'Delete old records now' }).click();
  for (const each of [page, other.page]) {
    await expect(each.getByRole('row', { name: 'Delete old records' })).toContainText('Done');
  }
  await picture(page, 'jobs');
  expect(other.problems).toEqual([]);
});

test.describe('Docker hosts', () => {
  let engine: FakeDocker;
  const agents: ChildProcess[] = [];
  /** The built agent, in a process of its own, with an engine that is not real. */
  const startAgent = (folder: string, environment: Record<string, string>) => {
    const agent = spawn(process.execPath, ['apps/agent/dist/agent.mjs'], {
      env: {
        ...process.env,
        LM_AGENT_DATA: join(process.env.LM_E2E_DIR ?? '', folder),
        LM_DOCKER_SOCKET: engine.socketPath,
        ...environment,
      },
      stdio: 'ignore',
    });
    agents.push(agent);
    return agent;
  };

  test.beforeAll(async () => {
    engine = await new FakeDocker().start();
    engine.addContainer('music-bot');
  });
  test.afterAll(async () => {
    for (const agent of agents) agent.kill();
    await engine.stop();
  });

  test('this server connects by itself', async ({ page }) => {
    await signIn(page, OWNER);
    await page.getByRole('link', { name: 'Docker hosts', exact: true }).click();
    const row = page.getByRole('row', { name: /This server/ });
    await expect(row).toContainText('Waiting for agent');
    await expect(page.getByText('Live', { exact: true })).toBeVisible();
    startAgent('local-agent', {
      LM_MANAGER_URL: 'http://127.0.0.1:4000',
      LM_ENROL_TOKEN_FILE: join(process.env.LM_E2E_DIR ?? '', 'agent', 'token'),
    });
    await expect(row).toContainText('Online');
    await expect(row).toContainText('Docker 29.10.2');
  });

  test('a host is added, connected, inspected and shut out', async ({ page }) => {
    test.slow();
    await signIn(page, OWNER);
    await page.goto('/hosts');
    await page.getByRole('button', { name: 'Add host' }).click();
    await page.getByLabel('Name').fill('Frankfurt');
    await page.getByRole('button', { name: 'Continue' }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect Frankfurt' });
    const command = dialog.getByRole('region', { name: 'Start command' });
    await expect(command).toContainText('--network host');
    const text = (await command.textContent()) ?? '';
    const token = /LM_ENROL_TOKEN=(lme_[\w-]+)/.exec(text)?.[1] ?? '';
    expect(token).not.toBe('');
    await expect(dialog.getByText('Waiting for the agent')).toBeVisible();
    await picture(page, 'host-install');

    // Through the dashboard's address, as an agent on another server would.
    const agent = startAgent('remote-agent', {
      LM_MANAGER_URL: 'http://localhost:3100',
      LM_ENROL_TOKEN: token,
    });
    await expect(dialog.getByText('Frankfurt is connected')).toBeVisible({ timeout: 20_000 });
    await dialog.getByRole('button', { name: 'Done' }).click();
    await picture(page, 'hosts');

    await page.getByRole('link', { name: 'Frankfurt' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Frankfurt' })).toBeVisible();
    await expect(page.getByText('Debian GNU/Linux 13 (trixie)')).toBeVisible();
    const containers = page.getByRole('table', { name: 'Containers' });
    await expect(containers.getByRole('row', { name: /music-bot/ })).toContainText('Not managed');
    engine.addContainer('second-bot');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(containers).toContainText('second-bot');
    await picture(page, 'host');

    agent.kill();
    await expect(page.getByText('The agent is not connected.')).toBeVisible();
    startAgent('remote-agent', {
      LM_MANAGER_URL: 'http://localhost:3100',
      LM_ENROL_TOKEN: token,
    });
    await expect(page.getByText('Online', { exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Agents', exact: true }).click();
    await expect(page.getByRole('table', { name: 'Agents' })).toContainText('Frankfurt');
    await picture(page, 'agents');
    await page.getByRole('button', { name: 'Actions for Frankfurt' }).click();
    await page.getByRole('menuitem', { name: 'Shut out agent' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Shut out' }).click();
    await expect(page.getByRole('row', { name: /Frankfurt/ })).toContainText('Shut out');
  });

  test('a role can be limited to one host', async ({ page, browser }) => {
    await signIn(page, OWNER);
    await page.goto('/users');
    await page.getByRole('button', { name: 'Add user' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name', { exact: true }).fill('Alan Turing');
    await dialog.getByLabel('Username').fill('alan');
    await dialog.getByLabel('Password').fill(HELPER.password);
    await dialog.getByRole('button', { name: 'Add role for a host' }).click();
    await dialog.getByRole('combobox', { name: 'Role 1' }).click();
    await page.getByRole('option', { name: 'Read-only' }).click();
    await dialog.getByRole('combobox', { name: 'Host 1' }).click();
    await page.getByRole('option', { name: 'This server' }).click();
    await dialog.getByRole('button', { name: 'Create user' }).click();
    await expect(page.getByRole('row', { name: /Alan Turing/ })).toContainText(
      'Read-only on This server',
    );

    const limited = await freshPage(browser);
    await signIn(limited.page, { ...HELPER, username: 'alan' });
    const navigation = limited.page.getByRole('navigation', { name: 'Main' });
    await expect(navigation.getByRole('link')).toHaveText([
      'Overview',
      'Instances',
      'Versions',
      'Builds and platforms',
      'Docker hosts',
      'Agents',
      'Addresses and ports',
      'Networks',
    ]);
    await navigation.getByRole('link', { name: 'Docker hosts' }).click();
    const table = limited.page.getByRole('table', { name: 'Docker hosts' });
    await expect(table).toContainText('This server');
    await expect(table).not.toContainText('Frankfurt');
    await expect(limited.page.getByRole('button', { name: 'Add host' })).toHaveCount(0);
    await limited.page.getByRole('link', { name: 'This server' }).click();
    await expect(limited.page.getByRole('table', { name: 'Containers' })).toBeVisible();
    await expect(limited.page.getByRole('button', { name: /Actions for/ })).toHaveCount(0);
    expect(limited.problems).toEqual([]);
  });
});

test.describe('versions', () => {
  /** Adds what a check would find, so that the test needs no internet. */
  function addReleases() {
    const database = new DatabaseSync(join(process.env.LM_E2E_DIR ?? '', 'manager.db'));
    const release = database.prepare(
      `insert into releases (id, distribution_id, version, tag, channel, published_at, notes,
        url, withdrawn, images_checked_at, found_at)
       values (?, 'official', ?, ?, ?, ?, ?, ?, 0, ?, 1)`,
    );
    const image = database.prepare(
      `insert into release_images (release_id, variant, tag, digest, architectures, java)
       values (?, ?, ?, ?, ?, ?)`,
    );
    const page = 'https://github.com/lavalink-devs/Lavalink/releases/tag';
    for (const [version, channel, published] of [
      ['4.3.0', 'stable', '2026-12-12'],
      ['4.2.2', 'stable', '2026-03-06'],
      ['4.1.2', 'stable', '2025-12-21'],
      ['4.0.0-beta.5', 'beta', '2023-11-05'],
      ['3.7.13', 'stable', '2024-09-20'],
      ['eec6abe', 'nightly', '2026-12-13'],
    ] as const) {
      const time = Date.parse(published);
      const notes = `* Notes of ${version} <script>alert(1)</script>`;
      release.run(version, version, version, channel, time, notes, `${page}/${version}`, time);
      if (version.startsWith('3')) continue;
      const tag = channel === 'nightly' ? 'dev' : version;
      const digest = `sha256:${Buffer.from(version).toString('hex').padEnd(64, '0')}`;
      image.run(version, 'ubuntu', tag, digest, '["amd64","arm/v7","arm64"]', 17);
      image.run(version, 'alpine', `${tag}-alpine`, digest, '["amd64","arm64"]', 25);
    }
    database.close();
  }

  test('show what works with Discord', async ({ page }) => {
    await signIn(page, OWNER);
    await page.getByRole('link', { name: 'Versions' }).click();
    await expect(page.getByText('No versions yet')).toBeVisible();
    addReleases();
    await page.reload();

    const chooser = page.locator('section', { hasText: 'What a new instance would run' });
    await expect(chooser.getByText('Lavalink 4.3.0', { exact: true })).toBeVisible();
    await expect(chooser.getByText('Discord: works')).toBeVisible();
    await expect(chooser.getByText(/lavalink:4\.3\.0@sha256:/)).toBeVisible();
    await chooser.getByRole('combobox', { name: 'Channel' }).click();
    await page.getByRole('option', { name: 'Nightly' }).click();
    await expect(chooser.getByText('Lavalink eec6abe')).toBeVisible();
    await expect(chooser.getByText('Discord: unverified')).toBeVisible();
    await expect(chooser.getByText('made from unfinished code')).toBeVisible();

    const table = page.getByRole('table', { name: 'Versions' });
    await expect(table.getByRole('row', { name: '4.1.2' })).toContainText('Discord: does not work');
    await expect(table.getByRole('row', { name: '4.2.2' })).toContainText('Outdated');
    await expect(table).not.toContainText('3.7.13');
    await picture(page, 'versions');
    await page.getByLabel('Show old generations').click();
    await expect(table.getByRole('row', { name: '3.7.13' })).toContainText('Old generation');

    await table.getByRole('link', { name: '3.7.13' }).click();
    await expect(page.getByRole('heading', { name: 'Lavalink 3.7.13' })).toBeVisible();
    await expect(page.getByText('3.7.13 has no DAVE support')).toBeVisible();
    await expect(page.getByText('No images published')).toBeVisible();
    // Notes come from the internet, so they are shown as plain text.
    await expect(page.getByText('<script>alert(1)</script>')).toBeVisible();
    await picture(page, 'version');
  });

  test('own builds and platforms can be added', async ({ page }) => {
    await signIn(page, OWNER);
    await page.getByRole('link', { name: 'Builds and platforms' }).click();
    await page.getByRole('button', { name: 'Add build' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name', { exact: true }).fill('House build');
    await dialog.getByLabel('GitHub repository').fill('https://github.com/a/b');
    await dialog.getByLabel('Same version numbers as Lavalink').click();
    await dialog.getByRole('button', { name: 'Add build' }).click();
    await expect(dialog.getByText('Use the form owner/name')).toBeVisible();
    await dialog.getByLabel('GitHub repository').fill('');
    await dialog.getByRole('button', { name: 'Add build' }).click();
    await expect(dialog.getByText('Confirm that you trust this code')).toBeVisible();
    await picture(page, 'add-build');
    await dialog.getByLabel('I trust this code').click();
    await dialog.getByRole('button', { name: 'Add build' }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole('button', { name: 'Add platform' }).click();
    await dialog.getByLabel('Name', { exact: true }).fill('Example chat');
    await dialog.getByLabel('Extra WebSocket paths').fill('/v4/example/audio');
    await dialog.getByRole('button', { name: 'Add platform' }).click();
    await expect(page.getByRole('table', { name: 'Voice platforms' })).toContainText(
      '/v4/example/audio',
    );
    await picture(page, 'builds');

    const upload = async (buffer: Buffer) => {
      await dialog
        .getByLabel('JAR file')
        .setInputFiles({ name: 'Lavalink.jar', mimeType: 'application/java-archive', buffer });
      await dialog.getByRole('button', { name: 'Upload' }).click();
    };
    await page.getByRole('button', { name: 'Actions for House build' }).click();
    await page.getByRole('menuitem', { name: 'Upload a JAR file' }).click();
    await dialog.getByRole('button', { name: 'Upload' }).click();
    await expect(dialog.getByText('Choose a file.')).toBeVisible();
    await upload(Buffer.from('not a JAR'));
    await expect(dialog.locator('p[role=alert]')).toContainText('is not a JAR file');
    await upload(makeServerJar('4.2.2'));
    await expect(page.getByRole('heading', { name: 'House build 4.2.2' })).toBeVisible();
    await expect(page.getByText('Discord: works')).toBeVisible();
    await expect(page.getByText('Example chat: unverified')).toBeVisible();
    await expect(page.getByRole('table', { name: 'JAR files' })).toContainText('Uploaded here');

    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete version' }).click();
    await expect(page).toHaveURL('/versions');
    await expect(page.getByText('House build')).toHaveCount(0);
  });
});

test.describe('instances', () => {
  let engine: FakeDocker;
  let agent: ChildProcess;
  const running = () => engine.containers.filter(({ State }) => State === 'running');

  test.beforeAll(async () => {
    engine = await new FakeDocker().start();
    agent = spawn(process.execPath, ['apps/agent/dist/agent.mjs'], {
      env: {
        ...process.env,
        // The agent of the earlier tests, with the identity that it has saved.
        LM_AGENT_DATA: join(process.env.LM_E2E_DIR ?? '', 'local-agent'),
        LM_DOCKER_SOCKET: engine.socketPath,
        LM_MANAGER_URL: 'http://127.0.0.1:4000',
      },
      stdio: 'ignore',
    });
  });
  test.afterAll(async () => {
    agent.kill();
    await engine.stop();
  });

  test('a beginner creates one in three steps', async ({ page }) => {
    test.slow();
    await signIn(page, OWNER);
    await page.goto('/hosts');
    await expect(page.getByRole('row', { name: /This server/ })).toContainText('Online');
    await page.getByRole('link', { name: 'Instances', exact: true }).click();
    await expect(page.getByText('No instances yet')).toBeVisible();
    await page.getByRole('link', { name: 'Create instance' }).click();

    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Enter a name')).toBeVisible();
    await page.getByLabel('Name').fill('Music 1');
    await page.getByRole('radio', { name: /Small/ }).click();
    await picture(page, 'instance-new');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('radio', { name: 'Only programs on this server' })).toBeChecked();

    // Opening it to everybody needs a clear yes.
    await page.getByRole('radio', { name: /Everybody/ }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('All addresses')).toBeVisible();
    const create = page.getByRole('button', { name: 'Create instance' });
    await expect(create).toBeDisabled();
    await page.getByLabel(/I want people on the internet/).click();
    await expect(create).toBeEnabled();
    await picture(page, 'instance-exposure');
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('radio', { name: 'Only programs on this server' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('This server only')).toBeVisible();
    await expect(page.getByText('4.3.0')).toBeVisible();
    await create.click();

    await expect(page.getByRole('heading', { level: 1, name: 'Music 1' })).toBeVisible();
    await expect(page.getByText('Running', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Lavalink answers')).toBeVisible();
    expect(running()).toHaveLength(1);

    await page.getByRole('button', { name: 'Show password' }).click();
    await expect(page.getByLabel('Password', { exact: true })).toHaveText(/^\S{20,}$/);
    await page.getByRole('button', { name: 'Hide password' }).click();
    await picture(page, 'instance');
  });

  test('changes wait until they are applied, and leave others alone', async ({ page }) => {
    test.slow();
    await signIn(page, OWNER);
    await page.getByRole('link', { name: 'Instances', exact: true }).click();
    await page.getByRole('button', { name: 'Actions for Music 1' }).click();
    await page.getByRole('menuitem', { name: 'Clone' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Music 2');
    await dialog.getByRole('button', { name: 'Clone' }).click();
    const second = page.getByRole('row', { name: /Music 2/ });
    await expect(second).toContainText('Running', { timeout: 30_000 });
    expect(running()).toHaveLength(2);
    await picture(page, 'instances');
    const [first] = running();

    await page.getByRole('link', { name: 'Music 2' }).click();
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByLabel('Memory, in MB', { exact: true }).fill('many');
    await page.getByLabel('Environment variables').fill('TZ=UTC\nMY_TOKEN=abc');
    await page.getByRole('button', { name: 'Save and apply now' }).click();
    await expect(page.getByText('Enter a number')).toBeVisible();
    await expect(page.getByText(/Line 2: .*passwords and tokens/)).toBeVisible();
    await page.getByLabel('Environment variables').fill('TZ=UTC');
    // What was typed stays when looking at another tab.
    await page.getByRole('tab', { name: 'Network' }).click();
    await page.getByRole('tab', { name: 'Settings' }).click();
    await expect(page.getByLabel('Memory, in MB', { exact: true })).toHaveValue('many');
    await page.getByLabel('Memory, in MB', { exact: true }).fill('99999999');
    await expect(page.getByText(/At most/)).toBeVisible();
    await page.getByLabel('Memory, in MB', { exact: true }).fill('64000');
    await expect(page.getByText(/The host has only/)).toBeVisible();
    await picture(page, 'instance-settings');
    await page.getByLabel('Memory, in MB', { exact: true }).fill('768');
    await page.getByRole('button', { name: 'Save for the next start' }).click();
    await expect(page.getByText('Changes that are not saved')).toBeHidden();

    await page.getByRole('tab', { name: 'Overview' }).click();
    await expect(page.getByText(/Not in use yet: resources, java/i)).toBeVisible();
    await page.getByRole('button', { name: 'Apply changes' }).click();
    await expect(page.getByText(/Not in use yet/)).toBeHidden({ timeout: 30_000 });
    await expect(page.getByText('Running', { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(running()).toHaveLength(2);
    expect(running()[0]?.Id).toBe(first?.Id);

    await page.getByRole('tab', { name: 'Network' }).click();
    await page.getByRole('button', { name: 'Test connections' }).click();
    await expect(page.getByText('Lavalink answers the agent.')).toBeVisible();
    await picture(page, 'instance-network');
    await page.getByRole('tab', { name: 'Activity' }).click();
    await expect(page.getByRole('table', { name: 'Activity' })).toContainText(
      'Apply changed settings',
    );
  });

  test('a failed change brings the old container back', async ({ page }) => {
    test.slow();
    await signIn(page, OWNER);
    await page.goto('/instances');
    await page.getByRole('link', { name: 'Music 2' }).click();
    await page.getByRole('tab', { name: 'Settings' }).click();
    await page.getByLabel('Memory, in MB', { exact: true }).fill('800');
    engine.startError = 'no space left on device';
    await page.getByRole('button', { name: 'Save and apply now' }).click();
    await page.getByRole('tab', { name: 'Overview' }).click();
    await expect(page.getByText(/no space left on device/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Running', { exact: true })).toBeVisible();
    await expect(page.getByText(/Not in use yet: resources/)).toBeVisible();
    engine.startError = null;
    await picture(page, 'instance-failed');
  });

  test('ports, networks, groups and files', async ({ page }) => {
    test.slow();
    await signIn(page, OWNER);
    await page.getByRole('link', { name: 'Addresses and ports' }).click();
    const ports = page.getByRole('table', { name: 'Assigned and reserved ports' });
    await expect(ports.getByRole('row', { name: /Music 1/ })).toContainText('127.0.0.1:');
    await page.getByRole('button', { name: 'Reserve port' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Port', { exact: true }).fill('99999');
    await dialog.getByRole('button', { name: 'Reserve' }).click();
    await expect(dialog.getByText('Enter a number from 1 to 65535')).toBeVisible();
    await dialog.getByLabel('Port', { exact: true }).fill('4555');
    await dialog.getByLabel('What for').fill('Game server');
    await dialog.getByRole('button', { name: 'Reserve' }).click();
    await expect(ports).toContainText('Reserved: Game server');
    await page.getByRole('button', { name: 'Add address' }).click();
    await dialog.getByLabel('Address', { exact: true }).fill('music.example.com');
    await dialog.getByRole('button', { name: 'Add address' }).click();
    await expect(page.getByRole('table', { name: 'Addresses', exact: true })).toContainText(
      'music.example.com',
    );
    await page.getByLabel('From').fill('3000');
    await page.getByLabel('To', { exact: true }).fill('2000');
    await page.getByRole('button', { name: 'Save range' }).click();
    await expect(page.getByText('The end is before the start')).toBeVisible();
    await picture(page, 'ports');

    await page.getByRole('link', { name: 'Networks', exact: true }).click();
    await page.getByRole('button', { name: 'Create network' }).click();
    await dialog.getByLabel('Name').fill('music');
    await dialog.getByLabel('Address range').fill('172.30.0.0/24');
    await dialog.getByRole('button', { name: 'Create network' }).click();
    await expect(page.getByRole('row', { name: /music/ })).toContainText('172.30.0.0/24');
    await picture(page, 'networks');

    await page.getByRole('link', { name: 'Instances', exact: true }).click();
    await page.getByRole('button', { name: 'Groups' }).click();
    await dialog.getByLabel('New group').fill('Production');
    await dialog.getByRole('button', { name: 'Add group' }).click();
    await expect(dialog.getByRole('button', { name: 'Delete Production' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Actions for Music 1' }).click();
    await page.getByRole('menuitem', { name: 'Rename and edit' }).click();
    await dialog.getByRole('combobox', { name: 'Group' }).click();
    await page.getByRole('option', { name: 'Production' }).click();
    await dialog.getByLabel('Tags').fill('Main, eu');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row', { name: /Music 1/ })).toContainText('Production');
    await page.getByRole('searchbox').fill('main');
    await expect(page.getByRole('row', { name: /Music 2/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Actions for Music 1' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Export settings' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('Music-1.lavalink.json');
    await page.getByRole('button', { name: 'Import' }).click();
    await dialog.getByLabel('Settings file').setInputFiles(await file.path());
    await dialog.getByLabel('Name').fill('Music 3');
    await dialog.getByRole('button', { name: 'Import' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Music 3' })).toBeVisible();
    await expect(page.getByText('Never started')).toBeVisible();
  });

  test('advanced setup shows every setting', async ({ page }) => {
    await signIn(page, OWNER);
    await page.goto('/instances/new');
    await page.getByRole('button', { name: 'Advanced setup' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Music 4');
    await page.getByRole('combobox', { name: 'Docker network' }).click();
    await page.getByRole('option', { name: 'A network of your own' }).click();
    await page.getByRole('button', { name: 'Create instance' }).click();
    await expect(page.getByText('Choose a network')).toBeVisible();
    await page.getByRole('combobox', { name: 'Network', exact: true }).click();
    await page.getByRole('option', { name: /music/ }).click();
    await page.getByLabel('Fixed IPv4 address').fill('10.0.0.5');
    await expect(page.getByText('Problem', { exact: true })).toBeVisible();
    await picture(page, 'instance-advanced');
    await page.getByLabel('Fixed IPv4 address').fill('172.30.0.5');
    await expect(page.getByText('Problem', { exact: true })).toBeHidden();
    await page.getByLabel('Start it right away').click();
    await page.getByRole('button', { name: 'Create instance' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Music 4' })).toBeVisible();
  });

  test('a person can be limited to one instance', async ({ page, browser }) => {
    await signIn(page, OWNER);
    await page.goto('/users');
    await page.getByRole('button', { name: 'Add user' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name', { exact: true }).fill('Joan Clarke');
    await dialog.getByLabel('Username').fill('joan');
    await dialog.getByLabel('Password').fill(HELPER.password);
    await dialog.getByRole('button', { name: 'Add role for an instance' }).click();
    await dialog.getByRole('combobox', { name: 'Role 1 for an instance' }).click();
    await page.getByRole('option', { name: 'Read-only' }).click();
    await dialog.getByRole('combobox', { name: 'Instance 1' }).click();
    await page.getByRole('option', { name: 'Music 2' }).click();
    await dialog.getByRole('button', { name: 'Create user' }).click();
    await expect(page.getByRole('row', { name: /Joan Clarke/ })).toContainText(
      'Read-only on Music 2',
    );

    const limited = await freshPage(browser);
    await signIn(limited.page, { ...HELPER, username: 'joan' });
    await limited.page.getByRole('link', { name: 'Instances', exact: true }).click();
    const table = limited.page.getByRole('table', { name: 'Instances' });
    await expect(table).toContainText('Music 2');
    await expect(table).not.toContainText('Music 1');
    await expect(limited.page.getByRole('link', { name: 'Create instance' })).toHaveCount(0);
    await limited.page.getByRole('link', { name: 'Music 2' }).click();
    await expect(limited.page.getByText('Lavalink answers')).toBeVisible();
    await expect(limited.page.getByRole('button', { name: 'Show password' })).toHaveCount(0);
    await expect(limited.page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
    await limited.page.getByRole('tab', { name: 'Settings' }).click();
    await expect(limited.page.getByLabel('Memory, in MB', { exact: true })).toBeDisabled();
    expect(limited.problems).toEqual([]);
  });

  test('deleting one leaves the others running', async ({ page }) => {
    test.slow();
    await signIn(page, OWNER);
    await page.goto('/instances');
    await page.getByRole('button', { name: 'Actions for Music 2' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete instance' }).click();
    await expect(page.getByRole('row', { name: /Music 2/ })).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByRole('row', { name: /Music 1/ })).toContainText('Running');
    expect(running()).toHaveLength(1);
  });
});

test('an API key is shown once and works until it is revoked', async ({ page, request }) => {
  await signIn(page, OWNER);
  await page.getByRole('link', { name: 'API keys' }).click();
  await page.getByRole('button', { name: 'Create key' }).click();
  const form = page.getByRole('dialog', { name: 'Create an API key' });
  await form.getByLabel('Name').fill('Monitor');
  await expect(form.getByLabel('Create, change and delete users')).toHaveCount(0);
  await form.getByLabel('View background jobs').click();
  await form.getByRole('button', { name: 'Create key' }).click();

  const shown = page.getByRole('dialog', { name: 'Copy your key now' });
  const token = (await shown.locator('code').textContent()) ?? '';
  expect(token).toMatch(/^lmk_/);
  await page.keyboard.press('Escape');
  await expect(shown).toBeVisible();
  await shown.getByRole('button', { name: 'I have stored it' }).click();
  await expect(shown).toBeHidden();

  const headers = { authorization: `Bearer ${token}` };
  expect((await request.get('/api/v1/jobs', { headers })).status()).toBe(200);
  expect((await request.get('/api/v1/users', { headers })).status()).toBe(403);
  await page.getByRole('button', { name: 'Revoke Monitor' }).click();
  await page.getByRole('button', { name: 'Revoke key' }).click();
  await expect(page.getByText('No API keys yet')).toBeVisible();
  expect((await request.get('/api/v1/jobs', { headers })).status()).toBe(401);
});

test('custom roles, secrets and settings can be changed', async ({ page }) => {
  await signIn(page, OWNER);
  await page.getByRole('link', { name: 'Roles' }).click();
  await page.getByRole('button', { name: 'Create role' }).click();
  const role = page.getByRole('dialog');
  await role.getByLabel('Name').fill('Auditor');
  await role.getByLabel('View and export the audit log').click();
  await role.getByRole('button', { name: 'Create role' }).click();
  await expect(page.getByRole('table', { name: 'Roles' })).toContainText('Auditor');
  await picture(page, 'roles');

  await page.getByRole('link', { name: 'Secrets' }).click();
  await page.getByRole('button', { name: 'Add secret' }).click();
  const secret = page.getByRole('dialog');
  await secret.getByLabel('Name').fill('Webhook');
  await secret.getByLabel('Value').fill('a-very-private-value');
  await secret.getByRole('button', { name: 'Add secret' }).click();
  await expect(page.getByRole('row', { name: 'Webhook' })).toContainText('Stored');
  expect(await page.content()).not.toContain('a-very-private-value');

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByLabel('Audit log, in days').fill('90');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Audit log, in days')).toHaveValue('90');

  await page.getByRole('button', { name: 'Add provider' }).click();
  const provider = page.getByRole('dialog');
  await provider.getByLabel('Name').fill('Home');
  await provider.getByLabel('Issuer URL').fill('https://id.example.com');
  await provider.getByLabel('Client ID').fill('client');
  await provider.getByLabel('Client secret').fill('provider-secret');
  await provider.getByRole('button', { name: 'Add provider' }).click();
  await expect(page.getByRole('row', { name: 'Home' })).toContainText('Enabled');
  await picture(page, 'settings');
});

test('two-factor protects sign-in and dangerous changes', async ({ page, browser }) => {
  await signIn(page, OWNER);
  await page.getByRole('link', { name: 'Turn on' }).click();
  await page.getByRole('button', { name: 'Turn on two-factor' }).click();
  const dialog = page.getByRole('dialog', { name: 'Turn on two-factor' });
  const secretKey = (await dialog.locator('code').textContent()) ?? '';
  await picture(page, 'two-factor');
  // Uses the previous code, because each one works only once and the test needs the next ones.
  const codeAt = (offset: number) => totpCode(secretKey, Math.floor(Date.now() / 30_000) + offset);
  await dialog.getByLabel('Code from the app').fill(codeAt(-1));
  await dialog.getByRole('button', { name: 'Turn on' }).click();
  const codes = page.getByRole('list', { name: 'Recovery codes' });
  await expect(codes.getByRole('listitem')).toHaveCount(10);
  const recovery = await codes.getByRole('listitem').first().textContent();
  await page.getByRole('button', { name: 'I have stored them' }).click();
  await expect(page.getByText('10 recovery codes left.')).toBeVisible();

  const second = await freshPage(browser);
  await signIn(second.page, OWNER);
  await expect(second.page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await second.page.getByLabel('Two-factor code').fill('000000');
  await second.page.getByRole('button', { name: 'Sign in' }).click();
  await expect(second.page.locator('p[role=alert]')).toContainText('The code is not correct');
  await second.page.getByLabel('Two-factor code').fill(codeAt(0));
  await second.page.getByRole('button', { name: 'Sign in' }).click();
  await expect(second.page.getByRole('heading', { name: 'Overview' })).toBeVisible();

  // Once the sign-in is too old, a change needs the password and a code again.
  const database = new DatabaseSync(join(process.env.LM_E2E_DIR ?? '', 'manager.db'));
  database.exec('update sessions set authenticated_at = 0');
  database.close();
  await second.page.getByRole('link', { name: 'Secrets' }).click();
  await second.page.getByRole('button', { name: 'Add secret' }).click();
  const secret = second.page.getByRole('dialog', { name: 'Add a secret' });
  await secret.getByLabel('Name').fill('Later');
  await secret.getByLabel('Value').fill('value');
  await secret.getByRole('button', { name: 'Add secret' }).click();
  const confirm = second.page.getByRole('dialog', { name: "Confirm it's you" });
  await confirm.getByLabel('Password').fill(OWNER.password);
  await confirm.getByLabel('Two-factor code').fill(recovery ?? '');
  await confirm.getByRole('button', { name: 'Continue' }).click();
  await expect(second.page.getByRole('row', { name: 'Later' })).toBeVisible();
  expect(second.problems).toEqual([]);

  await page.getByRole('button', { name: 'Turn off' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click();
  const again = page.getByRole('dialog', { name: "Confirm it's you" });
  await again.getByLabel('Password').fill(OWNER.password);
  await again.getByLabel('Two-factor code').fill(codeAt(1));
  await again.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('button', { name: 'Turn on two-factor' })).toBeVisible();
  await picture(page, 'account');
});

test('the audit log shows what happened and can be searched', async ({ page }) => {
  await signIn(page, OWNER);
  await expect(page.getByText('ada signed in').first()).toBeVisible();
  await picture(page, 'overview');
  await page.getByRole('link', { name: 'Audit log', exact: true }).first().click();
  const table = page.getByRole('table', { name: 'Audit log' });
  await expect(table).toContainText('ada signed in');
  await picture(page, 'audit');
  await page.getByLabel('Search by name or action').fill('Webhook');
  await expect(table.getByRole('row')).toHaveCount(2);
  await table.getByRole('button', { name: 'added the secret Webhook' }).click();
  await expect(page.getByRole('dialog')).toContainText('secret.created');
  await page.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Export' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /CSV/ }).click();
  expect((await download).suggestedFilename()).toMatch(/^audit-.*\.csv$/);
});

test('works on a phone, and remembers the theme', async ({ page }) => {
  // Opens every page, so it needs longer than the others.
  test.slow();
  await page.setViewportSize({ width: 375, height: 740 });
  await signIn(page, OWNER);
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await page.getByRole('button', { name: 'Open the menu' }).click();
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByRole('link', { name: 'Users' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(page.getByRole('cell', { name: OWNER.name })).toBeVisible();
  await picture(page, 'phone-users-dark');

  for (const path of [
    '/',
    '/instances',
    '/instances/new',
    '/ports',
    '/networks',
    '/hosts',
    '/agents',
    '/versions',
    '/distributions',
    '/jobs',
    '/audit',
    '/users',
    '/roles',
    '/api-keys',
    '/secrets',
    '/settings',
    '/about',
    '/account',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `${path} scrolls sideways`).toBe(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/roles');
  await picture(page, 'roles-dark');
  await page.getByRole('button', { name: 'Collapse the sidebar' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Expand the sidebar' })).toBeVisible();
  await page.goto('/');
  await expect(page.getByText('Recent jobs')).toBeVisible();
  await picture(page, 'overview-dark');
});

test('signing out ends the session', async ({ page }) => {
  await signIn(page, OWNER);
  await page.getByRole('button', { name: /Account menu/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/login');
  await page.goto('/users');
  await expect(page).toHaveURL('/login?next=%2Fusers');
});
