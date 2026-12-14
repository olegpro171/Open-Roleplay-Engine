import { expect, type Page } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { operatorStatusSchema, standardOperatorPermissions } from '../../src/shared/operator';
import { connectOperator } from '../support/operator';
import { test } from './isolated-app';
import { navigateWorkspace } from './workspace-navigation';

const path = '/api/application/operator';
async function status(page: Page) {
  const response = await page.request.get(path);
  expect(response.ok()).toBe(true);
  return operatorStatusSchema.parse(await response.json());
}
async function settings(page: Page) {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Access' }).click();
  const operator = page.getByRole('region', { name: 'ChatGPT', exact: true });
  await expect(operator.getByLabel('Enable ChatGPT access')).toBeEnabled();
  return operator;
}

test('enables local ChatGPT access, applies presets and individual permissions, and clears activity', async ({ page }) => {
  const operator = await settings(page);
  const enabled = operator.getByRole('checkbox', { name: 'Enable ChatGPT access' });
  const link = operator.getByRole('link', { name: 'Connect to ChatGPT' });
  await expect(enabled).not.toBeChecked();
  await expect(enabled).toHaveAccessibleDescription(/OpenAI/);
  await expect(link).toHaveCount(0);
  await operator.getByText('Agent permissions').click();
  const generation = operator.getByLabel('Allow agent to make API calls');
  await expect(generation).not.toBeChecked();
  await expect(generation).toHaveAccessibleDescription(/unlimited/);
  await expect(operator.getByLabel('Create and edit content')).toBeChecked();
  await generation.check();
  await expect.poll(async () => (await status(page)).settings).toEqual({
    enabled: false, permissions: { ...standardOperatorPermissions, api: true },
  });
  await operator.getByRole('button', { name: 'Full access' }).click();
  await expect.poll(async () => Object.values((await status(page)).settings.permissions).every(Boolean)).toBe(true);
  await operator.getByRole('button', { name: 'Read only' }).click();
  await expect.poll(async () => Object.values((await status(page)).settings.permissions).some(Boolean)).toBe(false);
  await operator.getByRole('button', { name: 'Standard' }).click();
  await enabled.check();
  await expect(link).toBeVisible();
  const { settings: saved, setup } = await status(page);
  expect(saved).toEqual({ enabled: true, permissions: standardOperatorPermissions });
  if (!setup) throw new Error('Missing local desktop setup');
  await expect(link).toHaveAttribute('href', `codex://plugins/ore?marketplacePath=${encodeURIComponent(setup.marketplace)}`);
  await operator.getByText('Manual setup', { exact: true }).click();
  await expect(operator.getByRole('textbox', { name: 'Command' })).toHaveValue(setup.command);
  await expect(operator.getByRole('textbox', { name: 'Argument 1' })).toHaveValue(setup.args[0]);
  await expect(operator.getByRole('textbox', { name: 'Local marketplace file' })).toHaveValue(setup.marketplace);
  await navigateWorkspace(page, 'Libraries');
  const client = await connectOperator(setup);
  try {
    expect((await client.call('ore_read', { action: 'list_chats' })).isError).toBeFalsy();
    expect((await client.call('ore_read', { action: 'phone_access' })).isError).toBe(true);
  } finally { await client.close(); }
  await navigateWorkspace(page, 'Settings');
  await operator.getByText('Recent agent activity').click();
  await expect(operator.getByRole('listitem').filter({ hasText: 'list_chats' })).toContainText('Completed');
  await expect(operator.getByRole('listitem').filter({ hasText: 'phone_access' })).toContainText('Denied');
  await operator.getByRole('button', { name: 'Clear history' }).click();
  await expect(operator.getByText('No agent activity yet.')).toBeVisible();
  expect((await status(page)).history).toHaveLength(0);
  await enabled.uncheck();
  await expect.poll(async () => (await status(page)).settings.enabled).toBe(false);
  await expect(link).toHaveCount(0);
});

test('failed edits survive navigation and do not restore a permission revoked in another tab', async ({ page }) => {
  const operator = await settings(page);
  const generation = operator.getByLabel('Allow agent to make API calls');
  await operator.getByText('Agent permissions').click();
  await page.route(`**${path}`, route => route.request().method() === 'PUT'
    ? route.abort('connectionreset') : route.continue());
  await generation.check();
  await expect(operator.getByRole('alert')).toBeVisible();
  await navigateWorkspace(page, 'Libraries');
  await page.unroute(`**${path}`);
  const { revision, settings: saved } = await status(page);
  expect(saved.permissions.api).toBe(false);
  const changed = await page.request.put(path, { headers: { Origin: new URL(page.url()).origin },
    data: { revision, settings: { ...saved, permissions: { ...saved.permissions, edit: false } } } });
  expect(changed.ok()).toBe(true);
  await navigateWorkspace(page, 'Settings');
  await operator.getByText('Agent permissions').click();
  await expect(generation).toBeChecked();
  const retried = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === 'PUT');
  await operator.getByRole('button', { name: 'Retry' }).click();
  expect((await retried).ok()).toBe(true);
  await expect(operator.getByRole('alert')).toHaveCount(0);
  await expect(operator.getByLabel('Create and edit content')).not.toBeChecked();
  expect((await status(page)).settings.permissions).toEqual({ ...standardOperatorPermissions, edit: false, api: true });
});

test('localizes desktop setup and keeps controls accessible at narrow widths in all themes', async ({ page }, testInfo) => {
  const operator = await settings(page);
  await operator.getByLabel('Enable ChatGPT access').check();
  await operator.getByText('Manual setup', { exact: true }).click();
  await operator.getByText('Agent permissions').click();
  await operator.getByText('Recent agent activity').click();
  const appearance = '/api/application/appearance';
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 970 });
    if (width === 390) {
      await page.getByRole('combobox', { name: 'Interface language' }).click();
      await page.getByRole('option', { name: 'Русский', exact: true }).click();
      await expect(operator.getByLabel('Разрешить агенту выполнять запросы к API')).not.toBeChecked();
      await expect(operator.getByRole('link', { name: 'Подключить к ChatGPT' })).toBeVisible();
    }
    for (const theme of themeSchema.options) {
      const current = appearanceStatusSchema.parse(await page.request.get(appearance).then(response => response.json()));
      expect((await page.request.put(appearance, { headers: { Origin: new URL(page.url()).origin },
        data: { revision: current.revision, settings: { ...current.settings, theme } } })).ok()).toBe(true);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await page.locator('.settings-panel').evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
      const permissions = operator.getByRole('group', { name: width === 390 ? 'Права агента' : 'Agent permissions', exact: true });
      for (const [part, anchor] of Object.entries({ setup: operator.getByRole('heading'), permissions, manual: operator.getByRole('textbox').first() })) {
        await anchor.evaluate(node => node.scrollIntoView({ block: 'start' }));
        await expect(anchor).toBeInViewport();
        await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`operator-${theme}-${width}-${part}.png`) });
      }
    }
  }
  for (const width of [549, 548, 389, 388, 357, 320]) {
    await page.setViewportSize({ width, height: 920 });
    expect(await page.locator('.settings-panel').evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
    const permissions = operator.getByRole('group', { name: 'Права агента', exact: true });
    await permissions.getByRole('button', { name: 'Стандартные', exact: true }).focus();
    await expect(permissions.getByRole('button', { name: 'Стандартные', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`operator-breakpoint-${width}.png`) });
  }
});
