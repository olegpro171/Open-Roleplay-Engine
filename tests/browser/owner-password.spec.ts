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
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(tooShort);
  }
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

test('keeps the Russian password action and returning greeting in view on small screens', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.goto('/');
  const heading = page.getByRole('heading', { level: 1 });
  const submit = page.getByRole('button', { name: 'Создать учётную запись владельца' });
  await expect(submit).toBeVisible();
  const lines = () => heading.evaluate(node => Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)));
  await expect(submit).toBeInViewport({ ratio: 1 });
  expect(await lines()).toBeLessThanOrEqual(2);
  await page.getByLabel('Пароль владельца').fill('synthetic-test-login');
  await submit.click();
  await expect(page.getByRole('navigation')).toBeVisible();
  await context.clearCookies();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Войти', exact: true })).toBeInViewport({ ratio: 1 });
  for (const width of [320, 375, 390, 801]) {
    await page.setViewportSize({ width, height: 568 });
    expect(await lines()).toBe(1);
    expect(await heading.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
});
