import { navigateWorkspace } from './workspace-navigation';
import { dismissWarning } from './warning-dialog';
import { confirmLeaveEditor, openLibraryActions, libraryImportInput, selectLibraryCategory } from './library-card-helpers';
import { test, expect, type Page } from '@playwright/test';
import type { LibrarySnapshot } from '../../src/shared/library';

async function login(page: Page) {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.request.post('/__test/mode', { data: { mode: 'normal' } });
  await page.goto('/'); await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Characters');
}
async function library(page: Page): Promise<LibrarySnapshot> { return page.request.get('/api/library').then(response => response.json()); }
async function command(page: Page, path: string, data: unknown, method = 'POST') {
  const response = await page.request.fetch(`/api${path}`, { method, headers: { Origin: 'http://127.0.0.1:4173' }, data });
  expect(response.ok(), await response.text()).toBe(true); return response.json();
}
const fields = (name: string) => ({ name, description: 'Saved character text', personality: '', scenario: '', first_mes: '', mes_example: '', lorebookId: null });
const row = (page: Page, name: string) => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
const filters = (page: Page) => page.getByRole('group', { name: 'Filter characters by tags', exact: true });
const chooser = (page: Page) => page.getByRole('group', { name: 'Assign tags', exact: true });
async function openFilters(page: Page) {
  const trigger = page.getByRole('button', { name: /^Tags/ });
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
}
async function openManager(page: Page) {
  if (!await page.getByRole('button', { name: 'Manage tags', exact: true }).isVisible()) await openFilters(page);
  await page.getByRole('button', { name: 'Manage tags', exact: true }).click();
}
const manager = (page: Page) => page.getByRole('dialog', { name: 'Manage tags', exact: true });

test('filters with AND, preserves character drafts through catalog edits, and manages stable assignments on a phone', async ({ page }) => {
  await login(page);
  const fantasy = await command(page, '/library/tags', { revision: (await library(page)).revision, name: 'tag-fantasy' });
  const adventure = await command(page, '/library/tags', { revision: (await library(page)).revision, name: 'tag-adventure' });
  const unused = await command(page, '/library/tags', { revision: (await library(page)).revision, name: 'tag-unused' });
  for (const [name, tagIds] of [['Tag A', [fantasy.id, adventure.id]], ['Tag B', [fantasy.id]], ['Tag C', []]] as const) await command(page, '/library', { kind: 'characters', revision: (await library(page)).revision, data: fields(name), tagIds });
  await expect(row(page, 'Tag C')).toBeVisible();
  await openFilters(page); await filters(page).getByRole('checkbox', { name: /tag-fantasy/ }).check(); await expect(row(page, 'Tag A')).toBeVisible(); await expect(row(page, 'Tag B')).toBeVisible(); await expect(row(page, 'Tag C')).toHaveCount(0);
  await openFilters(page); await filters(page).getByRole('checkbox', { name: /tag-adventure/ }).check(); await expect(row(page, 'Tag B')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await row(page, 'Tag A').getByRole('heading').getByRole('button').click();
  await page.getByLabel('Character description', { exact: true }).fill('Draft survives catalog operations');
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await openManager(page);
  await manager(page).getByRole('button', { name: 'New tag', exact: true }).click();
  await manager(page).getByRole('button', { name: 'Create tag', exact: true }).click();
  const newTag = manager(page).getByLabel('New tag name', { exact: true });
  await expect(newTag).toBeFocused();
  await expect(manager(page).getByRole('alert')).toHaveText('Fill in this field.');
  await newTag.press('Escape');
  await expect(newTag).toBeFocused();
  await expect(manager(page).getByRole('alert')).toHaveCount(0);
  await newTag.fill('tag-new, punctuation'); await manager(page).getByRole('button', { name: 'Create tag', exact: true }).click();
  await expect(manager(page).getByRole('checkbox', { name: 'tag-new, punctuation', exact: true })).toBeVisible();
  await manager(page).getByRole('checkbox', { name: 'tag-adventure', exact: true }).check();
  await manager(page).getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(manager(page).getByLabel('Rename tag', { exact: true })).toBeVisible();
  await expect(manager(page).getByLabel('Rename tag', { exact: true })).not.toBeFocused();
  await manager(page).getByLabel('Rename tag', { exact: true }).fill('tag-journey'); await manager(page).getByRole('button', { name: 'Save tag name', exact: true }).click();
  await manager(page).getByRole('button', { name: 'Close tag manager', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Manage tags', exact: true })).toBeFocused();
  await expect(page.getByLabel('Character description')).toHaveValue('Draft survives catalog operations');
  await chooser(page).getByRole('checkbox', { name: /tag-new, punctuation/ }).check();
  await page.getByRole('button', { name: 'Save', exact: true }).click(); await expect(row(page, 'Tag A')).toContainText('Draft survives catalog operations'); await expect(row(page, 'Tag A')).not.toContainText('tag-new, punctuation');
  // Assignments stay available through filters and the editor without appearing in rows.
  await expect(page.getByRole('group', { name: 'Active tag filters' })).toContainText('tag-journey');
  await (await openLibraryActions(page, row(page, 'Tag A'))).getByRole('menuitem', { name: /^Duplicate(?: |$)/ }).click(); await expect(row(page, 'Tag A copy')).toBeVisible();
  await row(page, 'Tag A copy').getByRole('heading').getByRole('button').click();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await expect(chooser(page).getByRole('checkbox', { name: /tag-journey/ })).toBeChecked();
  await expect(chooser(page).getByRole('checkbox', { name: /tag-new, punctuation/ })).toBeChecked();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await row(page, 'Tag A').getByRole('heading').getByRole('button').click();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await chooser(page).getByRole('button', { name: 'Remove tag-new, punctuation', exact: true }).click(); await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await confirmLeaveEditor(page);
  await row(page, 'Tag A').getByRole('heading').getByRole('button').click();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await expect(chooser(page).getByRole('checkbox', { name: /tag-new, punctuation/ })).toBeChecked();
  await chooser(page).getByRole('button', { name: 'Remove tag-new, punctuation', exact: true }).click(); await page.getByRole('button', { name: 'Save', exact: true }).click();
  await openFilters(page); await filters(page).getByRole('checkbox', { name: /tag-unused/ }).check(); await expect(page.getByRole('status').filter({ hasText: 'No characters match all selected tags' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click(); await expect(row(page, 'Tag C')).toBeVisible();
  await openManager(page); await page.setViewportSize({ width: 390, height: 844 });
  await manager(page).getByLabel('Search catalog').fill('tag-journey');
  await manager(page).getByRole('checkbox', { name: 'tag-journey', exact: true }).check();
  await manager(page).getByRole('button', { name: 'Delete 1 tag', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Delete 1 tag?' })).toContainText('2 characters');
  await page.locator('.confirmation-dialog').getByRole('button', { name: 'Delete 1 tag', exact: true }).click();
  await expect(manager(page).getByRole('checkbox', { name: 'tag-journey', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/tags-phone.png', fullPage: true });
  await manager(page).getByRole('button', { name: 'Close tag manager', exact: true }).click();
  const current = await library(page); expect(current.tags.find(tag => tag.id === adventure.id)).toBeUndefined(); expect(current.tags.find(tag => tag.id === unused.id)?.usageCount).toBe(0);
});

test('reviews every import mode before commit, cancels without writes and safely retries a lost acknowledgement', async ({ page }) => {
  await login(page);
  await command(page, '/library/tags', { revision: (await library(page)).revision, name: 'import-fantasy' });
  const file = (name: string) => ({ name: 'tag-card.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { ...fields(name), tags: ['Import-Fantasy', 'import-adventure', 'IMPORT-FANTASY', null, ' '], character_book: { name: 'Tag embedded book', entries: [], extensions: {} } } })) });
  const before = await library(page);
  await libraryImportInput(page, 'Import character').setInputFiles(file('Tag cancelled import')); await expect(page.getByRole('heading', { name: 'Review Tag cancelled import' })).toBeVisible();
  expect((await library(page)).characters).toEqual(before.characters);
  await expect(page.getByRole('radio', { name: 'All tags', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click(); expect((await library(page)).revision).toBe(before.revision);
  for (const [mode, label] of [['existing', 'Existing tags only'], ['none', 'Skip tags'], ['all', 'All tags']] as const) {
    await libraryImportInput(page, 'Import character').setInputFiles(file(`Tag import ${mode}`));
    await page.getByRole('radio', { name: label, exact: true }).check();
    const summary = page.locator('.character-import-review').getByRole('status');
    await expect(summary).toHaveText(mode === 'all' ? 'Will assign 1 existing tag and create 1 more.' : mode === 'existing' ? 'Will assign 1 existing tag.' : 'No tags will be added.');
    await expect(page.getByRole('table', { name: 'Embedded tags' })).toBeHidden();
    if (mode === 'all') {
      const commands: { url: string; bytes: Buffer | null }[] = [];
      const importRoute = /\/api\/library\/import\?/;
      await page.route(importRoute, async route => { commands.push({ url: route.request().url(), bytes: route.request().postDataBuffer() }); await route.fetch(); await route.abort('failed'); });
      await page.getByRole('button', { name: 'Import', exact: true }).click();
      const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
      await expect(warning.getByRole('button', { name: 'Retry reviewed character import', exact: true })).toBeEnabled();
      await warning.getByRole('button', { name: 'Dismiss' }).click();
      await expect.poll(async () => (await library(page)).characters.filter(card => card.name === 'Tag import all').length).toBe(1);
      await page.unroute(importRoute);
      await page.getByRole('button', { name: 'New character', exact: true }).click();
      await page.getByLabel('Name', { exact: true }).fill('Temporary draft during import recovery');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await confirmLeaveEditor(page);
      await expect(page.getByRole('button', { name: 'Retry reviewed character import', exact: true })).toBeEnabled();
      await page.route(importRoute, async route => { commands.push({ url: route.request().url(), bytes: route.request().postDataBuffer() }); await route.continue(); });
      await page.getByRole('button', { name: 'Retry reviewed character import', exact: true }).click(); await expect(row(page, 'Tag import all')).toBeVisible();
      expect(commands).toHaveLength(2); expect(commands[0]?.bytes).toEqual(file('Tag import all').buffer); expect(commands[1]).toEqual(commands[0]); await page.unroute(importRoute);
    } else { await page.getByRole('button', { name: 'Import', exact: true }).click(); await expect(row(page, `Tag import ${mode}`)).toBeVisible(); }
    await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toHaveCount(0);
    const saved = await library(page), card = saved.characters.find(card => card.name === `Tag import ${mode}`);
    expect(saved.characterTags.filter(link => link.characterId === card?.id)).toHaveLength(mode === 'all' ? 2 : mode === 'existing' ? 1 : 0);
  }
  await openFilters(page); await filters(page).getByRole('checkbox', { name: /import-adventure/ }).check();
  await page.keyboard.press('Escape');
  await libraryImportInput(page, 'Import character').setInputFiles(file('Tag hidden import')); await page.getByRole('radio', { name: 'Skip tags', exact: true }).check(); await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toHaveCount(0);
  await expect(row(page, 'Tag hidden import')).toHaveCount(0);
  expect((await library(page)).characters.some(card => card.name === 'Tag hidden import')).toBe(true);
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await row(page, 'Tag import none').getByRole('heading').getByRole('button').click(); await page.getByLabel('Character description').fill('Unsaved text during apply');
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await page.getByRole('button', { name: 'Review embedded tags', exact: true }).click();
  await page.getByRole('radio', { name: 'All tags', exact: true }).check();
  await expect(page.locator('.character-import-review').getByRole('status')).toHaveText('Will assign 2 existing tags.');
  await page.getByRole('button', { name: 'Apply reviewed tags', exact: true }).click();
  await expect(page.getByLabel('Character description')).toHaveValue('Unsaved text during apply'); await expect(chooser(page).getByRole('checkbox', { name: /import-adventure/ })).toBeChecked();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click(); await confirmLeaveEditor(page);
  await expect(row(page, 'Tag import none')).not.toContainText('import-adventure');
  await row(page, 'Tag import none').getByRole('heading').getByRole('button').click();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await expect(chooser(page).getByRole('checkbox', { name: /import-adventure/ })).toBeChecked();
  await page.getByRole('button', { name: 'Review embedded tags', exact: true }).click();
  await page.getByRole('radio', { name: 'All tags', exact: true }).check();
  await expect(page.locator('.character-import-review').getByRole('status')).toHaveText('No tags will be added.');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(row(page, 'Tag import none')).toContainText('Saved character text');
});

test('reviews and applies tag choices in Russian while preserving card text and tag names', async ({ page }) => {
  await login(page);
  const existing = await command(page, '/library/tags', { revision: (await library(page)).revision, name: 'Existing' });
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await navigateWorkspace(page, 'Библиотека');
  await selectLibraryCategory(page, 'Персонажи', 'Разделы библиотеки');

  const data = { ...fields('Tag language review'), tags: ['Existing', 'New', 'x'.repeat(101)] };
  await libraryImportInput(page, 'Импортировать персонажа').setInputFiles({
    name: 'tag-language.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ spec: 'chara_card_v2', data })),
  });
  const review = page.locator('.character-import-review');
  await expect(review.getByLabel('Предпросмотр описания персонажа')).toHaveText(data.description);
  const choices = review.getByRole('group', { name: 'Импортировать теги' });
  const all = choices.getByRole('radio', { name: 'Все теги', exact: true });
  await expect(all).toBeChecked();
  await expect(all).toBeDisabled();
  await expect(all).toHaveAccessibleDescription(/100 символов/);
  const table = review.getByRole('table', { name: 'Встроенные теги' });
  const summary = review.getByRole('status');
  await expect(table).toBeHidden();
  await expect(summary).toHaveText('Чтобы продолжить, выберите доступный вариант импорта тегов.');
  await review.getByText('Список тегов', { exact: true }).click();
  await expect(table.getByRole('row', { name: 'Existing В библиотеке', exact: true })).toBeVisible();
  await expect(table.getByRole('row', { name: 'New Новый', exact: true })).toBeVisible();
  await review.getByRole('button', { name: /Замечания о совместимости тегов/ }).click();
  const warning = page.getByRole('dialog');
  await expect(warning.getByRole('listitem')).toContainText('Тег №3');
  await warning.getByRole('button', { name: 'Закрыть' }).click();

  await choices.getByRole('radio', { name: 'Пропустить теги', exact: true }).check();
  await expect(summary).toHaveText('Теги не будут добавлены.');
  await review.getByText('Список тегов', { exact: true }).click();
  await expect(table).toBeHidden();
  const matches = choices.getByRole('radio', { name: 'Только из библиотеки', exact: true });
  await matches.check();
  await expect(summary).toHaveText('Назначим 1 тег из библиотеки.');
  await review.getByRole('button', { name: 'Импортировать', exact: true }).click();
  await expect(row(page, data.name)).toBeVisible();
  const saved = await library(page);
  const character = saved.characters.find(item => item.name === data.name);
  expect(character?.description).toBe(data.description);
  expect(saved.characterTags.filter(link => link.characterId === character?.id).map(link => link.tagId)).toEqual([existing.id]);
  expect(saved.tags.some(tag => tag.name === 'New')).toBe(false);
});

test('previews descriptions, paginates bounded tag rows and imports all tags by default', async ({ page }) => {
  await login(page);
  const longTag = 'Preview'.repeat(14), htmlTag = '<img src=x onerror=alert(2)>';
  const tags = [longTag, htmlTag, ...Array.from({ length: 50 }, (_, i) => `review-table-${i}`)];
  const description = 'The keeper watches the stars.\n'.repeat(60) + '<img src=x onerror=alert(1)>';
  const source = { spec: 'chara_card_v3', data: { ...fields('Tag table preview'), description, tags } };
  const file = { name: 'review.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(source)) };
  const before = await library(page);
  await libraryImportInput(page, 'Import character').setInputFiles(file);
  const review = page.locator('.character-import-review');
  await expect(review.getByLabel('Character description preview')).toHaveText(description);
  await expect(review.getByRole('group', { name: 'Import tags', exact: true }).getByRole('radio')).toHaveCount(3);
  const summary = review.getByRole('status');
  await expect(summary).toHaveText('Will create and assign 52 new tags.');
  const table = review.getByRole('table', { name: 'Embedded tags' });
  await expect(table).toBeHidden();
  expect((await library(page)).revision).toBe(before.revision);
  await review.getByText('Tag list', { exact: true }).click();
  await expect(review.getByRole('radio', { name: 'All tags', exact: true })).toBeChecked();
  await expect(table.locator('tbody tr')).toHaveCount(50);
  await expect(table.getByText(htmlTag, { exact: true })).toBeVisible();
  await expect(review.locator('img')).toHaveCount(0);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const picture = await review.locator('.picture-editor-square').boundingBox();
    const text = await review.getByLabel('Character description preview').boundingBox();
    if (!picture || !text) throw new Error('Missing import preview');
    expect(text.x).toBeGreaterThan(picture.x + picture.width);
    expect(Math.abs(text.height - picture.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(text.y - picture.y)).toBeLessThanOrEqual(1);
    expect(await review.getByLabel('Character description preview').evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    expect(await review.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const longName = table.getByText(longTag, { exact: true });
    await expect(longName).toHaveAttribute('title', longTag);
    expect(await longName.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
    const importButton = review.getByRole('button', { name: 'Import', exact: true });
    const allTags = review.getByRole('radio', { name: 'All tags', exact: true });
    await allTags.focus();
    const confirm = await importButton.boundingBox();
    await page.keyboard.press('ArrowRight');
    await expect(review.getByRole('radio', { name: 'Existing tags only', exact: true })).toBeChecked();
    await expect(summary).toHaveText('No tags will be added.');
    const after = await importButton.boundingBox();
    const outcome = await summary.boundingBox();
    if (!outcome || !confirm || !after) throw new Error('Missing import summary or confirmation');
    expect(after.x).toBeCloseTo(confirm.x, 0);
    expect(outcome.x).toBeCloseTo(after.x, 0);
    expect(outcome.y - after.y - after.height).toBeGreaterThanOrEqual(0);
    expect(outcome.y - after.y - after.height).toBeLessThanOrEqual(16);
    await page.keyboard.press('ArrowLeft');
    await expect(allTags).toBeChecked();
    await expect(summary).toHaveText('Will create and assign 52 new tags.');
    await page.screenshot({ path: `test-results/character-import-${width}.png`, fullPage: true });
  }
  await review.getByRole('button', { name: 'Next candidates', exact: true }).click();
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(table.getByText('review-table-49', { exact: true })).toBeVisible();
  await review.getByText('Tag list', { exact: true }).click();
  await expect(table).toBeHidden();
  await expect(review.getByRole('radio', { name: 'All tags', exact: true })).toBeChecked();
  await expect(summary).toHaveText('Will create and assign 52 new tags.');
  await review.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(row(page, source.data.name)).toBeVisible();
  const saved = await library(page), card = saved.characters.find(card => card.name === source.data.name);
  if (!card) throw new Error('Missing imported table character');
  expect(card.description).toBe(description);
  expect(saved.characterTags.filter(link => link.characterId === card.id)).toHaveLength(52);
});

test('requires a fresh review after library changes and allows existing tags when all is blocked', async ({ page }) => {
  await login(page);
  await command(page, '/library/tags', { revision: (await library(page)).revision, name: 'review-matching' });
  const overlong = 'x'.repeat(300);
  const source = { spec: 'chara_card_v2', data: { ...fields('Tag blocked review'), tags: ['review-matching', overlong] } };
  const file = { name: 'blocked.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(source)) };
  await libraryImportInput(page, 'Import character').setInputFiles(file);
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
  await page.getByText('Tag list', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'All tags', exact: true })).toBeDisabled();
  await expect(page.getByRole('table', { name: 'Embedded tags' })).toContainText('Exceeds local limit');
  await expect(page.getByRole('table', { name: 'Embedded tags' }).getByText(overlong, { exact: true })).toHaveAttribute('title', overlong);
  await page.getByRole('radio', { name: 'Existing tags only', exact: true }).check();
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toBeEnabled();
  await command(page, '/library/tags', { revision: (await library(page)).revision, name: 'review-concurrent' });
  const stale = page.getByRole('dialog', { name: 'Warning', exact: true });
  await expect(stale).toContainText('Cancel and select the card again');
  await stale.getByRole('button', { name: 'Dismiss' }).click();
  const importButton = page.getByRole('button', { name: 'Import', exact: true });
  await expect(importButton).toBeDisabled();
  await expect(importButton).toHaveAccessibleDescription(/Cancel and select the card again/);
  await page.getByRole('radio', { name: 'Skip tags', exact: true }).check();
  await expect(importButton).toBeDisabled();
  await expect(page.locator('.character-import-review').getByRole('status')).toContainText('Cancel and select the card again');
  const changed = await library(page);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await library(page)).revision).toBe(changed.revision);
  await libraryImportInput(page, 'Import character').setInputFiles(file);
  await expect(page.getByRole('radio', { name: 'All tags', exact: true })).toBeChecked();
  await page.getByRole('radio', { name: 'Existing tags only', exact: true }).check();
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(row(page, source.data.name)).toBeVisible();
  const saved = await library(page), card = saved.characters.find(card => card.name === source.data.name);
  if (!card) throw new Error('Missing imported existing-only character');
  expect(saved.characterTags.filter(link => link.characterId === card.id)).toHaveLength(1);
  expect(saved.tags.some(tag => tag.name === overlong)).toBe(false);
});

test('refreshes another tab, prunes deleted filters, retains failed drafts and rejects unrelated revision advancement', async ({ page, context }) => {
  await login(page);
  const tag = await command(page, '/library/tags', { revision: (await library(page)).revision, name: 'concurrent-tag' });
  const character = await command(page, '/library', { revision: (await library(page)).revision, kind: 'characters', data: fields('Tag concurrent'), tagIds: [tag.id] });
  await expect(row(page, 'Tag concurrent')).toBeVisible();
  await openFilters(page); await filters(page).getByRole('checkbox', { name: /concurrent-tag/ }).check();
  await command(page, '/library', { revision: (await library(page)).revision, kind: 'characters', data: fields('Tag concurrent untagged') });
  const other = await context.newPage(); await other.goto('/');
  await command(other, `/library/tags/${tag.id}`, { revision: (await library(other)).revision }, 'DELETE');
  await expect(page.getByRole('button', { name: 'Remove concurrent-tag', exact: true })).toHaveCount(0); await expect(row(page, 'Tag concurrent untagged')).toBeVisible();
  // The deleted checkbox no longer owns focus; dismiss with an outside click.
  await page.mouse.click(5, 5);
  await expect(filters(page)).toHaveCount(0);
  await row(page, 'Tag concurrent').getByRole('heading').getByRole('button').click(); await page.getByLabel('Character description').fill('Draft retained on conflict');
  await page.route(`**/api/library/${character.id}`, route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic tag save conflict' }) }));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await dismissWarning(page, 'Synthetic tag save conflict');
  await expect(page.getByLabel('Character description')).toHaveValue('Draft retained on conflict'); await page.unroute(`**/api/library/${character.id}`);
  await command(other, '/library/tags', { revision: (await library(other)).revision, name: 'concurrent-change' });
  await dismissWarning(page, 'The library changed. Your unsaved edits and picture draft remain here.');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click(); await confirmLeaveEditor(page);
  await row(page, 'Tag concurrent').getByRole('heading').getByRole('button').click();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await openManager(page); await manager(page).getByRole('button', { name: 'New tag', exact: true }).click(); await manager(page).getByLabel('New tag name').fill('CONCURRENT-CHANGE'); await manager(page).getByRole('button', { name: 'Create tag', exact: true }).click();
  await expect(manager(page).getByRole('alert')).toContainText('already exists'); await expect(manager(page).getByLabel('New tag name')).toHaveValue('CONCURRENT-CHANGE');
  await page.setViewportSize({ width: 1280, height: 900 }); await page.screenshot({ path: 'test-results/tags-desktop.png', fullPage: true }); await other.close();
});

test('paginates the catalog and keeps long or HTML-like names usable as text in a phone editor', async ({ page }) => {
  await login(page);
  const longName = 'Long'.repeat(25), htmlName = '<img src=x onerror=alert(1)>';
  for (const name of [longName, htmlName, ...Array.from({ length: 52 }, (_, i) => `page-tag-${String(i).padStart(2, '0')}`)]) {
    await command(page, '/library/tags', { revision: (await library(page)).revision, name });
  }
  await openManager(page);
  await expect(manager(page).locator('.tag-catalog-row')).toHaveCount(50);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await manager(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await manager(page).locator('.tag-catalog').evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
    await expect(manager(page).getByRole('button', { name: 'Next tags', exact: true })).toBeInViewport();
    await expect(manager(page).getByRole('button', { name: 'Close tag manager', exact: true })).toBeInViewport();
    await page.screenshot({ path: `test-results/tag-catalog-${width}.png`, fullPage: true });
  }
  await manager(page).getByRole('button', { name: 'Next tags', exact: true }).click();
  await expect(manager(page).locator('.tag-catalog-row').first()).toBeVisible();
  await manager(page).getByLabel('Search catalog').fill(htmlName);
  await expect(manager(page).locator('.tag-catalog-row')).toContainText(htmlName);
  await expect(manager(page).locator('img')).toHaveCount(0);
  await manager(page).getByRole('button', { name: 'Close tag manager', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(filters(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'New character', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Tag long-name draft');
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await chooser(page).getByRole('searchbox').fill(longName);
  await chooser(page).getByRole('checkbox', { name: new RegExp(longName) }).check();
  await page.setViewportSize({ width: 390, height: 844 });
  await chooser(page).scrollIntoViewIfNeeded();
  expect(await chooser(page).evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await chooser(page).screenshot({ path: 'test-results/tags-phone-chooser.png' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row(page, 'Tag long-name draft')).toBeVisible();
  await expect(row(page, 'Tag long-name draft')).not.toContainText(longName);
  await row(page, 'Tag long-name draft').getByRole('heading').getByRole('button').click();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await expect(chooser(page).getByRole('button', { name: `Remove ${longName}`, exact: true })).toBeVisible();
});


test('keeps tag search from shrinking the editor or moving its reading position', async ({ page }, testInfo) => {
  await login(page);
  let assignedId = '';
  for (let index = 0; index < 60; index++) {
    const tag = await command(page, '/library/tags', { revision: (await library(page)).revision, name: `viewport-search-tag-${String(index).padStart(2, '0')}` });
    if (index === 0) assignedId = tag.id;
  }
  // Make the final catalog page short, independently of earlier test fixtures.
  const paddingCount = (51 - (await library(page)).tags.length % 50) % 50;
  for (let index = 0; index < paddingCount; index++) {
    await command(page, '/library/tags', { revision: (await library(page)).revision, name: `viewport-catalog-padding-${index}` });
  }
  await command(page, '/library', { revision: (await library(page)).revision, kind: 'characters', data: fields('Stable tag search keeper'), tagIds: [assignedId] });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await row(page, 'Stable tag search keeper').getByRole('heading').getByRole('button').click();
    await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
    const tags = chooser(page), search = tags.getByRole('searchbox');
    await tags.scrollIntoViewIfNeeded();
    const scrollArea = page.locator(width > 800 ? '.library-panel' : '.library-layout');
    await scrollArea.evaluate(element => { element.scrollTop = element.scrollHeight - element.clientHeight; });
    await search.focus();
    const before = await scrollArea.evaluate(element => ({ top: element.scrollTop, height: element.scrollHeight }));
    const bounds = await tags.boundingBox();
    if (!bounds) throw new Error('Missing tag chooser');
    const padding = await tags.evaluate(element => {
      const legend = element.querySelector('legend'), pill = element.querySelector('.tag-chip');
      if (!legend || !pill) throw new Error('Missing selected tag preview');
      return {
        above: pill.getBoundingClientRect().top - legend.getBoundingClientRect().bottom,
        left: pill.getBoundingClientRect().left - element.getBoundingClientRect().left - parseFloat(getComputedStyle(element).borderLeftWidth),
      };
    });
    expect(Math.abs(padding.above - padding.left)).toBeLessThanOrEqual(1);
    for (const query of ['viewport-search-tag-59', 'no-tags-match-this-query', '']) {
      await search.fill(query);
      if (query === 'viewport-search-tag-59') await expect(tags.getByRole('checkbox')).toHaveCount(1);
      else if (query) await expect(tags.getByText('No tags match your search.', { exact: true })).toBeVisible();
      else await expect(tags.getByRole('checkbox')).toHaveCount(50);
      const filteredBounds = await tags.boundingBox();
      if (!filteredBounds) throw new Error('Missing filtered tag chooser');
      expect(filteredBounds.height).toBeCloseTo(bounds.height, 0);
      const after = await scrollArea.evaluate(element => ({ top: element.scrollTop, height: element.scrollHeight }));
      expect(after.height).toBe(before.height);
      expect(after.top).toBeCloseTo(before.top, 0);
    }
    await tags.screenshot({ path: testInfo.outputPath(`tag-search-${width}.png`) });
    while (await tags.getByRole('button', { name: 'Next tags', exact: true }).isEnabled()) {
      await tags.getByRole('button', { name: 'Next tags', exact: true }).click();
    }
    await expect(tags.getByRole('checkbox')).toHaveCount(1);
    await search.fill('viewport-search-tag');
    await expect(tags.getByRole('checkbox')).toHaveCount(50);
    const expanded = await tags.boundingBox();
    if (!expanded) throw new Error('Missing expanded search results');
    await search.fill('viewport-search-tag-59');
    await expect(tags.getByRole('checkbox')).toHaveCount(1);
    expect((await tags.boundingBox())?.height).toBeCloseTo(expanded.height, 0);
    await search.fill('');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await openFilters(page);
    const picker = filters(page), pickerBounds = await picker.boundingBox();
    if (!pickerBounds) throw new Error('Missing tag filter picker');
    for (const query of ['viewport-search-tag-59', 'no-tags-match-this-query', '']) {
      await picker.getByRole('searchbox').fill(query);
      const filteredBounds = await picker.boundingBox();
      if (!filteredBounds) throw new Error('Missing filtered picker');
      expect(filteredBounds.height).toBeCloseTo(pickerBounds.height, 0);
    }
    await page.keyboard.press('Escape');
  }
});

test('keeps tag tools optional, dismisses the picker, and retains visible removable filters', async ({ page }) => {
  await login(page);
  const tag = await command(page, '/library/tags', { revision: (await library(page)).revision, name: 'quiet-ui-tag' });
  await command(page, '/library', { revision: (await library(page)).revision, kind: 'characters', data: fields('Quiet tagged card'), tagIds: [tag.id] });
  await command(page, '/library', { revision: (await library(page)).revision, kind: 'characters', data: fields('Quiet untagged card') });
  await expect(row(page, 'Quiet untagged card')).toBeVisible();
  await expect(filters(page)).toHaveCount(0);
  await expect(manager(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear filters', exact: true })).toHaveCount(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const buttons = await Promise.all([
      page.getByRole('button', { name: 'New character', exact: true }).boundingBox(),
      page.getByRole('button', { name: 'Import character', exact: true }).boundingBox(),
      page.getByRole('button', { name: /^Tags/ }).boundingBox(),
    ]);
    const [create, importCard, tags] = buttons;
    const search = await page.getByRole('searchbox', { name: 'Search characters', exact: true }).boundingBox();
    if (!create || !importCard || !tags || !search) throw new Error('Missing Library controls');
    expect(create.y).toBe(importCard.y);
    expect(create.height).toBe(importCard.height);
    expect(create.x + create.width).toBeLessThan(importCard.x);
    expect(Math.abs(tags.y + tags.height / 2 - search.y - search.height / 2)).toBeLessThanOrEqual(1);
    await openFilters(page);
    await expect(page.getByRole('button', { name: /^Tags/ })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: /^Tags/ })).toBeFocused();
    await filters(page).getByRole('searchbox').fill('quiet-ui');
    await filters(page).getByRole('checkbox', { name: /quiet-ui-tag/ }).check();
    await expect(row(page, 'Quiet untagged card')).toHaveCount(0);
    const filterPanel = await page.locator('.tag-filter-panel').boundingBox();
    const card = await row(page, 'Quiet tagged card').boundingBox();
    if (!filterPanel || !card) throw new Error('Missing filter panel or result card');
    if (width > 800) {
      expect(card.y).toBeLessThan(filterPanel.y + filterPanel.height);
      expect(card.y + card.height).toBeGreaterThan(filterPanel.y);
    } else {
      const header = await page.locator('.topbar').boundingBox();
      if (!header) throw new Error('Missing application header');
      expect(filterPanel.y).toBeCloseTo(header.y + header.height + 12, 0);
    }
    await page.screenshot({ path: `test-results/tag-picker-${width}.png`, fullPage: true });
    await page.keyboard.press('Escape');
    await expect(filters(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Tags/ })).not.toBeFocused();
    const active = page.getByRole('group', { name: 'Active tag filters' });
    await expect(active).toContainText('quiet-ui-tag');
    await expect(row(page, 'Quiet tagged card')).toBeVisible();
    await page.screenshot({ path: `test-results/tag-filters-${width}.png`, fullPage: true });
    await active.getByRole('button', { name: 'Remove quiet-ui-tag', exact: true }).click();
    await expect(row(page, 'Quiet untagged card')).toBeVisible();
    await expect(active).toHaveCount(0);
    await openFilters(page);
    await page.mouse.click(5, 5);
    await expect(filters(page)).toHaveCount(0);
    await openManager(page);
    await expect(manager(page).getByRole('heading', { level: 2 })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(manager(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Manage tags', exact: true })).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(filters(page)).toHaveCount(0);
    const trigger = page.getByRole('button', { name: /^Tags/ });
    await trigger.press('Enter');
    await expect(filters(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(filters(page)).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await openFilters(page);
  await filters(page).getByRole('searchbox').fill('quiet-ui');
  await filters(page).getByRole('checkbox', { name: /quiet-ui-tag/ }).check();
  await page.keyboard.press('Escape');
  await selectLibraryCategory(page, 'Personas');
  await selectLibraryCategory(page, 'Characters');
  await navigateWorkspace(page, 'Settings');
  await navigateWorkspace(page, 'Libraries');
  await expect(row(page, 'Quiet tagged card')).toBeVisible();
  await expect(row(page, 'Quiet untagged card')).toHaveCount(0);
  await expect(filters(page)).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Active tag filters' })).toContainText('quiet-ui-tag');
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(row(page, 'Quiet untagged card')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Active tag filters' })).toHaveCount(0);
});

test('reviews a cross-page tag batch once, counts each character once, and preserves editor drafts', async ({ page }) => {
  await login(page);
  const ids: string[] = [];
  let revision = (await library(page)).revision;
  for (let index = 0; index < 55; index++) {
    const created = await command(page, '/library/tags', { revision, name: `Bulk tag ${String(index).padStart(2, '0')}` });
    ids.push(created.id); revision = created.revision;
  }
  const keep = await command(page, '/library/tags', { revision, name: 'Keep in draft' });
  const character = await command(page, '/library', {
    revision: keep.revision, kind: 'characters', data: fields('Bulk editor'), tagIds: ids.slice(0, 7),
  });
  await row(page, 'Bulk editor').getByRole('heading').getByRole('button').click();
  await page.getByLabel('Character description').fill('Keep this draft through cleanup.');
  await page.getByRole('tab', { name: 'Lore & tags' }).click();
  for (const name of ['Bulk tag 07', 'Keep in draft']) {
    await chooser(page).getByRole('searchbox').fill(name);
    await chooser(page).getByRole('checkbox', { name, exact: true }).check();
  }
  await openManager(page);
  const catalog = manager(page), usage = catalog.getByRole('combobox', { name: 'Filter by character usage' });
  const selectPage = catalog.getByRole('checkbox', { name: 'Select page' });
  const setUsage = async (label: string) => {
    await usage.click(); await catalog.getByRole('option', { name: label, exact: true }).click();
  };
  await catalog.getByRole('searchbox').fill('Bulk tag');
  const listBounds = () => catalog.locator('.tag-catalog').evaluate(node => {
    const { top, bottom } = node.getBoundingClientRect();
    return { top, bottom };
  });
  for (const width of [1440, 761, 760, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const bounds = await listBounds();
    await catalog.getByRole('checkbox', { name: 'Bulk tag 00', exact: true }).check();
    await expect(catalog.getByRole('button', { name: 'Rename', exact: true })).toBeEnabled();
    expect(await listBounds()).toEqual(bounds);
    await selectPage.check();
    const selectAll = catalog.getByRole('button', { name: 'Select all 55 matches' });
    await expect(selectAll).toBeEnabled();
    expect(await listBounds()).toEqual(bounds);
    await selectAll.click();
    await catalog.getByRole('button', { name: 'Next tags', exact: true }).click();
    await expect(catalog.getByRole('status')).toHaveText('55 selected (50 off this page)');
    expect(await listBounds()).toEqual(bounds);
    await catalog.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(catalog.getByRole('status')).toHaveText('0 selected');
    expect(await listBounds()).toEqual(bounds);
    await catalog.getByRole('button', { name: 'Previous tags', exact: true }).click();
  }
  await page.setViewportSize({ width: 1280, height: 844 });
  await selectPage.check();
  await expect(catalog.getByRole('status')).toHaveText('50 selected');
  await catalog.getByRole('button', { name: 'Select all 55 matches' }).click();
  await catalog.getByRole('button', { name: 'Next tags' }).click();
  await expect(catalog.getByRole('status')).toHaveText('55 selected (50 off this page)');
  await catalog.getByRole('button', { name: 'Clear', exact: true }).click();

  await setUsage('Used once');
  await expect(catalog.locator('.tag-catalog-row')).toHaveCount(7);
  await selectPage.check();
  await setUsage('Unused');
  await expect(catalog.locator('.tag-catalog-row')).toHaveCount(48);
  await catalog.getByRole('checkbox', { name: 'Bulk tag 07' }).check();
  await expect(catalog.getByRole('status')).toHaveText('8 selected (7 off this page)');
  const start = catalog.getByRole('button', { name: 'Delete 8 tags' });
  const review = page.getByRole('dialog', { name: 'Delete 8 tags?' });
  const requests: { revision: number; tagIds: string[] }[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/library/tags/delete' && request.method() === 'POST') requests.push(request.postDataJSON());
  });
  await start.click();
  await expect(review.getByRole('listitem')).toHaveText(['Bulk tag 00', 'Bulk tag 01', 'Bulk tag 02', 'Bulk tag 03', 'Bulk tag 04', 'And 3 more']);
  await expect(review).toContainText('removed from 1 character.');
  await review.getByRole('button', { name: 'Cancel' }).click();
  expect(requests).toHaveLength(0);
  await start.click();
  await review.getByRole('button', { name: 'Delete 8 tags' }).click();
  await expect(catalog.getByText('Deleted 8 tags.', { exact: true })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].tagIds).toEqual(ids.slice(0, 8));
  await catalog.getByRole('button', { name: 'Close tag manager' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row(page, 'Bulk editor')).toContainText('Keep this draft through cleanup.');
  const saved = await library(page);
  expect(saved.characterTags.filter(link => link.characterId === character.id).map(link => link.tagId)).toEqual([keep.id]);
  expect(saved.tags.filter(tag => ids.includes(tag.id))).toHaveLength(47);

  // A concurrent assignment changes the impact of an already-open review.
  await openManager(page);
  await catalog.getByRole('searchbox').fill('Bulk tag 08');
  await selectPage.check();
  const deleteOne = catalog.getByRole('button', { name: 'Delete 1 tag' });
  await deleteOne.click();
  const singleReview = page.getByRole('dialog', { name: 'Delete 1 tag?' });
  await expect(singleReview).toContainText('No characters use the selected tags.');
  await command(page, `/library/characters/${character.id}/tags`, { revision: saved.revision, tagIds: [keep.id, ids[8]] }, 'PUT');
  await expect(singleReview).toHaveCount(0);
  await expect(catalog.getByText('The library changed. Review your selection again before deleting.')).toBeVisible();
  await deleteOne.click();
  await expect(singleReview).toContainText('removed from 1 character.');
  await expect(singleReview.getByRole('listitem')).toHaveText(['Bulk tag 08']);
  await singleReview.getByRole('button', { name: 'Cancel' }).click();
  expect(requests).toHaveLength(1);
});

test('retains a failed batch and reconciles a lost delete acknowledgement in the Russian character editor', async ({ page }, testInfo) => {
  await login(page);
  const ids: string[] = [];
  let revision = (await library(page)).revision;
  for (let i = 1; i <= 6; i++) {
    const tag = await command(page, '/library/tags', { revision, name: `Проверка удаления ${i}` });
    ids.push(tag.id); revision = tag.revision;
  }
  const character = await command(page, '/library', { revision, kind: 'characters', data: fields('Лиса'), tagIds: ids });
  await command(page, '/library', { revision: (await library(page)).revision, kind: 'characters', data: fields('Сова'), tagIds: ids.slice(0, 2) });
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload(); await navigateWorkspace(page, 'Библиотека');
  await selectLibraryCategory(page, 'Персонажи', 'Разделы библиотеки');
  await row(page, 'Лиса').getByRole('heading').getByRole('button').click();
  await page.getByLabel('Описание персонажа', { exact: true }).fill('Сохранённый черновик');
  await page.getByRole('tab', { name: 'Лор и теги' }).click();
  await page.getByRole('button', { name: 'Управление тегами', exact: true }).click();
  const catalog = page.getByRole('dialog', { name: 'Управление тегами' });
  await catalog.getByRole('searchbox').fill('Проверка удаления');
  await catalog.getByRole('checkbox', { name: 'Выбрать страницу' }).check();
  await page.setViewportSize({ width: 390, height: 844 });
  const start = catalog.getByRole('button', { name: 'Удалить 6 тегов' });
  await start.click();
  const review = page.getByRole('dialog', { name: 'Удалить 6 тегов?' });
  await expect(review).toContainText('у 2 персонажей');
  await expect(review.getByRole('listitem')).toHaveText(['Проверка удаления 1', 'Проверка удаления 2', 'Проверка удаления 3', 'Проверка удаления 4', 'Проверка удаления 5', 'И ещё 1']);
  await page.screenshot({ path: testInfo.outputPath('russian-phone-confirmation.png') });
  let attempts = 0;
  await page.route('**/api/library/tags/delete', async route => {
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 503, json: { message: 'Synthetic write failure' } });
    const saved = await route.fetch(); expect(saved.ok()).toBe(true);
    await route.abort('failed');
  });
  const confirm = review.getByRole('button', { name: 'Удалить 6 тегов' });
  await confirm.click();
  await expect(catalog.getByRole('alert')).toHaveText('Synthetic write failure');
  expect((await library(page)).tags.filter(tag => ids.includes(tag.id))).toHaveLength(6);
  await start.click(); await confirm.click();
  await expect(catalog.getByText('Удалено 6 тегов.')).toBeVisible();
  expect(attempts).toBe(2);
  await catalog.getByRole('button', { name: 'Закрыть управление тегами' }).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(row(page, 'Лиса')).toContainText('Сохранённый черновик');
  const snapshot = await library(page);
  expect(snapshot.tags.some(tag => ids.includes(tag.id))).toBe(false);
  expect(snapshot.characterTags.some(link => link.characterId === character.id)).toBe(false);
});
