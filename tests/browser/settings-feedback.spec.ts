import { expect, type Locator, type Page } from '@playwright/test';
import { test } from './isolated-app';
import { navigateWorkspace } from './workspace-navigation';
import { appearanceStatusSchema } from '../../src/shared/appearance';
import { chatBehaviorStatusSchema } from '../../src/shared/chat-behavior';
import { operatorStatusSchema } from '../../src/shared/operator';

async function open(page: Page, width = 390, height = 690) {
  await page.setViewportSize({ width, height });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await navigateWorkspace(page, 'Settings');
  return page.getByRole('navigation', { name: 'Settings categories' });
}

async function interrupt(page: Page, path: string) {
  await page.route('**' + path, route => route.request().method() === 'PUT'
    ? route.abort('connectionreset') : route.continue());
  return () => page.unroute('**' + path);
}

async function expectLocalError(control: Locator, alert: Locator) {
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(control).toBeInViewport({ ratio: 1 });
  const field = (await control.boundingBox())!;
  const message = (await alert.boundingBox())!;
  expect(message.y).toBeGreaterThanOrEqual(field.y);
  expect(message.y - (field.y + field.height)).toBeLessThan(58);
  await expect(alert.getByRole('button', { name: 'Retry' })).toBeEnabled();
}

test('keeps failed changes next to the input target and recovers the draft from Settings navigation', async ({ page }) => {
  const nav = await open(page, 390, 560);
  const path = '/api/application/chat-behavior';
  const read = async () => chatBehaviorStatusSchema.parse(await page.request.get(path).then(response => response.json()));
  const restore = await interrupt(page, path);
  const control = page.getByRole('checkbox', { name: 'Allow input size to overshoot target' });
  const alert = page.getByRole('region', { name: 'Chat behavior' }).getByRole('alert');
  const threshold = page.getByLabel('Overshoot threshold (tokens)');
  const getStyle = () => threshold.evaluate(input => {
    const style = getComputedStyle(input);
    return [style.backgroundColor, style.borderColor, style.color];
  });
  const enabled = await getStyle();
  await control.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await control.uncheck();
  await expectLocalError(control, alert);
  await expect(threshold).toBeDisabled();
  expect(await getStyle()).not.toEqual(enabled);
  expect((await read()).settings.allowInputOvershoot).toBe(true);
  await navigateWorkspace(page, 'Libraries');
  await navigateWorkspace(page, 'Settings');
  const category = nav.getByRole('button', { name: 'Chats & presets' });
  await expect(category).toHaveAccessibleDescription(/Couldn’t apply settings/);
  await category.click();
  await expectLocalError(control, alert);
  await expect(control).not.toBeChecked();
  await restore();
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(alert).toHaveCount(0);
  await expect.poll(async () => (await read()).settings.allowInputOvershoot).toBe(false);
  await expect(category).toHaveAccessibleDescription('');
});

test('separates a malformed token count from an actual upper bound and keeps the input editable', async ({ page }) => {
  await open(page, 320, 570);
  const field = page.getByLabel('Overshoot threshold (tokens)');
  for (const input of ['1,5', 'two', '-1', '9007199254740992']) {
    await field.fill(input);
    await field.blur();
    await expect(field).toHaveValue(input);
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAccessibleDescription(input.startsWith('9') ? /9,007,199,254,740,991/ : /whole number of tokens.*0/i);
    if (!input.startsWith('9')) await expect(field).not.toHaveAccessibleDescription(/9,007/);
  }
  await field.fill('0');
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
  await expect.poll(async () => chatBehaviorStatusSchema.parse(await page.request.get('/api/application/chat-behavior')
    .then(response => response.json())).settings.maximumOvershootTokens).toBe(0);
});

test('preserves the permission being edited when the last permission and then a preset fail', async ({ page }) => {
  await open(page);
  const path = '/api/application/operator';
  const read = async () => operatorStatusSchema.parse(await page.request.get(path).then(response => response.json()));
  const saved = await read();
  await interrupt(page, path);
  const operator = page.getByRole('region', { name: 'ChatGPT', exact: true });
  await operator.getByText('Agent permissions').click();
  const wipe = operator.getByLabel(/Wipe all application data/);
  await wipe.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await wipe.check();
  const alert = operator.getByRole('alert');
  await expectLocalError(wipe, alert);
  await expect(wipe).toBeFocused();
  const preset = operator.getByRole('button', { name: 'Read only', exact: true });
  await preset.click();
  await expect(preset).toHaveAttribute('aria-pressed', 'true');
  await expect(preset).toBeInViewport();
  await expect(alert).toBeInViewport();
  await expect(alert).toContainText(/Agent permissions/);
  expect((await read()).settings).toEqual(saved.settings);
});

test('retries an instant color change in the picker and after reopening without losing the chosen value', async ({ page }) => {
  await open(page, 844, 390);
  const path = '/api/application/appearance';
  const restore = await interrupt(page, path);
  const button = page.getByRole('button', { name: 'Default character speech color' });
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Choose color' });
  await expect(dialog.getByRole('slider').first()).toBeInViewport();
  const hex = dialog.getByRole('textbox', { name: 'Hex color' });
  await hex.fill('#FF6600');
  await expect(dialog.getByRole('alert')).toBeInViewport();
  await expect(dialog.getByRole('button', { name: 'Retry' })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(button).toContainText('#FF6600');
  await expect(page.getByRole('alert').getByRole('button', { name: 'Retry' })).toBeVisible();
  await button.click();
  await expect(hex).toHaveValue(/#?ff6600/i);
  await restore();
  await dialog.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(async () => appearanceStatusSchema.parse(await page.request.get(path)
    .then(response => response.json())).settings.characterSpeechColor).toBe('#ff6600');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('recovers a custom LAN port near the field with its network settings reopened', async ({ page }) => {
  const nav = await open(page, 320, 540);
  const path = '/api/application/lan';
  const network = page.getByText('Network settings', { exact: true });
  await network.click();
  const automatic = page.getByLabel('Select network automatically');
  const manual = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === 'PUT');
  await automatic.uncheck();
  expect((await manual).ok()).toBe(true);
  const restore = await interrupt(page, path);
  const port = page.getByLabel('LAN port', { exact: true });
  await port.fill('4168');
  const alert = page.getByRole('alert');
  await expectLocalError(port, alert);
  await network.click();
  await nav.getByRole('button', { name: 'Interface', exact: true }).click();
  await nav.getByRole('button', { name: 'Access', exact: true }).click();
  await expectLocalError(port, alert);
  await expect(port).toHaveValue('4168');
  await restore();
  const retry = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === 'PUT');
  await alert.getByRole('button', { name: 'Retry' }).click();
  expect((await retry).ok()).toBe(true);
  await expect(alert).toHaveCount(0);
});
