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

test('groups repeated validation failures and shows Russian compatibility notices across themes', async ({ page }, testInfo) => {
  await start(page);
  const before = await library(page);
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await navigateWorkspace(page, 'Библиотека');
  await selectLibraryCategory(page, 'Персонажи', 'Разделы библиотеки');
  const input = libraryImportInput(page, 'Импортировать персонажа');
  const invalid = { ...card, data: { ...card.data, character_book: { entries: entries.map(e => ({ ...e, use_regex: 'false' })) } } };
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
    await input.setInputFiles(json(card));
    await page.getByRole('button', { name: /Замечания о совместимости/ }).click();
    const dialog = page.getByRole('dialog', { name: /Замечания о совместимости/ });
    await expect(dialog).toContainText('7 записях');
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
