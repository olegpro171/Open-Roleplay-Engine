import { navigateWorkspace } from './workspace-navigation';
import { openChatTool } from './chat-tools';
import { test, expect } from '@playwright/test';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ChatSnapshot } from '../../src/shared/contracts';
import type { LibrarySnapshot } from '../../src/shared/library';
import { defaultContextPreset } from '../../src/shared/context';
import { createCompactPrompt } from './compact-prompt';
import { startBrowserApp } from '../support/browser-app';

test('a running browser fixture can still open the app after its source build is cleared', async ({ page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'ore-browser-rebuild-'));
  const clientDirectory = join(directory, 'client');
  try {
    await cp(resolve('dist/client'), clientDirectory, { recursive: true });
    const app = await startBrowserApp(0, { clientDirectory });
    try {
      expect((await page.request.get(`${app.url}/api/session`)).ok()).toBe(true);
      // Vite clears its output directory at the start of a rebuild.
      await rm(clientDirectory, { recursive: true });
      await page.goto(app.url);
      await expect(page.getByLabel('Owner password')).toBeVisible();
    } finally {
      // Release browser and API connections before waiting for the server to drain.
      try { await page.context().close(); }
      finally { await app.close(); }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('keeps chat and memory budget panels mounted during debounced and delayed refreshes', async ({ page, request }) => {
  const session = await request.get('/api/session').then(response => response.json());
  const { endpoint } = await request.get('/__test/endpoint').then(response => response.json());
  await request.post('/__test/mode', { data: { mode: 'normal' } });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Libraries', exact: true })).toBeVisible();
  const libraries = () => page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const command = async (url: string, data: unknown, method = 'POST') => {
    const response = await page.request.fetch(url, { method, headers: { Origin: 'http://127.0.0.1:4173' }, data });
    expect(response.ok(), await response.text()).toBe(true); return response.json();
  };
  const { id: connectionId } = await command('/api/library', { revision: (await libraries()).revision, kind: 'connections', data: { name: 'Stable UI model', endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} } });
  const { id: contextId } = await command('/api/library', { revision: (await libraries()).revision, kind: 'contexts', data: { ...defaultContextPreset, name: 'Stable UI memory', connectionId, minTail: 2, batchSize: 2, retainedPerLevel: 1, promotionGroup: 2 } });
  const promptId = await createCompactPrompt(page);
  const { id: chatId } = await command('/api/chats', { title: 'Stable budget proof', targetInputTokens: 20_000, memoryMode: 'target', connectionId, promptId, characterId: null, personaId: null, contextPresetId: contextId });
  await command(`/api/__test/transcripts/${chatId}`, { revision: 0, turns: Array.from({ length: 8 }, () => ({ user: 'Mira offers Leon her brass key. '.repeat(12), assistant: 'Leon promises to avoid the cellar. '.repeat(12), complete: true })) }, 'PUT');
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Stable budget proof', exact: true }) }).click();
  const context = page.locator('.context-dropdown');
  await context.locator('summary').click();
  await expect(context.locator('.allocation-legend')).toBeVisible();
  const meter = await page.locator('.chat-details dl').getByRole('meter').elementHandle();
  const estimate = page.locator('.chat-details .sidebar-request dd');
  const originalEstimate = await estimate.textContent();
  let releasePreview!: () => void;
  const previewGate = new Promise<void>(resolve => { releasePreview = resolve; });
  let holdPreview = true;
  const previews: string[] = [], completed: string[] = [];
  await page.route(`**/api/chats/${chatId}/preview`, async route => {
    const hold = holdPreview, text = route.request().postDataJSON().text as string;
    previews.push(text);
    const response = await route.fetch();
    if (hold) await previewGate;
    await route.fulfill({ response }); completed.push(text);
  });
  const input = page.getByLabel('Your next turn');
  await input.fill('Mira');
  await page.waitForTimeout(600);
  expect(previews).toEqual([]);
  await input.pressSequentially(' waits', { delay: 60 });
  await page.waitForTimeout(600);
  expect(previews).toEqual([]);
  expect(await meter!.evaluate(node => node.isConnected)).toBe(true);
  await expect(estimate).toHaveText(originalEstimate!);
  await expect.poll(() => previews).toEqual(['Mira waits']);
  await expect(context.locator('.allocation-legend')).toBeVisible();
  await expect(page.getByText('Counting current input…', { exact: true })).toHaveCount(0);
  holdPreview = false;
  await input.fill('Mira waits by the cellar door.');
  await expect.poll(() => completed).toContain('Mira waits by the cellar door.');
  await expect(estimate).not.toHaveText(originalEstimate!);
  const latestEstimate = await estimate.textContent();
  releasePreview();
  await expect.poll(() => completed).toContain('Mira waits');
  await expect(estimate).toHaveText(latestEstimate!);
  expect(await meter!.evaluate(node => node.isConnected)).toBe(true);
  await expect(context).toHaveAttribute('open', '');

  await page.getByRole('button', { name: 'Story', exact: true }).click();
  await openChatTool(page, 'Inspect memory');
  const budget = page.locator('.memory-panel .budget');
  await expect(budget.locator('strong')).toContainText('/ 20,000');
  const budgetNode = await budget.elementHandle();
  const oldBudget = await budget.locator('strong').textContent();
  let releasePlan!: () => void;
  let planGate = new Promise<void>(resolve => { releasePlan = resolve; });
  let planRequests = 0;
  await page.route(`**/api/chats/${chatId}/context/plan`, async route => {
    const gate = planGate; planRequests++;
    const response = await route.fetch();
    await gate; await route.fulfill({ response });
  });
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await page.getByLabel('Input target', { exact: true }).fill('700');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('tab', { name: 'Current memory', exact: true }).click();
  await expect.poll(() => planRequests).toBeGreaterThan(0);
  await expect(budget.locator('strong')).toHaveText(oldBudget!);
  expect(await budgetNode!.evaluate(node => node.isConnected)).toBe(true);
  await expect(page.getByText('Counting current input…', { exact: true })).toHaveCount(0);
  releasePlan();
  await expect(budget.locator('strong')).toContainText('/ 700');
  await expect(page.getByRole('button', { name: 'Prepare chat', exact: true })).toBeEnabled();
  const beforePrepare = await budget.locator('strong').textContent(), previousRequests = planRequests;
  planGate = new Promise<void>(resolve => { releasePlan = resolve; });
  await page.getByRole('button', { name: 'Prepare chat', exact: true }).click();
  await expect.poll(() => planRequests).toBeGreaterThan(previousRequests);
  await expect(budget.locator('strong')).toHaveText(beforePrepare!);
  expect(await budgetNode!.evaluate(node => node.isConnected)).toBe(true);
  await expect(page.getByText('Counting current input…', { exact: true })).toHaveCount(0);
  releasePlan();
  await expect(page.getByTestId('memory-status')).toContainText('Current input fits.');
  await expect(budget.locator('strong')).not.toHaveText(beforePrepare!);
  const snapshot = await page.request.get(`/api/chats/${chatId}`).then(response => response.json() as Promise<ChatSnapshot>);
  expect(snapshot.context.archivedTurnIds.length).toBeGreaterThan(0);
});

for (const width of [1280, 801, 800, 390, 320]) test(`automatically clears the server warning after initial and active-session outages at ${width}px`, async ({ page, request }) => {
  await page.setViewportSize({ width, height: 700 });
  const session = await request.get('/api/session').then(response => response.json());
  const warning = 'Cannot reach the server. Check that it is running.';
  const popup = page.getByRole('dialog', { name: 'Warning', exact: true });
  await page.route('**/api/session', route => route.abort('failed'));
  await page.goto('/');
  await expect(popup).toContainText(warning);
  await page.unroute('**/api/session');
  await expect(popup).toHaveCount(0);
  await expect(page.getByLabel('Owner password')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  await navigateWorkspace(page, 'Settings');
  await page.context().setOffline(true);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(popup).toContainText(warning);
  await expect(popup).toBeInViewport();
  await expect(popup.getByRole('heading')).toBeFocused();
  await expect(popup.getByRole('button', { name: 'Dismiss', exact: true })).toBeInViewport();
  expect(await popup.evaluate(dialog => dialog.matches(':modal'))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath(`server-warning-${width}.png`) });
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/session') && response.ok()),
    page.context().setOffline(false),
  ]);
  await expect(popup).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByRole('banner').getByRole('status')).toHaveCount(0);
});
