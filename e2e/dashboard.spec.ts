import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { type Browser, expect, type Page, test as base } from '@playwright/test';

import { totpCode } from '../packages/crypto/src/totp.js';

const OWNER = { username: 'ada', name: 'Ada Lovelace', password: 'correct horse battery' };
const HELPER = { username: 'grace', name: 'Grace Hopper', password: 'another good password' };

/** Every page must work without errors in the console, including blocked scripts and styles. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // The browser logs each refused request. Being signed out, or refused, is part of the tests.
    if (message.type() === 'error' && !/status of 40[0139]/.test(message.text())) {
      problems.push(message.text());
    }
  });
  return problems;
}

const test = base.extend<{ problems: string[] }>({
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
  await page.getByRole('button', { name: 'Sign in' }).click();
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
