import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { seedTranscript } from '../support/transcript-fixture';

test('a completed library deadline cannot abort the first story transfer', async ({ browserApp, page }) => {
  const { store } = browserApp;
  const reply = 'The guide returns. '.repeat(200);
  seedTranscript(store, store.chatHeader().revision, 'main', [{ user: 'Who is there?', assistant: reply, complete: true }]);
  // Hold the observer so a second refresh cannot mask a failed initial load.
  await page.route('**/api/events', () => {});
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const first = new AbortController();
    let captured = false;
    AbortSignal.timeout = ms => {
      if (ms !== 15_000 || captured) return timeout(ms);
      captured = true;
      return first.signal;
    };
    document.addEventListener('expire-library', () => first.abort(new DOMException('Deadline reached', 'TimeoutError')));
  });
  const story = page.waitForRequest('**/api/chats/main/story?*');
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/api/chats/main/story?*', async route => { await gate; await route.continue(); });
  await page.goto('/');
  await story;
  await page.evaluate(() => document.dispatchEvent(new Event('expire-library')));
  resume();
  await expect(page.getByText('Who is there?', { exact: true })).toBeVisible();
  await expect(page.getByText('Loading timed out.')).toHaveCount(0);
});

test('Story and Chats use only the index and a stalled category cannot block another editor', async ({ browserApp, page }, testInfo) => {
  const { store, url } = browserApp;
  store.saveLibrary(store.libraryRevision(), 'characters', {
    name: 'Sentry', description: 'Keeps watch.', personality: '', scenario: '', first_mes: '', mes_example: '',
  });
  const views: (string | null)[] = [];
  page.on('request', request => {
    const target = new URL(request.url());
    if (target.pathname === '/api/library') views.push(target.searchParams.get('view'));
  });
  await page.goto('/');
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  await navigateWorkspace(page, 'Libraries');
  await expect(page.getByRole('button', { name: 'A new story', exact: true })).toBeVisible();
  expect([...new Set(views)]).toEqual(['index']);

  await page.route('**/api/library?view=prompts*', () => {});
  for (const theme of themeSchema.options) {
    const current = appearanceStatusSchema.parse(await (await page.request.get('/api/application/appearance')).json());
    await page.request.put('/api/application/appearance', { headers: { Origin: url }, data: {
      revision: current.revision, settings: { ...current.settings, theme },
    } });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const stalled = page.waitForRequest('**/api/library?view=prompts*');
    await selectLibraryCategory(page, 'Prompts');
    await stalled;
    const loading = page.getByRole('status').filter({ hasText: 'Loading records' });
    await expect(loading).toBeVisible();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(loading).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(theme + '-' + width + '.png') });
    }
    await selectLibraryCategory(page, 'Characters');
    await expect(page.getByRole('heading', { name: 'Sentry', exact: true })).toBeVisible();
  }
  await page.getByRole('heading', { name: 'Sentry', exact: true }).click({ timeout: 5000 });
  await expect(page.getByLabel('Character description')).toHaveValue('Keeps watch.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a fresh browser can reach All chats before loading participant descriptions', async ({ browserApp, page }, testInfo) => {
  const { store, url } = browserApp;
  for (const [name, description] of [['Sentry', 'Keeps watch.'], ['Sailor', 'Stands at the helm.']]) {
    store.saveLibrary(store.libraryRevision(), 'characters', { name, description, personality: '', scenario: '', first_mes: '', mes_example: '' });
  }
  await page.addInitScript(() => localStorage.removeItem('roleplay-chat'));
  const headers = { Origin: url };
  await page.request.post('/api/session', { headers, data: {} });
  const dialog = page.getByRole('dialog', { name: 'Select character' });
  const close = dialog.getByRole('button', { name: 'Close', exact: true });
  const geometry = () => Promise.all([dialog.boundingBox(), close.boundingBox()]);
  for (const theme of themeSchema.options) {
    const current = appearanceStatusSchema.parse(await (await page.request.get('/api/application/appearance')).json());
    await page.request.put('/api/application/appearance', { headers, data: {
      revision: current.revision, settings: { ...current.settings, theme },
    } });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      let resume!: () => void;
      const gate = new Promise<void>(resolve => { resume = resolve; });
      const path = '**/api/library?view=participants*';
      await page.route(path, async route => { await gate; await route.continue(); }, { times: 1 });
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const allChats = page.getByRole('button', { name: 'All chats', exact: true });
      await expect(allChats).toBeVisible();
      const request = page.waitForRequest(path);
      await page.getByRole('button', { name: 'Character', exact: true }).click();
      await request;
      await dialog.getByRole('searchbox').fill('helm');
      await expect(dialog.getByRole('status')).toHaveText('Loading records…');
      const before = await geometry();
      await dialog.screenshot({ path: testInfo.outputPath('picker-' + theme + '-' + width + '.png') });
      resume();
      await expect(dialog.getByRole('button', { name: 'Sailor', exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Sentry', exact: true })).toHaveCount(0);
      expect(await geometry()).toEqual(before);
      await close.click();
    }
  }
});
