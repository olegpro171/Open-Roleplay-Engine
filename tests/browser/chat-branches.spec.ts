import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { seedTranscript } from '../support/transcript-fixture';
import { defaultPrompt, type LibrarySnapshot } from '../../src/shared/library';
import { defaultContextPreset } from '../../src/shared/context';
import type { ChatSnapshot } from '../../src/shared/contracts';
import { openChatTool } from './chat-tools';
import type { StorySnapshot } from '../../src/shared/transcript';

test.use({ timezoneId: 'Europe/Moscow' });

test('keeps branch order when switching and shows the last message of each branch', async ({ page, browserApp }, testInfo) => {
  const { store } = browserApp;
  seedTranscript(store, store.snapshot('main').revision, 'main', ['Harbour', 'Pier', 'Tower'].map(user =>
    ({ user, assistant: 'Welcome', complete: true })));
  const now = Date.parse('2026-12-22T12:00:00Z');
  const messageAt = new Date(now - 58 * 60_000).toISOString();
  const update = store.sqlite.prepare('UPDATE turns SET message_at = ? WHERE chat_id = ? AND position = ?');
  update.run('2026-12-21T17:07:52.000Z', 'main', 1);
  update.run(messageAt, 'main', 2);
  update.run(new Date(now - 2 * 60_000).toISOString(), 'main', 3);
  await page.clock.install({ time: new Date(now - 60_000) });
  await page.clock.pauseAt(new Date(now));
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await openChatTool(page, 'Chat branches');
  const english = page.getByRole('dialog', { name: 'Chat branches' });
  await expect(english.locator('time')).toHaveText('2 minutes ago');
  const oldName = 'Создать ветку по ход 1 включительно';
  const source = store.snapshot('main');
  const saved = await page.request.post('/api/chats/main/branches', {
    headers: { Origin: browserApp.url },
    data: { revision: source.revision, through: source.turns[0].id, name: oldName, requestId: randomUUID() },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await page.getByRole('article').filter({ hasText: 'Pier' }).getByRole('button', { name: 'Другие действия с ходом' }).click();
  await page.getByRole('menuitem', { name: 'Создать ветку', exact: true }).click();
  const fork = page.getByRole('dialog');
  await expect(fork.getByLabel('Название ветки')).toHaveValue('От хода 2');
  await fork.getByRole('button', { name: 'Создать ветку', exact: true }).click();
  await expect(fork).toHaveCount(0);
  const selected = page.getByRole('status').filter({ hasText: 'Выбрана ветка «От хода 2»' });
  await expect(selected).toBeInViewport();
  await page.clock.fastForward(5000);
  await expect(selected).toHaveCount(0);
  await expect(page.getByText('Tower', { exact: true })).toHaveCount(0);
  const open = page.getByRole('button', { name: 'Ветки чата', exact: true });
  await open.click();
  const manager = page.getByRole('dialog', { name: 'Ветки чата' });
  const titles = manager.getByRole('article').getByRole('heading').getByRole('button');
  await expect(titles).toHaveText(['Основная', oldName, 'От хода 2']);
  await expect(titles.last()).toHaveAttribute('aria-current', 'true');
  await expect(manager.locator('time')).toHaveText(['2 минуты назад', 'Вчера, 20:07', '58 минут назад']);
  await manager.screenshot({ path: testInfo.outputPath('ru-branches.png') });
  await expect(manager.locator('time').last()).toHaveAttribute('datetime', messageAt);
  await page.clock.fastForward(60_000);
  await expect(manager.locator('time').last()).toHaveText('59 минут назад');
  await page.setViewportSize({ width: 320, height: 640 });
  await manager.locator('time').last().click();
  const detail = manager.getByRole('article').last().getByText('Последнее сообщение: 22 декабря 2026 г. в 14:02:00');
  await expect(detail).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath('branch-time.png') });
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(manager).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 850 });
  await titles.first().click();
  await expect(page.getByRole('status').filter({ hasText: 'Выбрана ветка' })).toHaveCount(0);
  await expect(page.getByText('Tower', { exact: true })).toBeVisible();
  await open.click();
  await expect(titles).toHaveText(['Основная', oldName, 'От хода 2']);
  await expect(titles.first()).toHaveAttribute('aria-current', 'true');
  await expect(titles.last()).not.toHaveAttribute('aria-current', 'true');
  await page.clock.fastForward(60_000);
  await expect(manager.locator('time').last()).toHaveText('1 час назад');
  await page.clock.fastForward(9 * 3_600_000 - 2 * 60_000);
  await expect(manager.locator('time').last()).toHaveText('Вчера, 14:02');
  await expect(manager.locator('time').nth(1)).toHaveText(/21 дек\. 2026/);
});

test('forks, remembers the branch in the Chats library, and exports its transcript', async ({ page, browserApp }, testInfo) => {
  async function openBranches() {
    const button = page.getByRole('button', { name: 'Chat branches', exact: true });
    if (!(await button.isVisible())) await page.getByRole('button', { name: /Chat details$/ }).click();
    await button.click();
  }
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Chat settings', exact: true })).toBeVisible();
  const details = page.getByRole('complementary', { name: 'Current chat' });
  const settingsIcon = await details.getByRole('button', { name: 'Chat settings' }).locator('svg').boundingBox();
  const branchesIcon = await details.getByRole('button', { name: 'Chat branches' }).locator('svg').boundingBox();
  expect(branchesIcon).toMatchObject({ width: settingsIcon?.width, height: settingsIcon?.height });
  const story = await page.request.get('/api/chats/main/story').then(response => response.json() as Promise<StorySnapshot>);
  const headers = { Origin: browserApp.url };
  const saved = await page.request.put('/api/__test/transcripts/main', { headers, data: {
    revision: story.revision,
    turns: [
      { user: 'Do you see the lighthouse?', assistant: 'Yes. Its light is **green**.', complete: true },
      { user: 'Later in the source', assistant: 'This event should stay in Main.', complete: true },
    ],
  } });
  expect(saved.ok(), await saved.text()).toBe(true);
  await page.getByLabel('Your next turn').fill('Draft for Main');
  const sourceTurn = page.locator('article').filter({ hasText: 'Do you see the lighthouse?' });
  const turnMore = sourceTurn.getByRole('button', { name: 'More turn actions', exact: true });
  const branchAction = page.getByRole('menu', { name: 'More turn actions', exact: true }).getByRole('menuitem', { name: 'Branch', exact: true });
  await turnMore.click();
  await branchAction.click();
  const fork = page.getByRole('dialog', { name: 'Branch through turn 1' });
  await expect(fork.getByLabel('Branch name')).toHaveValue('From turn 1');
  await fork.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(fork).toHaveCount(0);
  await expect(turnMore).not.toBeFocused();
  await turnMore.click();
  await branchAction.click();
  const branchTitle = 'Падение с 30-го этажа и возвращение к маяку 123';
  await fork.getByLabel('Branch name').fill(branchTitle);
  await fork.getByRole('button', { name: 'Create branch' }).click();
  const conversation = page.getByRole('region', { name: 'Conversation' });
  const lighthouseTurn = conversation.getByText('Do you see the lighthouse?');
  await expect(fork).toHaveCount(0);
  await expect(lighthouseTurn).toBeVisible();
  await expect(page.getByText('Later in the source')).toHaveCount(0);
  await expect(page.getByLabel('Your next turn')).toHaveValue('');
  const forkSummary = browserApp.store.libraries().chats.find(chat => chat.branchName === branchTitle);
  if (!forkSummary) throw new Error('Missing forked branch');
  const latestMessage = '2025-03-10T16:42:00.000Z';
  const setMessageTime = browserApp.store.sqlite.prepare('UPDATE turns SET message_at = ? WHERE chat_id = ?');
  setMessageTime.run(latestMessage, 'main');
  setMessageTime.run('2025-03-08T11:20:00.000Z', forkSummary.id);
  const other = await page.request.post('/api/chats', { headers, data: { title: 'Another story',
    targetInputTokens: 32000, characterId: null, personaId: null, connectionId: null } });
  expect(other.ok(), await other.text()).toBe(true);
  async function openChats() {
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Chats');
  }
  const chatCard = (title: string) => page.getByRole('article').filter({
    has: page.getByRole('button', { name: title, exact: true }),
  });
  const sourceCard = chatCard(story.settings.title);
  const openSource = sourceCard.getByRole('button', { name: story.settings.title, exact: true });
  const sourceActivity = sourceCard.locator('time');
  const actionsLabel = `Actions for ${story.settings.title}`;
  const chatActions = sourceCard.getByRole('button', { name: actionsLabel, exact: true });
  const chatMenu = page.getByRole('menu', { name: actionsLabel, exact: true });
  const deleteChat = chatMenu.getByRole('menuitem', { name: 'Delete chat', exact: true });
  await openChats();
  await expect(sourceCard.getByText('1 turn', { exact: true })).toBeVisible();
  await expect(sourceCard.getByText('Current chat', { exact: true })).toBeVisible();
  await expect(openSource).toHaveAttribute('aria-current', 'true');
  await expect(sourceActivity).toHaveAttribute('datetime', latestMessage);
  await expect(sourceActivity).toHaveAttribute('aria-label', /^Last message: .+/);
  await expect(chatCard('Another story').getByText('No messages yet', { exact: true })).toBeVisible();
  await chatActions.click();
  await deleteChat.click();
  const deleteChatDialog = page.getByRole('dialog', { name: 'Delete chat?', exact: true });
  await expect(deleteChatDialog).toContainText('and every branch');
  await deleteChatDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await chatCard('Another story').getByRole('button', { name: 'Another story', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Another story' })).toBeVisible();
  await openChats();
  await expect(sourceCard.getByText('1 turn', { exact: true })).toBeVisible();
  await expect(sourceCard).not.toContainText('Current chat');
  await expect(openSource).not.toHaveAttribute('aria-current', 'true');
  await page.reload();
  await openChats();
  await expect(sourceCard.getByText('1 turn', { exact: true })).toBeVisible();
  await sourceCard.getByRole('button', { name: story.settings.title, exact: true }).click();
  await expect(lighthouseTurn).toBeVisible();
  await openBranches();
  const manager = page.getByRole('dialog', { name: 'Chat branches' });
  const lighthouseButton = manager.getByRole('button', { name: branchTitle, exact: true });
  await expect(lighthouseButton).toHaveAttribute('aria-current', 'true');
  const initialHeight = (await manager.boundingBox())!.height;
  expect(initialHeight).toBeLessThan(400);
  await manager.getByRole('searchbox', { name: 'Search branches' }).fill('ЭТАЖ');
  await expect(manager.getByPlaceholder('Search branches')).toHaveValue('ЭТАЖ');
  await expect(manager.getByRole('article')).toHaveCount(1);
  expect((await manager.boundingBox())!.height).toBeCloseTo(initialHeight, 0);
  await manager.getByRole('searchbox').clear();
  const menu = manager.getByRole('menu');
  async function openActions(name: string) {
    await manager.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
    await expect(menu).toBeVisible();
  }
  async function setTheme(theme: typeof themeSchema.options[number]) {
    const path = '/api/application/appearance';
    const appearance = appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
    expect((await page.request.put(path, { headers, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } } })).ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  }
  const button = menu.getByRole('menuitem', { name: 'Export chat as JSONL' });
  for (const theme of themeSchema.options) {
    await setTheme(theme);
    for (const width of [1280, 801, 800, 593, 592, 390, 387, 386, 320]) {
      await page.setViewportSize({ width, height: 850 });
      expect((await manager.boundingBox())?.width).toBeLessThanOrEqual(640);
      expect(await manager.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      const search = await manager.getByRole('searchbox').boundingBox();
      const action = await manager.getByRole('button', { name: 'Import', exact: true }).boundingBox();
      if (!search || !action) throw new Error('Missing branch toolbar controls');
      expect(action.y + action.height).toBeLessThan(search.y);
      expect(search.width).toBeGreaterThan((await manager.boundingBox())!.width * .8);
      await expect(lighthouseButton).toHaveAttribute('aria-current', 'true');
      const badge = manager.getByText('Current', { exact: true });
      if (await manager.evaluate(element => element.clientWidth <= 570)) {
        await expect(badge).toBeHidden();
      } else {
        await expect(badge).toBeInViewport();
        const nameBox = await lighthouseButton.boundingBox();
        const badgeBox = await badge.boundingBox();
        if (!nameBox || !badgeBox) throw new Error('Missing current branch heading');
        expect(badgeBox.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width);
        expect(Math.abs(badgeBox.y - nameBox.y)).toBeLessThan(3);
      }
      expect(await manager.getByRole('article').evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth))).toBe(true);
      if ([1280, 593, 592, 390, 320].includes(width)) {
        await manager.screenshot({ path: testInfo.outputPath(`selector-${theme}-${width}.png`) });
      }
      await openActions(branchTitle);
      await expect(button).toBeInViewport();
      if (width === 1280 || width === 390) await page.screenshot({ path: testInfo.outputPath(`branches-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(manager.getByRole('button', { name: `Actions for ${branchTitle}` })).not.toBeFocused();
    }
    await page.keyboard.press('Escape');
    await expect(manager).toHaveCount(0);
    for (const width of [1280, 801, 800, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(lighthouseTurn).toBeInViewport();
      await expect(conversation.getByText(/^Current branch(?:$|\s)/)).toHaveCount(0);
      if (width === 1280 || width === 390) await page.screenshot({ path: testInfo.outputPath(`story-${theme}-${width}.png`) });
    }
    await openChats();
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(sourceCard.getByText('Current chat', { exact: true })).toBeInViewport();
      await expect(sourceActivity).toBeInViewport();
      await sourceCard.screenshot({ path: testInfo.outputPath(`chat-card-${theme}-${width}.png`) });
      await chatActions.click();
      await expect(deleteChat).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`chat-card-actions-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await expect(chatMenu).toHaveCount(0);
    }
    await sourceCard.getByRole('button', { name: story.settings.title, exact: true }).click();
    await expect(lighthouseTurn).toBeVisible();
    await openBranches();
    await expect(lighthouseButton).toHaveAttribute('aria-current', 'true');
  }
  await openActions(branchTitle);
  const download = page.waitForEvent('download');
  await button.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`${branchTitle}.jsonl`);
  const path = await file.path();
  if (!path) throw new Error('Missing transcript download');
  const [metadata, user, assistant] = (await readFile(path, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  expect(metadata).toHaveProperty('chat_metadata');
  expect(user).toMatchObject({ mes: 'Do you see the lighthouse?', is_user: true });
  expect(assistant).toMatchObject({ mes: 'Yes. Its light is **green**.', is_user: false });
  await manager.getByRole('searchbox').clear();
  await openActions(branchTitle);
  await menu.getByRole('menuitem', { name: 'Rename branch' }).click();
  await manager.getByLabel('Branch name').fill('Green lighthouse');
  await manager.locator('form').getByRole('button', { name: 'Rename branch' }).click();
  await openActions('Green lighthouse');
  await menu.getByRole('menuitem', { name: 'Duplicate branch' }).click();
  await manager.getByLabel('Branch name').fill('Copy of lighthouse');
  await manager.getByRole('button', { name: 'Create branch' }).click();
  await expect(manager).toHaveCount(0);
  await expect(lighthouseTurn).toBeVisible();
  await openBranches();
  const duplicateButton = manager.getByRole('button', { name: 'Copy of lighthouse', exact: true });
  await expect(duplicateButton).toHaveAttribute('aria-current', 'true');
  const branchDeletes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'DELETE' && request.url().endsWith('/branch')) branchDeletes.push(request.url());
  });
  const warning = page.getByRole('dialog', { name: 'Delete branch?', exact: true });
  const cancelDelete = warning.getByRole('button', { name: 'Cancel', exact: true });
  const confirmDelete = warning.getByRole('button', { name: 'Delete branch', exact: true });
  const duplicateActions = manager.getByRole('button', { name: 'Actions for Copy of lighthouse', exact: true });
  async function openDeleteWarning() {
    await openActions('Copy of lighthouse');
    await menu.getByRole('menuitem', { name: 'Delete branch', exact: true }).click();
    await expect(warning).toBeVisible();
  }
  for (const theme of ['dark', 'light', 'midnight-black'] as const) {
    await setTheme(theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await openDeleteWarning();
      await expect(warning.getByText('Copy of lighthouse', { exact: false })).toBeVisible();
      await expect(confirmDelete).toBeInViewport();
      await page.keyboard.press('Tab');
      await expect(warning.getByRole('heading')).toBeFocused();
      await warning.screenshot({ path: testInfo.outputPath(`delete-branch-${theme}-${width}.png`) });
      if (width === 1280) await page.keyboard.press('Escape');
      else await cancelDelete.click();
      await expect(warning).toHaveCount(0);
      if (width === 1280) {
        await expect(duplicateActions).not.toBeFocused();
        await expect(manager.getByRole('heading', { name: 'Chat branches', exact: true })).toBeFocused();
      } else await expect(duplicateActions).toBeFocused();
      await expect(duplicateButton).toHaveAttribute('aria-current', 'true');
    }
  }
  expect(branchDeletes).toEqual([]);
  await openDeleteWarning();
  const deletion = page.waitForResponse(response => response.request().method() === 'DELETE' && response.url().endsWith('/branch'));
  await confirmDelete.click();
  const deletedBranch = await deletion;
  expect(deletedBranch.ok(), await deletedBranch.text()).toBe(true);
  expect(branchDeletes).toHaveLength(1);
  await expect(manager).toHaveCount(0);
  await expect(page.getByRole('main', { name: 'New chat' })).toBeVisible();
  await openChats();
  await expect(sourceCard).not.toContainText('Current chat');
  await openSource.click();
  await openBranches();
  await expect(duplicateButton).toHaveCount(0);
  await manager.getByRole('button', { name: 'Main', exact: true }).click();
  await expect(page.getByText('Later in the source')).toBeVisible();
  await expect(page.getByLabel('Your next turn')).toHaveValue('Draft for Main');
  await openBranches();
  await page.mouse.click(2, 2);
  await expect(manager).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 850 });
  await openBranches();
  await manager.getByRole('button', { name: 'Green lighthouse', exact: true }).click();
  await expect(manager).toHaveCount(0);
  await expect(lighthouseTurn).toBeVisible();
  await expect(page.getByText('Later in the source')).toHaveCount(0);
  await openChats();
  await chatCard('Another story').getByRole('button', { name: 'Another story', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Another story' })).toBeVisible();
  const library = await page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const lighthouse = library.chats.find(branch => branch.branchName === 'Green lighthouse');
  if (!lighthouse) throw new Error('Missing Green lighthouse branch');
  const deleted = await page.request.delete(`/api/chats/${lighthouse.id}/branch`, { headers, data: { revision: lighthouse.revision } });
  expect(deleted.ok(), await deleted.text()).toBe(true);
  await openChats();
  await expect(sourceCard).toContainText('2 turns');
  await sourceCard.getByRole('button', { name: story.settings.title, exact: true }).click();
  await expect(page.getByText('Later in the source')).toBeVisible();
});

for (const viewport of [{ width: 844, height: 390 }, { width: 320, height: 568 }]) {
  test(`reveals the reason for retrying an interrupted transcript import at ${viewport.width}px`, async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account' }).click();
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Chats');
    await page.setViewportSize(viewport);
    const name = 'The last voyage of the lighthouse keeper - alternate ending - winter 2026.jsonl';
    const messages = [true, true, false, false, true].map((is_user, i) => JSON.stringify({ mes: `Message ${i + 1}`, is_user }));
    await page.getByLabel('Chat JSONL file').setInputFiles({ name, mimeType: 'application/jsonl', buffer: Buffer.from(messages.join('\n')) });
    const review = page.getByRole('dialog', { name: 'Import chat from JSONL' });
    await expect(review.getByText('5 messages across 4 turns')).toBeVisible();
    const path = '**/api/chats/import';
    await page.route(path, async route => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort();
    }, { times: 1 });
    await review.getByRole('button', { name: 'Import', exact: true }).click();
    const retry = review.getByRole('button', { name: 'Retry import' });
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(review.getByRole('alert')).toBeInViewport({ ratio: 1 });
    const title = name.replace(/\.jsonl$/, '');
    await expect(review.getByLabel('Chat title')).toHaveValue(title);
    await expect(review.getByLabel('Chat title')).toBeDisabled();
    await retry.click();
    await expect(review).toHaveCount(0);
    const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
    expect(library.chats.filter(chat => chat.title === title)).toHaveLength(1);
  });
}

test('imports a downloaded branch into its group and as a standalone chat', async ({ page, browserApp }, testInfo) => {
  test.setTimeout(90_000);
  const headers = { Origin: browserApp.url };
  async function command(path: string, data: unknown, method = 'POST') {
    const response = await page.request.fetch(path, { method, headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const library = () => page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const state = (id: string) => page.request.get(`/api/chats/${id}`).then(response => response.json() as Promise<ChatSnapshot>);
  const providerRequests = () => page.request.get('/__test/requests').then(response => response.json() as Promise<unknown[]>);
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account' }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const { id: connectionId } = await command('/api/library', {
    revision: (await library()).revision, kind: 'connections',
    data: { name: 'Import test model', endpoint, model: 'mock', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} },
  });
  const { id: promptId } = await command('/api/library', {
    revision: (await library()).revision, kind: 'prompts', data: {
      name: 'Transcript and memory',
      blocks: defaultPrompt.blocks.filter(block => block.kind === 'marker' && ['summary', 'messages'].includes(block.marker)),
    },
  });
  const { id: contextPresetId } = await command('/api/library', {
    revision: (await library()).revision, kind: 'contexts',
    data: { ...defaultContextPreset, name: 'Import archive', batchSize: 2, minTail: 1, summaryTokens: 100 },
  });
  const { id: characterId } = await command('/api/library', {
    revision: (await library()).revision, kind: 'characters',
    data: { name: 'Keeper', description: '', personality: '', scenario: '', first_mes: '', mes_example: '' },
  });
  const { id: personaId } = await command('/api/library', {
    revision: (await library()).revision, kind: 'personas', data: { name: 'Traveler', titleComment: 'At sea', description: '' },
  });
  const settings = { title: 'Lighthouse archive', targetInputTokens: 32_000, memoryMode: 'target', connectionId, promptId, contextPresetId, characterId, personaId };
  const { id: sourceId } = await command('/api/chats', settings);
  const turns = [
    { user: '', assistant: 'Привет, путешественник 🌙\r\n\r\nEnter the lighthouse.', complete: true },
    ...Array.from({ length: 5 }, (_, i) => ({
      user: `Visit ${i + 1}. ${'I carry the silver key. '.repeat(38)}`,
      assistant: `Original reply ${i + 1}. ${'The keeper lights the lantern. '.repeat(30)}`, complete: true,
    })),
  ];
  await command(`/api/__test/transcripts/${sourceId}`, { revision: 0, turns }, 'PUT');
  const last = (await state(sourceId)).turns.at(-1);
  if (!last) throw new Error('Missing synthetic last turn');
  await command(`/api/chats/${sourceId}/turns/${last.id}/regenerate`, { revision: (await state(sourceId)).revision, requestId: randomUUID() });
  await expect.poll(async () => (await state(sourceId)).turns.at(-1)?.assistant.text).toContain('The lantern flickers.');
  await command(`/api/chats/${sourceId}/selections`, { revision: (await state(sourceId)).revision, settings: { ...settings, targetInputTokens: 700 } }, 'PUT');
  await command(`/api/chats/${sourceId}/context/prepare`, { revision: (await state(sourceId)).revision, requestId: randomUUID(), mode: 'step' });
  await expect.poll(async () => (await state(sourceId)).context.jobs[0]?.status).not.toBe('running');
  expect((await state(sourceId)).context.jobs[0]).toMatchObject({ status: 'succeeded', error: null });
  expect((await state(sourceId)).context.archivedTurnIds.length).toBeGreaterThan(0);
  await command(`/api/chats/${sourceId}/selections`, { revision: (await state(sourceId)).revision, settings }, 'PUT');
  await command(`/api/chats/${sourceId}/author-note`, { revision: (await state(sourceId)).revision, settings: { prompt: 'Keep the light burning', role: 'system', depth: 0 } }, 'PUT');
  const source = await state(sourceId);
  const plainTurns = (snapshot: ChatSnapshot) => snapshot.turns.map(turn => ({ user: turn.user.text, assistant: turn.assistant.text, complete: turn.complete }));
  const before = (await providerRequests()).length;
  const openChats = async () => {
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Chats');
  };
  await openChats();
  const sourceCard = page.getByRole('button', { name: settings.title, exact: true });
  await sourceCard.click();
  await openChatTool(page, 'Chat branches');
  const manager = page.getByRole('dialog', { name: 'Chat branches' });
  await manager.getByRole('button', { name: 'Actions for Main' }).click();
  const download = page.waitForEvent('download');
  await manager.getByRole('menuitem', { name: 'Export chat as JSONL' }).click();
  const file = await download;
  const path = await file.path();
  if (!path) throw new Error('Missing transcript download');
  const buffer = await readFile(path);
  const filename = file.suggestedFilename();
  expect(filename).toBe('Main.jsonl');
  expect(buffer.toString()).not.toContain('Original reply 5.');
  const importButtonFor = (kind: 'branch' | 'chat') => kind === 'branch'
    ? manager.getByRole('button', { name: 'Import', exact: true })
    : page.getByRole('button', { name: 'Import chat from JSONL', exact: true });
  const chooseDownload = async (kind: 'branch' | 'chat', pickerScreenshot?: string) => {
    const name = `Import ${kind} from JSONL`;
    const button = importButtonFor(kind);
    const review = page.getByRole('dialog', { name });
    if ((page.viewportSize()?.width ?? 0) > 800) {
      await button.click();
      const drop = review.getByRole('button', { name: 'Drop file here or click to browse' });
      await expect(drop).toBeVisible();
      if (pickerScreenshot) await page.screenshot({ path: pickerScreenshot });
      const transfer = await page.evaluateHandle(({ filename, bytes }) => {
        const files = new DataTransfer();
        files.items.add(new File([Uint8Array.from(bytes)], filename, { type: 'application/jsonl' }));
        return files;
      }, { filename, bytes: Array.from(buffer) });
      try { await drop.dispatchEvent('drop', { dataTransfer: transfer }); }
      finally { await transfer.dispose(); }
    } else {
      const picker = page.waitForEvent('filechooser');
      await button.click();
      await (await picker).setFiles({ name: filename, mimeType: 'application/jsonl', buffer });
    }
    await expect(review.getByText(filename, { exact: true })).toBeVisible();
    await expect(review.getByText('11 messages across 6 turns')).toBeVisible();
    return review;
  };

  const appearanceUrl = '/api/application/appearance';
  async function checkReviewSizes(kind: 'branch' | 'chat') {
    const importButton = importButtonFor(kind);
    for (const theme of ['dark', 'light', 'midnight-black', 'porcelain'] as const) {
      const current = appearanceStatusSchema.parse(await page.request.get(appearanceUrl).then(response => response.json()));
      await command(appearanceUrl, { revision: current.revision, settings: { ...current.settings, theme } }, 'PUT');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1280, 801, 800, 390, 320]) {
        await page.setViewportSize({ width, height: 850 });
        if (width === 1280) {
          await importButton.click();
          await expect(page.getByRole('button', { name: 'Drop file here or click to browse' })).toBeVisible();
          await page.mouse.click(2, 2);
          if (kind === 'branch') await expect(manager).toBeVisible();
          await expect(importButton).toBeFocused();
        }
        const review = await chooseDownload(kind, width === 1280 ? testInfo.outputPath(`picker-${kind}-${theme}.png`) : undefined);
        if (kind === 'chat') {
          await expect(review.getByRole('button', { name: 'Character', exact: true }).getByText('Keeper', { exact: true })).toBeVisible();
          await expect(review.getByRole('button', { name: 'Persona', exact: true })).toHaveText('Traveler — At sea');
        } else {
          await expect(review.getByRole('button', { name: /^(Character|Persona)$/ })).toHaveCount(0);
        }
        await expect(review.getByRole('heading')).toBeFocused();
        await expect(review.getByRole('button', { name: 'Import', exact: true })).toBeInViewport();
        expect(await review.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (width === 1280 || width === 390) await page.screenshot({ path: testInfo.outputPath(`import-${kind}-${theme}-${width}.png`) });
        if (width === 1280 || width === 390) await page.mouse.click(2, 2);
        else await page.keyboard.press('Escape');
        await expect(review).toHaveCount(0);
        if (kind === 'branch') await expect(manager).toBeVisible();
        if (width === 1280 || width === 390) await expect(importButton).toBeFocused();
        else await expect(importButton).not.toBeFocused();
      }
    }
    await page.setViewportSize({ width: 1280, height: 850 });
  }
  await checkReviewSizes('branch');
  expect((await library()).chats.filter(branch => branch.groupId === sourceId)).toHaveLength(1);
  const branchReview = await chooseDownload('branch');
  await expect(branchReview.getByText(settings.title, { exact: false }).first()).toBeVisible();
  await branchReview.getByLabel('Branch name').fill('Imported lighthouse');
  let lostId: string | undefined;
  let requestId: string | undefined;
  await page.route('**/api/chat-groups/*/branches/import', async route => {
    const response = await route.fetch();
    if (lostId) {
      expect(route.request().postDataJSON().requestId).toBe(requestId);
      await route.fulfill({ response });
    } else {
      expect(response.ok()).toBe(true);
      lostId = (await response.json()).id;
      requestId = route.request().postDataJSON().requestId;
      await route.abort();
    }
  });
  await branchReview.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(branchReview.getByRole('alert')).toContainText('Could not confirm');
  await expect(branchReview.getByLabel('Branch name')).toBeDisabled();
  await branchReview.getByRole('button', { name: 'Retry import' }).click();
  await expect(branchReview).toHaveCount(0);
  const conversation = page.getByRole('region', { name: 'Conversation' });
  await expect(conversation).toContainText('The lantern flickers.');
  const siblings = (await library()).chats.filter(branch => branch.groupId === sourceId);
  expect(siblings).toHaveLength(2);
  const branchId = siblings.find(branch => branch.branchName === 'Imported lighthouse')?.id;
  if (!branchId) throw new Error('Missing imported branch');
  expect(branchId).toBe(lostId);
  const savedBranch = await state(branchId);
  expect(plainTurns(savedBranch)).toEqual(plainTurns(source));
  expect(savedBranch.generations).toEqual([]);
  expect(savedBranch.settings.authorNote).toBeUndefined();
  expect(savedBranch.context.archivedTurnIds).toEqual([]);
  expect(await state(sourceId)).toEqual(source);
  await openChats();
  await expect(sourceCard).toHaveCount(1);
  await sourceCard.click();
  await openChatTool(page, 'Chat branches');
  await expect(manager.getByRole('button', { name: 'Imported lighthouse', exact: true })).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('Escape');

  await openChats();
  await checkReviewSizes('chat');
  const chatReview = await chooseDownload('chat');
  await expect(chatReview.getByLabel('Chat title')).toHaveValue(filename.replace(/\.jsonl$/, ''));
  await chatReview.getByLabel('Chat title').fill('A new lighthouse');
  await chatReview.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByLabel('Chat title')).toHaveValue('A new lighthouse');
  const savedChats = (await library()).chats.filter(branch => branch.title === 'A new lighthouse');
  expect(savedChats).toHaveLength(1);
  expect(savedChats[0]).toMatchObject({ groupId: savedChats[0].id, branchName: null });
  const standalone = await state(savedChats[0].id);
  expect(standalone.settings).toMatchObject({ characterId, personaId });
  expect(plainTurns(standalone)).toEqual(plainTurns(source));
  expect(await providerRequests()).toHaveLength(before);
  await navigateWorkspace(page, 'Story');
  await page.getByLabel('Your next turn').fill('I open the shutters.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await state(savedChats[0].id)).turns.at(-1)?.complete).toBe(true);
  expect((await state(savedChats[0].id)).turns).toHaveLength(turns.length + 1);
  await openChats();
  await sourceCard.click();
  await expect(conversation).toContainText('The lantern flickers.');
  await page.getByLabel('Your next turn').fill('I climb the stairs.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await state(branchId)).turns.length).toBe(turns.length + 1);
  await expect.poll(async () => (await state(branchId)).turns.at(-1)?.complete).toBe(true);
  expect(await state(sourceId)).toEqual(source);
});

test('branch actions stay open while the Story behind the dialog scrolls during generation', async ({ page, browserApp }) => {
  const headers = { Origin: browserApp.url };
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const library = async (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const connection = await page.request.post('/api/library', { headers, data: {
    kind: 'connections', revision: (await library()).revision,
    data: { endpoint, name: 'Branch streaming', model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} },
  } });
  expect(connection.ok(), await connection.text()).toBe(true);
  const created = await page.request.post('/api/chats', { headers, data: {
    title: 'Branch menu during streaming', connectionId: (await connection.json()).id, targetInputTokens: 20_000,
    characterId: null, personaId: null,
  } });
  expect(created.ok(), await created.text()).toBe(true);
  const { id } = await created.json();
  const story = async (): Promise<StorySnapshot> => page.request.get(`/api/chats/${id}/story`).then(response => response.json());
  const imported = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: {
    revision: (await story()).revision,
    turns: [{ user: 'Earlier turn.', assistant: 'A long reply.\n\n'.repeat(100), complete: true }],
  } });
  expect(imported.ok(), await imported.text()).toBe(true);
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), id);
  await page.reload();
  await page.request.post('/__test/mode', { data: { mode: 'hold' } });
  try {
    await page.getByLabel('Your next turn').fill('Generate behind the branch manager.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Libraries', exact: true }).click();
    await selectLibraryCategory(page, 'Chats');
    const openChat = page.getByRole('button', { name: 'Branch menu during streaming', exact: true });
    const chatCard = page.getByRole('article').filter({ has: openChat });
    await expect(chatCard.getByText('Response running', { exact: true })).toBeVisible();
    await expect(chatCard.getByRole('button', { name: 'Actions for Branch menu during streaming', exact: true })).toBeDisabled();
    await openChat.click();
    await page.getByRole('button', { name: 'Chat branches', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Chat branches' });
    const actions = dialog.getByRole('button', { name: 'Actions for Main', exact: true });
    await actions.click();
    const rename = dialog.getByRole('menuitem', { name: 'Rename branch', exact: true });
    await expect(rename).toBeDisabled();
    const transcript = page.locator('.transcript');
    const scrolled = await transcript.evaluate(element => new Promise<boolean>(resolve => {
      const start = element.scrollTop;
      element.addEventListener('scroll', () => resolve(start !== element.scrollTop), { once: true });
      element.scrollTop = start > 30 ? start - 30 : start + 30;
    }));
    expect(scrolled).toBe(true);
    await expect(actions).toHaveAttribute('aria-expanded', 'true');
    await page.request.post('/__test/finish', { data: {} });
    await expect(rename).toBeEnabled();
    await rename.click();
    await dialog.getByLabel('Branch name').fill('Renamed after streaming');
    await dialog.getByRole('button', { name: 'Rename branch', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Renamed after streaming', exact: true })).toBeVisible();
  } finally {
    await page.request.post('/__test/finish', { data: {} });
    await page.request.post('/__test/mode', { data: { mode: 'normal' } });
  }
});
