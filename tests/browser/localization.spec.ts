import { expectCurrentWorkspace, navigateWorkspace } from './workspace-navigation';
import { openNewChatSettings, openBlankChatFixture } from './chat-tools';
import { expect, type Page } from '@playwright/test';
import { test } from './isolated-app';
import { readFile } from 'node:fs/promises';
import type { ChatSnapshot } from '../../src/shared/contracts';
import { englishPack, extendTranslation, languagePackSchema, languageStatusSchema, validateTranslations } from '../../src/shared/localization';
import { selectLibraryCategory } from './library-card-helpers';

const russian = { formatVersion: 1, locale: 'ru', nativeName: 'Русский', direction: 'ltr', messages: {
  'application_settings.interface': 'Интерфейс', 'language.heading': 'Язык', 'language.select': 'Язык интерфейса',
  'app.story': 'История', 'app.libraries': 'Библиотеки', 'app.settings': 'Настройки',
  'libraries.chat_title': 'Название истории',
  'editor_actions.save': 'Сохранить',
  'libraries.import': 'Импорт: {{value}}', 'interface.prompt_preset': 'промпт',
  'libraries.import_short': 'Импортировать',
  'library-sorting.added_newest': 'Добавлены: сначала самые новые записи',
  'color_picker.title': 'Выбор цвета', 'color_picker.hue': 'Оттенок',
  'errors.this_response_is_no_longer_active': 'Этот ответ уже завершён.',
} };

for (const width of [1440, 390, 320]) test(`imports partial packs with actionable reports and retains incompatible entries at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await signIn(page);
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  const key = 'repair_review.approved_unchanged_after_model_check_reused_without';
  const source = { ...russian, messages: { ...russian.messages,
    [key]: '{{value}} одобрено {{value2}} {{value3}}{{value4}}{{value5}}',
    'language.template': 'Скачать {{unexpected}}',
    'counts.turns_one': '{{count}} ход', 'counts.turns_other': '{{count}} ходов',
  } };
  await importRussianPack(page, Buffer.from(JSON.stringify(source)));
  const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
  await expect(warning).toContainText('Language file saved with incompatible entries.');
  await warning.getByRole('button', { name: 'Dismiss', exact: true }).click();
  const review = page.getByRole('button', { name: /4 incompatible translations/ });
  const report = page.getByRole('dialog', { name: /4 incompatible translations/ });
  await review.click();
  await expect(report.locator('li')).toHaveCount(4);
  await expect(report.getByText(key, { exact: true })).toBeVisible();
  await expect(report).toContainText('Expected: {{value}}, {{value2}}, {{value3}}, {{value4}}. Found: {{value}}, {{value2}}, {{value3}}, {{value4}}, {{value5}}.');
  await expect(report).toContainText('counts.turns_few, counts.turns_many');
  await page.keyboard.press('Escape');
  await expect(review).not.toBeFocused();
  expect(await page.request.get('/api/localization/ru').then(response => response.json())).toEqual(source);
  await chooseLanguage(page, 'Interface language', 'Русский');
  await expect(page.getByRole('heading', { name: 'Язык', exact: true })).toBeVisible();
  const actions = await openLanguageActions(page);
  await expect(actions.getByRole('menuitem', { name: 'Download translation template', exact: true })).toBeVisible();
  const language = page.getByRole('region', { name: 'Язык', exact: true });
  const fallbackWarning = language.getByText('missing text uses English', { exact: false });
  await expect(fallbackWarning).toContainText(`${Object.keys(russian.messages).length} of ${Object.keys(englishPack.messages).length} translations`);
  const downloading = page.waitForEvent('download');
  await actions.getByRole('menuitem', { name: 'Download extended translation', exact: true }).click();
  const path = await (await downloading).path();
  if (!path) throw new Error('Missing exported pack');
  const exported = languagePackSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  expect(exported.messages).toMatchObject(source.messages);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await review.click();
  await report.screenshot({ path: testInfo.outputPath(`partial-language-report-${width}.png`) });
  await page.keyboard.press('Escape');
  await page.reload();
  await navigateWorkspace(page, 'Настройки');
  await page.getByRole('button', { name: 'Интерфейс', exact: true }).click();
  await expect(review).toBeVisible();
  await page.getByLabel('Import language file', { exact: true }).setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{bad JSON') });
  await expect(page.getByRole('alert')).toContainText('not valid JSON');
  await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toHaveCount(0);
  expect(await page.request.get('/api/localization/ru').then(response => response.json())).toEqual(source);
  const fixed = { ...source, messages: { ...source.messages,
    [key]: englishPack.messages[key], 'language.template': 'Скачать шаблон',
    'counts.turns_few': '{{count}} хода', 'counts.turns_many': '{{count}} ходов',
  } };
  await importRussianPack(page, Buffer.from(JSON.stringify(extendTranslation(languagePackSchema.parse(fixed)))));
  await expect(review).toHaveCount(0);
  await openLanguageActions(page);
  await expect(page.getByRole('menuitem', { name: 'Скачать шаблон', exact: true })).toBeVisible();
  await expect(fallbackWarning).toHaveCount(0);
  await page.keyboard.press('Escape');
  await chooseLanguage(page, 'Язык интерфейса', 'English');
});

test('paginates large incompatibility reports without losing entries', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await signIn(page);
  const installed = await page.request.post('/api/localization/import', {
    headers: { Origin: new URL(page.url()).origin },
    data: { pack: russian, expectedRevision: null },
  });
  expect(installed.ok(), await installed.text()).toBe(true);
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  const keys = Object.keys(englishPack.messages).slice(0, 25);
  const pack = { ...russian, messages: Object.fromEntries(keys.map(key => [key, '{{unexpected}}'])) };
  await page.getByLabel('Import language file', { exact: true }).setInputFiles({ name: 'ru.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(pack)) });
  await page.getByRole('button', { name: 'Replace language file', exact: true }).click();
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss', exact: true }).click();
  await page.getByRole('button', { name: /25 incompatible translations/ }).click();
  const report = page.getByRole('dialog', { name: /25 incompatible translations/ });
  await expect(report.locator('li')).toHaveCount(20);
  await report.getByRole('button', { name: 'Next issues', exact: true }).click();
  await expect(report.locator('li')).toHaveCount(5);
  await expect(report.getByText(keys[24], { exact: true })).toBeVisible();
  await report.getByRole('button', { name: 'Previous issues', exact: true }).click();
  await expect(report.locator('li')).toHaveCount(20);
  expect(await page.request.get('/api/localization/ru').then(response => response.json())).toEqual(pack);
});

async function importRussianPack(page: Page, buffer: Buffer) {
  const status = languageStatusSchema.parse(await page.request.get('/api/localization').then(response => response.json()));
  const saved = page.waitForResponse(response => response.url().endsWith('/api/localization/import') && response.request().method() === 'POST');
  await page.getByLabel('Import language file', { exact: true }).setInputFiles({ name: 'ru.json', mimeType: 'application/json', buffer });
  if (status.languages.some(language => language.locale === 'ru' && language.custom)) {
    await page.getByRole('button', { name: 'Replace language file', exact: true }).click();
  }
  expect((await saved).ok()).toBe(true);
}

async function signIn(page: Page) {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
}

async function openLanguageActions(page: Page) {
  await page.getByRole('button', { name: 'Language file actions', exact: true }).click();
  return page.getByRole('menu', { name: 'Language file actions', exact: true });
}

async function chooseLanguage(page: Page, label: string, language: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: language, exact: true }).click();
}

for (const width of [1440, 390, 320]) test(`runtime packs localize live controls, preserve the composer draft and fall back safely at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  await signIn(page);
  const headers = { Origin: new URL(page.url()).origin };
  const library = await page.request.get('/api/library').then(response => response.json());
  if (!library.connections.length) {
    const endpoint = await page.request.get('/__test/endpoint').then(response => response.json());
    const created = await page.request.post('/api/library', { headers, data: { revision: library.revision, kind: 'connections', data: { name: 'Localization mock', endpoint: endpoint.endpoint, model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} } } });
    expect(created.ok()).toBe(true);
    await page.reload();
  }
  await navigateWorkspace(page, 'Libraries');
  await openBlankChatFixture(page);
  await openNewChatSettings(page);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByLabel('Your next turn').fill('Keep this composer draft exactly.');
  const chatId = await page.evaluate(() => localStorage.getItem('roleplay-chat'));
  const savedBefore = await page.request.get(`/api/chats/${chatId}`).then(response => response.json() as Promise<ChatSnapshot>);
  const preview = async () => {
    const result = await page.request.post(`/api/chats/${chatId}/preview`, { headers, data: { revision: savedBefore.revision, inspection: true, text: 'Keep this composer draft exactly.' } });
    expect(result.ok()).toBe(true);
    return result.json();
  };
  const inputBefore = await preview();
  await expect(page.locator('.topbar').getByRole('combobox')).toHaveCount(0);
  if (width <= 800) {
    await page.getByRole('button', { name: /Chat details$/ }).click();
    await expect(page.getByRole('combobox', { name: /interface language/i })).toHaveCount(0);
    await page.getByRole('button', { name: /Chat details$/ }).click();
  }
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  await openLanguageActions(page);
  await expect(page.getByRole('menuitem', { name: 'Download extended translation', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await importRussianPack(page, Buffer.from(JSON.stringify(russian)));
  await chooseLanguage(page, 'Interface language', 'Русский');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect(page.getByRole('heading', { name: 'Язык', exact: true })).toBeVisible();
  // Missing translation is a readable English fallback, not an internal key.
  const actions = await openLanguageActions(page);
  await expect(actions.getByRole('menuitem', { name: 'Download translation template', exact: true })).toBeVisible();
  const installedBefore = await page.request.get('/api/localization/ru').then(response => response.json());
  const downloading = page.waitForEvent('download');
  await actions.getByRole('menuitem', { name: 'Download extended translation', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('ru.json');
  const path = await download.path();
  if (!path) throw new Error('Translation download was not saved');
  const bytes = await readFile(path);
  const extended = languagePackSchema.parse(JSON.parse(bytes.toString('utf8')));
  expect(extended).toMatchObject(russian);
  expect(extended.messages['language.template']).toBe(englishPack.messages['language.template']);
  expect(extended.messages['counts.turns_few']).toBe('{{count}} turns');
  expect(extended.messages['counts.turns_many']).toBe('{{count}} turns');
  expect(validateTranslations(extended).issues).toEqual([]);
  expect(await page.request.get('/api/localization/ru').then(response => response.json())).toEqual(installedBefore);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`extended-translation-${width}.png`) });
  await importRussianPack(page, bytes);
  expect(await page.request.get('/api/localization/ru').then(response => response.json())).toEqual(extended);
  await navigateWorkspace(page, 'История');
  await expect(page.getByLabel('Your next turn')).toHaveValue('Keep this composer draft exactly.');
  expect(await page.request.get(`/api/chats/${chatId}`).then(response => response.json())).toEqual(savedBefore);
  expect(await preview()).toEqual(inputBefore);
  await navigateWorkspace(page, 'Библиотеки');
  await selectLibraryCategory(page, 'Connections');
  const sorting = page.getByRole('combobox', { name: 'Sort connections', exact: true });
  await expect(sorting.locator('.select-label')).toHaveText('Добавлены: сначала самые новые записи');
  expect(await sorting.evaluate(button => {
    const arrow = button.querySelector('svg');
    return arrow !== null && arrow.getBoundingClientRect().right <= button.getBoundingClientRect().right;
  })).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`localized-sorting-${width}.png`) });
  await selectLibraryCategory(page, 'Prompts');
  const importPrompt = page.getByRole('button', { name: 'Импорт: промпт', exact: true });
  await expect(importPrompt.getByText('Импортировать', { exact: true })).toBeVisible();
  await selectLibraryCategory(page, 'Personas');
  await page.getByRole('button', { name: 'New persona', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Unsaved persona name');
  const editorSave = page.getByRole('button', { name: 'Сохранить', exact: true });
  await expect(editorSave).toBeInViewport();
  await expect(editorSave).toHaveAttribute('title', 'Сохранить');
  await page.getByRole('button', { name: 'Speech color', exact: true }).click();
  const colorPicker = page.getByRole('dialog', { name: 'Выбор цвета', exact: true });
  await expect(colorPicker.getByRole('slider', { name: 'Оттенок', exact: true })).toBeVisible();
  await colorPicker.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`localized-${width}.png`) });
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expectCurrentWorkspace(page, 'Библиотеки');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Unsaved persona name');
  await navigateWorkspace(page, 'Настройки');
  await page.getByRole('dialog', { name: 'Leave editor?', exact: true }).getByRole('button', { name: 'Leave editor', exact: true }).click();
  await page.getByRole('button', { name: 'Интерфейс', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Язык интерфейса', exact: true })).toHaveText('Русский');
  await chooseLanguage(page, 'Язык интерфейса', 'English');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('failed language requests preserve the previous selection and stored errors translate when the language changes', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  await page.route('**/api/localization/ru', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }), { times: 1 });
  await chooseLanguage(page, 'Interface language', 'Русский');
  await expect(page.getByRole('alert')).toContainText('Languages could not be loaded');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('combobox', { name: 'Interface language', exact: true })).toHaveText('English');
  const status = languageStatusSchema.parse(await page.request.get('/api/localization').then(response => response.json()));
  const installed = status.languages.find(item => item.locale === 'ru');
  const saved = await page.request.post('/api/localization/import', { headers: { Origin: new URL(page.url()).origin }, data: { pack: russian, expectedRevision: installed?.custom ? installed.revision : null } });
  expect(saved.ok()).toBe(true);
  await page.waitForResponse(response => response.url().endsWith('/api/localization/reload') && response.ok());
  await chooseLanguage(page, 'Interface language', 'Русский');
  await chooseLanguage(page, 'Язык интерфейса', 'English');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await chooseLanguage(page, 'Interface language', 'Русский');
  await page.route('**/api/logout', route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: 'This response is no longer active.', localized: { key: 'errors.this_response_is_no_longer_active', fallback: 'This response is no longer active.' } }) }), { times: 1 });
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Этот ответ уже завершён.');
  const active = languageStatusSchema.parse(await page.request.get('/api/localization').then(response => response.json())).languages.find(pack => pack.locale === 'ru')!;
  const updated = await page.request.post('/api/localization/import', { headers: { Origin: new URL(page.url()).origin }, data: {
    expectedRevision: active.revision, pack: { ...russian, messages: { ...russian.messages, 'errors.this_response_is_no_longer_active': 'Ответ завершён.' } },
  } });
  expect(updated.ok()).toBe(true);
  await expect(page.getByRole('alert')).toHaveText('Ответ завершён.', { timeout: 10_000 });
});
