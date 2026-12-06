import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { defaultContextPreset } from '../../src/shared/context';
import { compactPrompt } from '../support/compact-prompt';
import { seedTranscript } from '../support/transcript-fixture';
import { test } from './isolated-app';

test('dismissing an interrupted swipe survives reload and reopening, and a new interruption is shown', async ({ page, context, browserApp }) => {
  const { store } = browserApp;
  store.saveLibrary(store.libraryRevision(), 'prompts', compactPrompt, 'default');
  const contextPresetId = store.saveLibrary(store.libraryRevision(), 'contexts', defaultContextPreset);
  const initial = store.snapshot();
  store.saveSettings(initial.revision, {
    name: 'Story', model: 'story', endpoint: 'http://localhost/v1', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {},
  }, { ...initial.settings, contextPresetId });
  seedTranscript(store, store.snapshot().revision, 'main', [{ user: 'I open the door.', assistant: 'The lantern flickers.', complete: true }]);
  const interrupt = () => {
    const { revision, turns } = store.snapshot();
    store.beginRegeneration(revision, randomUUID(), turns[0].id, 'main');
    store.recoverInterrupted();
  };
  interrupt();
  store.contexts.begin('main', store.snapshot().revision, randomUUID(), 'prepare');
  store.recoverInterrupted();
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  const message = 'The server stopped during generation of the last swipe.';
  const warning = page.getByRole('status').filter({ hasText: message });
  const preparation = page.getByRole('status').filter({ hasText: 'The server stopped during preparation.' });
  await warning.getByRole('button', { name: 'Dismiss' }).click();
  await page.reload();
  await expect(page.getByText('The lantern flickers.', { exact: true })).toBeVisible();
  await expect(preparation).toBeVisible();
  await expect(warning).toHaveCount(0);
  await preparation.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByRole('button', { name: 'Composer actions' })).not.toHaveAccessibleDescription('Show composer notices');
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto('/');
  await expect(reopened.getByText('The lantern flickers.', { exact: true })).toBeVisible();
  const next = reopened.getByRole('status').filter({ hasText: message });
  await expect(next).toHaveCount(0);
  await expect(reopened.getByText('The server stopped during preparation.', { exact: true })).toHaveCount(0);
  interrupt();
  await reopened.reload();
  await expect(next).toBeVisible();
  await expect(reopened.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();
  // This tab still displays the second attempt while a fresh tab sees the third.
  await reopened.route('**/api/chats/main/story*', () => {});
  interrupt();
  const fresh = await context.newPage();
  await fresh.goto('/');
  const newest = fresh.getByRole('status').filter({ hasText: message });
  await newest.getByRole('button', { name: 'Dismiss' }).click();
  await next.getByRole('button', { name: 'Dismiss' }).click();
  await fresh.reload();
  await expect(fresh.getByText('The lantern flickers.', { exact: true })).toBeVisible();
  await expect(newest).toHaveCount(0);
  expect(await reopened.request.get('/__test/requests').then(r => r.json())).toEqual([]);
});

test('a collapsed Continue warning follows its cause through typing, reload and repair', async ({ page, browserApp }) => {
  const { store } = browserApp;
  const setMessages = (enabled: boolean) => store.saveLibrary(store.libraryRevision(), 'prompts', {
    ...compactPrompt,
    blocks: compactPrompt.blocks.map(block => block.kind === 'marker' && block.marker === 'messages' ? { ...block, enabled } : block),
  }, 'default');
  setMessages(false);
  seedTranscript(store, store.snapshot().revision, 'main', [{ user: 'I wait.', assistant: 'The rain stops.', complete: true }]);
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  const warning = page.getByRole('status').filter({ hasText: 'Enable the Messages marker' });
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const more = page.getByRole('button', { name: 'Composer actions' });
  await warning.getByRole('button', { name: 'Dismiss' }).click();
  await composer.fill('A possible next turn.');
  await expect(more).not.toHaveAccessibleDescription('Show composer notices');
  await composer.fill('');
  await expect(more).toHaveAccessibleDescription('Show composer notices');
  await page.reload();
  await expect(more).toHaveAccessibleDescription('Show composer notices');
  await expect(warning).toHaveCount(0);
  setMessages(true);
  await page.reload();
  await expect(composer).toBeVisible();
  await expect(more).not.toHaveAccessibleDescription('Show composer notices');
  setMessages(false);
  await page.reload();
  await expect(warning).toBeVisible();
});

test('dismissing a guidance update reaches another client and survives reopening the branch', async ({ page, browser, browserApp }) => {
  const { store, url } = browserApp;
  const note = store.authorNote('main');
  store.saveAuthorNote('main', { ...note, settings: { ...note.settings, automaticGuidanceEnabled: true } });
  seedTranscript(store, store.snapshot().revision, 'main', [{ user: 'I wait.', assistant: 'The rain stops.', complete: true }]);
  const turn = store.readTurns('main')[0].id;
  function update(text: string, guide: string) {
    const id = randomUUID();
    store.guidance.editTurn('main', turn, 'assistant', { revision: store.snapshot().revision, requestId: id, text });
    store.guidance.finish('main', id, 'succeeded', guide);
    return id;
  }
  update('Rain stops.', 'Prefer short sentences.');
  const observer = await browser.newContext({ baseURL: url, viewport: { width: 390, height: 844 } });
  try {
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    const other = await observer.newPage();
    await other.goto('/');
    await other.getByLabel('Owner password').fill('browser-synthetic-password');
    await other.getByRole('button', { name: 'Sign in', exact: true }).click();

    const updateNotice = (client: typeof page) => client.getByRole('status').filter({ hasText: 'Automatic guidance updated' });
    await expect(updateNotice(other)).toBeVisible();
    await page.route('**/guidance/*/dismiss', route => route.fulfill({
      status: 503, json: { message: 'Temporary dismissal failure' },
    }), { times: 1 });
    await updateNotice(page).getByRole('button', { name: 'Dismiss' }).click();
    const error = page.getByRole('dialog', { name: 'Warning', exact: true });
    await expect(error).toContainText('Temporary dismissal failure');
    await error.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(updateNotice(page)).toBeVisible();
    await expect(updateNotice(other)).toBeVisible();
    await updateNotice(page).getByRole('button', { name: 'Dismiss' }).click();
    await expect(updateNotice(page)).toHaveCount(0);
    await expect(updateNotice(other)).toHaveCount(0);
    await expect(error).toHaveCount(0);
    await other.reload();
    await expect(other.getByText('Rain stops.', { exact: true })).toBeVisible();
    await expect(updateNotice(other)).toHaveCount(0);

    const next = update('Rain taps the glass.', 'Use concrete details.');
    await page.request.post('/__test/change', { data: { kind: 'chat', chatId: 'main', detail: 'state' } });
    await expect(updateNotice(page)).toBeVisible();
    await expect(updateNotice(other)).toBeVisible();

    // An older installation saved the dismissal only in this browser.
    const epoch = (await page.request.get('/api/session')).headers()['x-ore-epoch'];
    await page.evaluate(key => localStorage.setItem(key, '1'), `ore-composer-notice:${epoch}:main:guidance:${next}`);
    await page.reload();
    await expect(updateNotice(other)).toHaveCount(0);
    expect(store.guidance.text('main')).toBe('Use concrete details.');
    expect(await page.request.get('/__test/requests').then(r => r.json())).toEqual([]);
  } finally { await observer.close(); }
});
