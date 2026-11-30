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
