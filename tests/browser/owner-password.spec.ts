import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { phoneTest, phoneUrl, setPhonePassword } from './phone-access';
import { navigateWorkspace } from './workspace-navigation';
import { themeSchema } from '../../src/shared/appearance';

test('opens locally, sets a password and replaces it without the old password, signing out phones', async ({ page, context, browser, browserApp }) => {
  await page.goto('/');
  const workspace = page.getByRole('navigation', { name: 'Workspace', exact: true });
  await expect(workspace).toBeVisible();
  await navigateWorkspace(page, 'Settings');
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toHaveCount(0);
  const enable = page.getByRole('button', { name: 'Turn on phone access' });
  await expect(enable).toBeDisabled();
  await page.getByRole('button', { name: 'Set password' }).click();
  const field = page.getByLabel('New password', { exact: true });
  const create = page.getByRole('button', { name: 'Save password' });
  await expect(field).toHaveAccessibleDescription('At least 8 characters');
  const tooShort = 'story42';
  await field.fill(tooShort);
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(tooShort);
  }
  await create.click();
  await expect(field).toBeFocused();
  expect(await field.evaluate((input: HTMLInputElement) => input.validity.tooShort)).toBe(true);
  const password = tooShort + '!';
  await field.fill(password);
  await page.getByLabel('Confirm password').fill('different');
  await create.click();
  await expect(page.getByRole('alert')).toContainText('do not match');
  await expect(field).toHaveValue(password);
  await expect(enable).toBeDisabled();
  await page.getByLabel('Confirm password').fill(password);
  await create.click();
  await expect(enable).toBeEnabled();
  await context.clearCookies();
  await page.reload();
  await expect(workspace).toBeVisible();
  const remote = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const phone = await remote.newPage();
    await phone.goto(await phoneUrl(browserApp.url));
    const login = async (value: string) => {
      await phone.getByLabel('Owner password').fill(value);
      await phone.getByRole('button', { name: 'Sign in', exact: true }).click();
    };
    await login(password);
    await navigateWorkspace(phone, 'Settings');
    await expect(phone.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
    await expect(phone.getByRole('button', { name: 'Change password' })).toHaveCount(0);
    await navigateWorkspace(page, 'Settings');
    await setPhonePassword(page, 'updated-password');
    await expect(phone.getByLabel('Owner password')).toBeVisible();
    await login(password);
    await expect(phone.getByRole('alert')).toBeVisible();
    await login('updated-password');
    await expect(phone.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
    await expect(workspace).toBeVisible();
  } finally { await remote.close(); }
});

test('keeps the password editor usable across themes and narrow screens', async ({ page, browserApp }, testInfo) => {
  await page.goto('/');
  await navigateWorkspace(page, 'Settings');
  const section = page.getByRole('region', { name: 'Owner password' });
  const headers = { Origin: browserApp.url };
  for (const theme of themeSchema.options) {
    const current = await page.request.get('/api/application/appearance').then(response => response.json());
    expect((await page.request.put('/api/application/appearance', { headers, data: { revision: current.revision, settings: { ...current.settings, theme } } })).ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await page.getByRole('button', { name: 'Access', exact: true }).click();
      await section.getByRole('button', { name: 'Set password' }).click();
      await expect(section.getByLabel('New password')).toBeFocused();
      expect(await section.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await section.screenshot({ path: testInfo.outputPath(theme + '-' + width + '.png') });
      await section.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(section.getByRole('button', { name: 'Set password' })).toBeFocused();
    }
  }
});

phoneTest('keeps the Russian sign-in action and returning greeting in view on small screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.goto('/');
  const heading = page.getByRole('heading', { level: 1 });
  const lines = () => heading.evaluate(node => Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)));
  await expect(page.getByRole('button', { name: 'Войти', exact: true })).toBeInViewport({ ratio: 1 });
  for (const width of [320, 375, 390, 801]) {
    await page.setViewportSize({ width, height: 568 });
    expect(await lines()).toBe(1);
    expect(await heading.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
});

test('keeps a rejected password edit private and leaves the newer password in effect', async ({ page, browserApp }) => {
  await page.goto('/');
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Set password' }).click();
  const draft = 'private-unsaved-password';
  const field = page.getByLabel('New password');
  await field.fill(draft);
  await page.getByLabel('Confirm password').fill(draft);
  const headers = { Origin: browserApp.url };
  const { passwordRevision } = await page.request.get('/api/application/lan').then(response => response.json());
  const password = 'concurrently-saved-password';
  const saved = await page.request.put('/api/application/password', { headers, data: { passwordRevision, password } });
  expect(saved.ok()).toBe(true);
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('alert')).toContainText('password changed');
  await expect(field).toHaveValue(draft);
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(storage).not.toContain(draft);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(field).toHaveValue('');
  expect((await page.request.post('/api/login', { headers, data: { password: draft } })).status()).toBe(401);
  expect((await page.request.post('/api/login', { headers, data: { password } })).ok()).toBe(true);
});
