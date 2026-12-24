import { expect, type Page } from '@playwright/test';
import { test } from './isolated-app';
import { libraryImportInput, selectLibraryCategory } from './library-card-helpers';
import { navigateWorkspace } from './workspace-navigation';
import { cardPng, quadrantPicture } from '../support/pictures';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import type { LibrarySnapshot } from '../../src/shared/library';

const entries = Array.from({ length: 7 }, (_, id) => ({ id, enabled: true, insertion_order: id, keys: ['door'], content: 'The door opens.' }));
const card = { spec: 'chara_card_v3', data: { name: 'Keeper', alternate_greetings: null, character_book: { entries } } };
const json = (value: unknown) => ({ name: 'test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });
async function library(page: Page): Promise<LibrarySnapshot> { return page.request.get('/api/library').then(r => r.json()); }

async function start(page: Page) {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Characters');
}

test('reviews missing V3 fields before importing the PNG, a standalone book and personas', async ({ page }) => {
  await start(page);
  const before = await library(page);
  await libraryImportInput(page, 'Import character').setInputFiles({
    name: 'keeper.png', mimeType: 'image/png', buffer: cardPng(await quadrantPicture(), card, 'ccv3'),
  });
  await page.getByRole('button', { name: /Compatibility notices/ }).click();
  const notices = page.getByRole('dialog', { name: /Compatibility notices/ });
  await expect(notices.getByRole('listitem')).toHaveCount(3);
  await expect(notices).toContainText('7 entries');
  await expect(notices).toContainText('literally');
  await notices.getByRole('button', { name: 'Dismiss' }).click();
  expect((await library(page)).revision).toBe(before.revision);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Keeper', exact: true })).toBeVisible();
  const saved = await library(page);
  const keeper = saved.characters.find(c => c.name === 'Keeper');
  expect(keeper).toMatchObject({ alternate_greetings: [], source: card });
  expect(saved.characterPictures.some(p => p.characterId === keeper?.id)).toBe(true);
  expect(saved.lorebooks.find(b => b.id === keeper?.lorebookId)?.entries.map(e => e.useRegex)).toEqual(Array(7).fill(false));
  await selectLibraryCategory(page, 'Lorebooks');
  await libraryImportInput(page, 'Lorebook JSON file').setInputFiles(json({ spec: 'lorebook_v3', data: { name: 'Gate', entries } }));
  await page.getByRole('button', { name: 'Import reviewed lorebook' }).click();
  await expect(page.getByRole('heading', { name: 'Gate', exact: true })).toBeVisible();
  await selectLibraryCategory(page, 'Personas');
  await libraryImportInput(page, 'Import persona').setInputFiles(json({ personas: { a: 'Visitor', b: 'Historian' } }));
  await expect(page.getByRole('heading', { name: 'Visitor', exact: true })).toBeVisible();
  expect((await library(page)).personas).toEqual(expect.arrayContaining(['Visitor', 'Historian'].map(name => expect.objectContaining({ name, description: '' }))));
});

const invalidBook = { entries: Array.from({ length: 150 }, (_, id) => ({
  id, keys: [false], content: false, enabled: 'true', insertion_order: '0', case_sensitive: 'false',
  priority: '1', selective: 'true', secondary_keys: [false], constant: 'false', position: 99, use_regex: 'false',
})) };

test('keeps the Library usable while a rejected import has many errors', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page);
  const input = libraryImportInput(page, 'Import character');
  await input.setInputFiles(json(card));
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const saved = page.getByRole('heading', { name: 'Keeper', exact: true });
  await expect(saved).toBeVisible();
  const before = await library(page);
  await input.setInputFiles(json({ ...card, data: { ...card.data, character_book: invalidBook } }));
  const alert = page.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(saved).toBeInViewport({ ratio: 1 });
  const details = alert.getByRole('button', { name: 'Review import errors' });
  await details.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Import errors' });
  const issues = dialog.getByRole('listitem');
  await expect(issues).toHaveCount(11);
  await expect(issues.filter({ hasText: 'position' })).toContainText('1–150');
  await expect(issues.last()).not.toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('heading')).toBeFocused();
  await dialog.locator('.warning-dialog-body').press('End');
  await expect(issues.last()).toBeInViewport();
  await expect(dialog.getByRole('button', { name: 'Dismiss' })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(details).toBeFocused();
  await input.setInputFiles(json(card));
  await expect(page.getByRole('heading', { name: 'Review Keeper' })).toBeVisible();
  await expect(alert).toHaveCount(0);
  expect((await library(page)).revision).toBe(before.revision);
});

test('selects a replacement for a broken card from the error and restores filters after the first import', async ({ page }) => {
  await start(page);
  const tags = page.getByRole('button', { name: 'Tags', exact: true });
  await expect(tags).toHaveCount(0);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 670 });
    const file = { name: 'keeper-broken.json', mimeType: 'application/json', buffer: Buffer.from('{bad') };
    await libraryImportInput(page, 'Import character').setInputFiles(file);
    const alert = page.getByRole('alert');
    await expect(alert).toContainText(file.name);
    const choosing = page.waitForEvent('filechooser');
    await alert.getByRole('button', { name: 'Choose another file' }).click();
    await (await choosing).setFiles(json({ name: 'Keeper', description: 'Old lighthouse keeper' }));
    await expect(alert).toHaveCount(0);
    const review = page.getByRole('region', { name: 'Character import', exact: true });
    await expect(review).toContainText('Keeper');
    await review.getByRole('button', { name: width === 1280 ? 'Cancel' : 'Import', exact: true }).click();
  }
  await expect(tags).toBeVisible();
  await expect(page.getByRole('article').filter({ hasText: 'Keeper' })).toHaveCount(1);
});

test('bounds a long import failure even when the response has no structured issues', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page);
  const message = Array.from({ length: 100 }, (_, i) => `entries.${i}.position: Choose a valid value.`).join('; ');
  await page.route('**/library/characters/preview', route => route.fulfill({ status: 400, json: { message } }));
  await libraryImportInput(page, 'Import character').setInputFiles(json(card));
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('test.json');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(alert.getByRole('button', { name: 'Choose another file' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'New character', exact: true })).toBeInViewport({ ratio: 1 });
  const text = alert.getByRole('paragraph');
  await expect(text).toHaveText(message);
  await text.press('End');
  await expect.poll(() => text.evaluate(node => node.scrollTop > 0 && node.scrollTop + node.clientHeight >= node.scrollHeight - 1)).toBe(true);
});

test('reviews field errors for standalone lorebooks and memory presets independently', async ({ page }) => {
  await start(page);
  const before = await library(page);
  const details = page.getByRole('button', { name: 'Review import errors' });
  const dialog = page.getByRole('dialog', { name: 'Import errors' });
  await selectLibraryCategory(page, 'Lorebooks');
  await libraryImportInput(page, 'Lorebook JSON file').setInputFiles(json(invalidBook));
  await details.click();
  await expect(dialog).toContainText('1–150 — position');
  await dialog.getByRole('button', { name: 'Dismiss' }).click();
  await selectLibraryCategory(page, 'Memory presets');
  await expect(details).toHaveCount(0);
  await libraryImportInput(page, 'Import memory preset').setInputFiles(json({}));
  await details.click();
  await expect(dialog).toContainText('minTail');
  await expect(dialog).toContainText('batchSize');
  await expect(dialog).not.toContainText('position');
  expect((await library(page)).revision).toBe(before.revision);
});

test('groups repeated validation failures and shows Russian compatibility notices across themes', async ({ page }, testInfo) => {
  await start(page);
  const before = await library(page);
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await navigateWorkspace(page, 'Библиотека');
  await selectLibraryCategory(page, 'Персонажи', 'Разделы библиотеки');
  const input = libraryImportInput(page, 'Импортировать персонажа');
  const invalid = { ...card, data: { ...card.data, character_book: { entries: entries.map(e => ({ ...e, use_regex: 'false' })) } } };
  const legacy = { ...card, data: { ...card.data, character_book: { entries: entries.map(e => ({ ...e, position: e.id ? '1' : '' })) } } };
  const versions = cardPng(cardPng(await quadrantPicture(), legacy, 'ccv3'), card, 'ccv3');
  for (const theme of themeSchema.options) {
    const url = '/api/application/appearance';
    const state = appearanceStatusSchema.parse(await page.request.get(url).then(r => r.json()));
    if (theme !== state.settings.theme) {
      const response = await page.request.put(url, { headers: { Origin: new URL(page.url()).origin }, data: { revision: state.revision, settings: { ...state.settings, theme } } });
      expect(response.ok()).toBe(true);
    }
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await input.setInputFiles(json(invalid));
    const error = page.getByRole('alert').filter({ hasText: 'use_regex' });
    await expect(error).toContainText('1–7');
    await expect(error).toContainText('без кавычек');
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 840 });
      await error.screenshot({ path: testInfo.outputPath(`${theme}-error-${width}.png`) });
    }
    await input.setInputFiles(json({ ...card, data: { ...card.data, character_book: invalidBook } }));
    const details = page.getByRole('button', { name: 'Показать ошибки импорта' });
    const errors = page.getByRole('dialog', { name: 'Ошибки импорта' });
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 640 });
      await expect(details).toBeInViewport({ ratio: 1 });
      await details.focus();
      await page.screenshot({ path: testInfo.outputPath(`${theme}-summary-${width}.png`) });
      await details.press('Enter');
      await expect(errors).toContainText('Записи лорбука 1–150 — position');
      await expect(errors.getByRole('button', { name: 'Закрыть' })).toBeInViewport({ ratio: 1 });
      await errors.screenshot({ path: testInfo.outputPath(`${theme}-errors-${width}.png`) });
      await page.keyboard.press('Escape');
    }
    await input.setInputFiles({ name: 'versions.png', mimeType: 'image/png', buffer: versions });
    await page.getByRole('button', { name: /Замечания о совместимости/ }).click();
    const dialog = page.getByRole('dialog', { name: /Замечания о совместимости/ });
    await expect(dialog).toContainText('7 записях');
    await expect(dialog).toContainText('первую версию с ключом «ccv3»');
    await expect(dialog).toContainText('после данных персонажа');
    await expect(dialog).toContainText('use_regex');
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 840 });
      await expect(dialog.getByRole('button', { name: 'Закрыть' })).toBeInViewport();
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await dialog.screenshot({ path: testInfo.outputPath(`${theme}-notices-${width}.png`) });
    }
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  }
  expect((await library(page)).revision).toBe(before.revision);
});
