import { expect } from '@playwright/test';
import { test } from './isolated-app';

test('shows the setup minimum before typing and accepts the same eight-character password at login', async ({ page, context, browserApp }) => {
  await page.goto(browserApp.url);
  const field = page.getByLabel('Owner password', { exact: true });
  const create = page.getByRole('button', { name: 'Create owner account' });
  await expect(field).toHaveAccessibleDescription('At least 8 characters');
  await expect(page.getByText('At least 8 characters', { exact: true })).toBeVisible();

  const tooShort = 'story42';
  const rejected = await page.request.post('/api/setup', {
    headers: { Origin: browserApp.url }, data: { password: tooShort },
  });
  expect(rejected.status()).toBe(400);
  await field.fill(tooShort);
  await create.click();
  await expect(field).toBeFocused();
  expect(await field.evaluate((input: HTMLInputElement) => input.validity.tooShort)).toBe(true);
  await expect(field).toHaveValue(tooShort);

  const password = tooShort + '!';
  await field.fill(password);
  await create.click();
  const workspace = page.getByRole('navigation', { name: 'Workspace', exact: true });
  await expect(workspace).toBeVisible();
  await context.clearCookies();
  await page.reload();
  await field.fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(workspace).toBeVisible();
});
