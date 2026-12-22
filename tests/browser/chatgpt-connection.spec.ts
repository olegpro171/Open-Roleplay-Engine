import { expect, type Page } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { chatGPTEndpoint, type ChatGPTAccounts } from '../../src/shared/chatgpt';
import { message } from '../../src/shared/localization';
import type { LibrarySnapshot } from '../../src/shared/library';
import { test } from './isolated-app';
import { openLibraryActions, selectLibraryCategory } from './library-card-helpers';
import { navigateWorkspace } from './workspace-navigation';

const account = { id: 'a46cf484-e838-4034-9427-3c26cda2d08b', label: 'story@example.org', signedIn: true };
const another = { id: '05e554be-913f-453c-b50b-81926e3df8d6', label: 'other@example.org', signedIn: true };
const attemptId = '778c04bd-fb62-4bb0-aac0-e5cf16d23f93';
const library = async (page: Page): Promise<LibrarySnapshot> => page.request.get('/api/library').then(res => res.json());

async function choose(page: Page, label: string, choice: string) {
  await page.getByRole('combobox', { name: label }).click();
  await page.getByRole('option', { name: choice, exact: true }).click();
}

async function editor(page: Page) {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Connections');
  await page.getByRole('button', { name: 'New Connection', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Novel');
  await page.getByLabel('API key', { exact: true }).fill('synthetic-key');
  await choose(page, 'Connection type', 'ChatGPT');
}

test('authorizes one account, scopes discovery, tests and saves a native Connection without an API key or output limit', async ({ page, context, browserApp }, testInfo) => {
  test.setTimeout(60_000);
  let status: ChatGPTAccounts = { accounts: [], state: 'idle' };
  await context.route('https://auth.openai.com/**', route => route.fulfill({ body: 'Mock sign-in' }));
  await page.route('**/api/chatgpt/accounts', route => route.fulfill({ json: status }));
  await page.route('**/api/chatgpt/start', route => {
    expect(route.request().postDataJSON()).toEqual({});
    status = { accounts: [], state: 'pending', attemptId };
    return route.fulfill({ json: { attemptId, url: 'https://auth.openai.com/api/accounts/authorize' } });
  });
  await page.route('**/api/chatgpt/sign-out', route => {
    expect(route.request().postDataJSON()).toEqual({ accountId: account.id });
    status = { accounts: [{ ...account, signedIn: false }, another], state: 'idle' };
    return route.fulfill({ json: { ok: true } });
  });
  const discoveries: string[] = [];
  let expired = false;
  await page.route('**/api/models', route => {
    const body = route.request().postDataJSON();
    expect(body.endpoint).toBe(chatGPTEndpoint);
    expect(body).not.toHaveProperty('apiKey');
    discoveries.push(body.chatgptAccountId);
    if (expired) {
      status = { accounts: [{ ...another, signedIn: false }], state: 'idle' };
      return route.fulfill({ status: 409, json: { localized: message('chatgpt.sign_in_required') } });
    }
    return route.fulfill({ json: { models: [{ id: 'model-' + discoveries.length, displayName: 'Available model', contextWindow: 64000 }] } });
  });
  await page.route('**/api/connections/diagnose', route => {
    const body = route.request().postDataJSON();
    expect(body).not.toHaveProperty('apiKey');
    expect(body.connection).toMatchObject({ chatgptAccountId: account.id, model: 'model-1', customParameters: { reasoning_effort: 'high' } });
    return route.fulfill({ json: { message: 'Mock success', response: 'Hello', request: {
      chatgptAccountId: account.id, body: { model: body.connection.model, messages: [{ role: 'system', content: 'Test' }] },
    } } });
  });
  await editor(page);
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const signIn = page.getByRole('button', { name: 'Continue with ChatGPT' });
  const model = page.getByRole('button', { name: 'Model identifier' });
  const usage = page.getByText(/Requests through this Connection/);
  await expect(usage).toBeVisible();
  await expect(model).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(page.getByLabel('Reserved output tokens')).toHaveCount(0);
  await expect(page.getByLabel('API key', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('API base URL')).toHaveCount(0);
  await choose(page, 'Connection type', 'OpenAI-compatible API');
  await expect(page.getByLabel('API key', { exact: true })).toHaveValue('synthetic-key');
  await choose(page, 'Connection type', 'ChatGPT');
  const popup = page.waitForEvent('popup');
  await signIn.click();
  await expect(await popup).toHaveURL('https://auth.openai.com/api/accounts/authorize');
  await expect(page.getByRole('link', { name: 'Finish signing in to ChatGPT' })).toBeVisible();
  status = { accounts: [account, another], state: 'complete', attemptId, accountId: account.id };
  const picker = page.getByRole('combobox', { name: 'ChatGPT account' });
  await expect(picker).toContainText(account.label);
  await expect(usage).toHaveCount(0);
  await model.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Enter ID manually' })).toHaveCount(0);
  await dialog.getByRole('searchbox').fill('Available');
  await expect(dialog.getByRole('button', { name: 'Available model' })).toContainText('model-1');
  await dialog.getByRole('button', { name: 'Available model' }).click();
  await expect(page.getByLabel('Model context window')).toHaveValue('64000');
  await page.getByRole('tab', { name: 'Request parameters' }).click();
  await expect(page.getByLabel('Temperature')).toHaveCount(0);
  await choose(page, 'Reasoning effort', 'high');
  await page.getByRole('tab', { name: 'Connection settings' }).click();
  await page.getByRole('button', { name: 'Send test message' }).click();
  await expect(page.getByText('Mock success')).toBeVisible();
  await expect(page.locator('.connection-tools pre')).toContainText('"role": "developer"');
  await expect(page.locator('.connection-tools pre')).not.toContainText('max_tokens');
  await expect(page.locator('.connection-tools pre')).not.toContainText('synthetic-key');

  for (const theme of themeSchema.options) {
    const path = '/api/application/appearance';
    const current = appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
    const saved = await page.request.put(path, { headers: { Origin: browserApp.url }, data: { revision: current.revision, settings: { ...current.settings, theme } } });
    expect(saved.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await picker.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await expect(picker).toBeInViewport();
      const manage = page.getByRole('link', { name: 'Manage usage' });
      await expect(manage).toHaveAttribute('href', 'https://chatgpt.com/settings/usage');
      await expect(manage).toBeInViewport();
      expect(await page.locator('.connection-provider-fields').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`chatgpt-${theme}-${width}.png`), animations: 'disabled' });
    }
  }

  await save.click();
  const card = page.getByRole('article').filter({ hasText: 'Novel' });
  await expect(card).toBeVisible();
  const expected = { chatgptAccountId: account.id, model: 'model-1', contextWindow: 64000, hasApiKey: false, customParameters: { reasoning_effort: 'high' } };
  expect((await library(page)).connections.find(connection => connection.name === 'Novel')).toMatchObject(expected);
  await (await openLibraryActions(page, card)).getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  await expect(card).toHaveCount(2);
  expect((await library(page)).connections.filter(connection => connection.name.includes('Novel'))).toMatchObject([expected, expected]);
  await card.first().getByRole('heading').getByRole('button').click();
  await expect(picker).toContainText(account.label);
  await page.getByRole('button', { name: 'Sign out of ChatGPT' }).click();
  await expect(model).toBeDisabled();
  await expect(signIn).toBeVisible();
  await expect(usage).toHaveCount(0);
  await choose(page, 'ChatGPT account', another.label);
  await expect(model).not.toContainText('model-1');
  await model.click();
  await dialog.getByRole('button', { name: 'Available model' }).click();
  await expect(model).toContainText('model-2');
  expect(discoveries).toEqual([account.id, another.id]);
  expired = true;
  await model.click();
  await dialog.getByRole('button', { name: 'Refresh list' }).click();
  await expect(signIn).toBeVisible();
  await expect(model).toBeDisabled();
});

test('cancels a pending login and ignores a completion belonging to another tab', async ({ page }) => {
  let status: ChatGPTAccounts = { accounts: [], state: 'idle' };
  await page.addInitScript(() => { window.open = () => null; });
  await page.route('**/api/chatgpt/accounts', route => route.fulfill({ json: status }));
  await page.route('**/api/chatgpt/start', route => {
    status = { accounts: [], state: 'pending', attemptId };
    return route.fulfill({ json: { attemptId, url: 'https://auth.openai.com/api/accounts/authorize' } });
  });
  await page.route('**/api/chatgpt/cancel', route => {
    expect(route.request().postDataJSON()).toEqual({ attemptId });
    status = { accounts: [], state: 'idle' };
    return route.fulfill({ json: { ok: true } });
  });
  await editor(page);
  const signIn = page.getByRole('button', { name: 'Continue with ChatGPT' });
  await signIn.click();
  await expect(page.getByRole('link', { name: 'Finish signing in to ChatGPT' })).toHaveAttribute('href', 'https://auth.openai.com/api/accounts/authorize');
  await page.getByRole('button', { name: 'Cancel sign-in' }).click();
  await signIn.click();
  await expect(page.getByRole('button', { name: 'Cancel sign-in' })).toBeVisible();
  status = { accounts: [another], state: 'complete', accountId: another.id, attemptId: 'different' };
  await expect(page.getByRole('alert')).toContainText('Could not complete ChatGPT authorization');
  await expect(page.getByRole('button', { name: 'Model identifier' })).toBeDisabled();
});

test('keeps an incompatible effort visible until corrected and remembers the selected catalog limits', async ({ page, browserApp }, testInfo) => {
  test.setTimeout(60_000);
  await page.route('**/api/chatgpt/accounts', route => route.fulfill({ json: { accounts: [account], state: 'idle' } }));
  await page.route('**/api/models', route => route.fulfill({ json: { models: [
    { id: 'flexible' }, { id: 'gpt-6.2-sol' }, { id: 'restricted', reasoningEfforts: ['medium', 'high'] },
  ] } }));
  await editor(page);
  const model = page.getByRole('button', { name: 'Model identifier' });
  const parameters = page.getByRole('tab', { name: 'Request parameters' });
  const settings = page.getByRole('tab', { name: 'Connection settings' });
  const effort = page.getByRole('combobox', { name: 'Reasoning effort' });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await model.click();
  await page.getByRole('button', { name: 'flexible' }).click();
  await parameters.click();
  await choose(page, 'Reasoning effort', 'none');
  await settings.click();
  await model.click();
  await page.getByRole('button', { name: 'gpt-6.2-sol' }).click();
  await save.click();
  await expect(effort).toBeFocused();
  await expect(effort).toContainText('none');
  await expect(page.getByText(/does not support the selected reasoning effort/)).toBeVisible();
  expect((await library(page)).connections.some(item => item.name === 'Novel')).toBe(false);
  for (const theme of themeSchema.options) {
    const path = '/api/application/appearance';
    const current = appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
    expect((await page.request.put(path, { headers: { Origin: browserApp.url }, data: {
      revision: current.revision, settings: { ...current.settings, theme },
    } })).ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await effort.click();
      await expect(page.getByRole('option', { name: 'none', exact: true })).toBeDisabled();
      await expect(page.getByRole('option', { name: 'minimal', exact: true })).toHaveCount(0);
      await expect(page.getByRole('option', { name: 'low', exact: true })).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`effort-${theme}-${width}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
    }
  }
  await choose(page, 'Reasoning effort', 'high');
  await settings.click();
  await model.click();
  await page.getByRole('button', { name: 'restricted', exact: true }).click();
  await save.click();
  const card = page.getByRole('article').filter({ hasText: 'Novel' });
  await card.getByRole('heading').getByRole('button').click();
  await parameters.click();
  await effort.click();
  await expect(page.getByRole('option')).toHaveText(['Provider default', 'medium', 'high']);
  await page.getByRole('option', { name: 'Provider default' }).click();
  await save.click();
  await expect(card).toBeVisible();
  expect((await library(page)).connections.find(item => item.name === 'Novel')?.customParameters).toEqual({});
});
