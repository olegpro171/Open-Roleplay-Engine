import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';

test.use({ storageState: { cookies: [], origins: [] } });

for (const saved of ['absent', 'deleted'] as const) {
  test(`opens New chat when the saved selection is ${saved} in a populated library`, async ({ page, browserApp }) => {
    const storyReads: string[] = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.endsWith('/story')) storyReads.push(request.url());
    });
    await page.goto('/');
    await expect(page.getByLabel('Owner password')).toBeVisible();
    if (saved === 'deleted') {
      await page.evaluate(() => localStorage.setItem('roleplay-chat', 'deleted-chat'));
      await page.reload();
    }
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account' }).click();
    const home = page.getByRole('main', { name: 'New chat' });
    await expect(home).toBeVisible();
    await page.reload();
    await expect(home).toBeVisible();
    expect(storyReads).toEqual([]);
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Chats');
    const title = browserApp.store.chatHeader('main').settings.title;
    await page.getByRole('button', { name: title, exact: true }).click();
    await page.reload();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.getByLabel('Your next turn')).toBeVisible();
  });
}

test('returns to New chat when another client removes the open branch', async ({ page, browserApp }) => {
  const headers = { Origin: browserApp.url };
  const setup = await page.request.post('/api/setup', { headers, data: { password: 'browser-synthetic-password' } });
  expect(setup.ok()).toBe(true);
  const copy = await page.request.post('/api/chats/main/branches', { headers, data: {
    name: 'Another path', requestId: crypto.randomUUID(), revision: browserApp.store.chatHeader('main').revision,
  } });
  expect(copy.ok(), await copy.text()).toBe(true);
  const { id } = await copy.json();
  await page.goto('/');
  await page.evaluate(branch => localStorage.setItem('roleplay-chat', branch), id);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  const removed = await page.request.delete(`/api/chats/${id}/branch`, { headers, data: { revision: browserApp.store.chatHeader(id).revision } });
  expect(removed.ok(), await removed.text()).toBe(true);
  const home = page.getByRole('main', { name: 'New chat' });
  await expect(home).toBeVisible();
  await page.reload();
  await expect(home).toBeVisible();
});

test('a late restore and deletion in one tab preserve a newer choice in another', async ({ page, context, browserApp }) => {
  const headers = { Origin: browserApp.url };
  const setup = await page.request.post('/api/setup', { headers, data: { password: 'browser-synthetic-password' } });
  expect(setup.ok()).toBe(true);
  const title = 'The second story';
  const created = await page.request.post('/api/chats', { headers, data: {
    title, targetInputTokens: 32_000, characterId: null, personaId: null, connectionId: null,
  } });
  expect(created.ok(), await created.text()).toBe(true);
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByRole('main', { name: 'New chat' })).toBeVisible();
  await second.evaluate(() => localStorage.setItem('roleplay-chat', 'main'));

  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const restoring = page.waitForRequest(request => new URL(request.url()).pathname === '/api/chats/main/story');
  await page.route('**/api/chats/main/story?*', async route => { await hold; await route.continue(); });
  try {
    await page.goto('/');
    await restoring;
    await navigateWorkspace(second, 'Libraries');
    await selectLibraryCategory(second, 'Chats');
    await second.getByRole('button', { name: title, exact: true }).click();
    await expect(second.getByLabel('Your next turn')).toBeVisible();
  } finally { release(); }
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  const removed = await second.request.delete('/api/chats/main', { headers, data: { revision: browserApp.store.chatHeader('main').revision } });
  expect(removed.ok(), await removed.text()).toBe(true);
  await expect(page.getByRole('main', { name: 'New chat' })).toBeVisible();
  await second.reload();
  await expect(second.getByRole('heading', { name: title, exact: true })).toBeVisible();
});
