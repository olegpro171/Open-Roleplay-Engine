import { expectCurrentWorkspace, navigateWorkspace } from './workspace-navigation';
import { expect, test, type Page } from '@playwright/test';
import { languageStatusSchema } from '../../src/shared/localization';
import { z } from 'zod';
import { englishMessages } from '../../src/shared/localization-en';
import { russianMessages } from '../../src/shared/localization-ru';
import { pngChunk } from '../support/pictures';
import { defaultContextPreset } from '../../src/shared/context';
import { defaultPrompt } from '../../src/shared/library';
import { selectLibraryCategory } from './library-card-helpers';

async function openTool(page: Page, name: string) {
  const toggle = page.getByRole('button', { name: /О чате$/ });
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await page.getByRole('button', { name, exact: true }).click();
}

test('complete built-in languages omit the English fallback warning', async ({ page }) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  await navigateWorkspace(page, 'Settings');
  const languageStatus = page.waitForResponse(response => response.ok() && response.url().endsWith('/api/localization/reload'));
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  await languageStatus;
  const englishLanguage = page.getByRole('region', { name: 'Language', exact: true });
  const selector = englishLanguage.getByRole('combobox', { name: 'Interface language', exact: true });
  await expect(selector).toHaveText('English');
  await expect(englishLanguage).not.toContainText('missing text uses English');
  await selector.click();
  await page.getByRole('option', { name: 'Русский', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect(page.getByRole('region', { name: 'Язык', exact: true })).not.toContainText('Переведено');
});

test('chat sorting fits every localized option and its checkmark without resizing on selection', async ({ page }) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();

  async function checkLayout(language: typeof englishMessages | typeof russianMessages) {
    const sortName = language['libraryActions.sort.chats'];
    const sort = page.getByRole('combobox', { name: sortName, exact: true });
    const menu = page.getByRole('listbox', { name: sortName, exact: true });
    const search = page.getByRole('searchbox', { name: language['libraryActions.search.chats'], exact: true });
    const selectedLabel = sort.locator('.select-label');
    let desktopWidth = 0;
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await sort.press('ArrowDown');
      const options = menu.getByRole('option');
      await expect(options).toHaveCount(8);
      const labels = await options.allTextContents();
      const initial = (await sort.boundingBox())!;
      const searchBox = (await search.boundingBox())!;
      const menuWidth = (await menu.boundingBox())!.width;
      expect(initial.height).toBe(searchBox.height);
      expect(initial.x + initial.width).toBeLessThanOrEqual(width);
      if (width === 1440) desktopWidth = initial.width;
      for (const label of labels) {
        await menu.getByRole('option', { name: label, exact: true }).click();
        await expect(selectedLabel).toHaveText(label);
        const dimensions = await selectedLabel.evaluate(node => ({ available: node.clientWidth, text: node.scrollWidth }));
        expect(dimensions.available, `${label} at ${width}px`).toBeGreaterThanOrEqual(dimensions.text);
        expect((await sort.boundingBox())!.width).toBe(initial.width);
        await sort.press('ArrowDown');
        const checked = menu.getByRole('option', { name: label, exact: true, selected: true });
        await expect(checked.locator('svg')).toBeVisible();
        const lines = await checked.locator('.select-option-text').evaluate(node => {
          const text = document.createRange();
          text.selectNodeContents(node);
          return text.getClientRects().length;
        });
        expect(lines, `Checked option “${label}” at ${width}px`).toBe(1);
        const menuBox = (await menu.boundingBox())!;
        expect(menuBox.width).toBe(menuWidth);
        expect(menuBox.x).toBeGreaterThanOrEqual(0);
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width);
        expect(menuBox.x + menuBox.width, `Menu right edge at ${width}px`).toBeCloseTo(initial.x + initial.width, 1);
      }
      await sort.press('Escape');
    }
    return desktopWidth;
  }

  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Chats');
  const englishWidth = await checkLayout(englishMessages);
  await page.setViewportSize({ width: 1440, height: 900 });
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
  await page.getByRole('option', { name: 'Русский', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await navigateWorkspace(page, 'Библиотека');
  expect(await checkLayout(russianMessages)).toBeGreaterThan(englishWidth);
});

for (const width of [1440, 390, 320]) test(`built-in Russian needs no import and preserves chat input at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const status = languageStatusSchema.parse(await page.request.get('/api/localization').then(response => response.json()));
  expect(status.languages.find(pack => pack.locale === 'ru')).toMatchObject({ custom: false, translationIssues: [] });
  const library = z.object({ revision: z.number().int() }).parse(await page.request.get('/api/library').then(response => response.json()));
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const headers = { Origin: 'http://127.0.0.1:4173' };
  const connection = await page.request.post('/api/library', { headers, data: { revision: library.revision, kind: 'connections', data: {
    name: `Russian mock ${width}`, endpoint, model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {},
  } } }).then(response => response.json());
  const libraryRevision = async () => z.object({ revision: z.number().int() }).parse(await page.request.get('/api/library').then(response => response.json())).revision;
  const character = await page.request.post('/api/library', { headers, data: { revision: await libraryRevision(), kind: 'characters', data: {
    name: 'Literal character', description: 'Literal description', personality: 'Literal personality',
    scenario: 'Literal scenario', mes_example: 'Literal examples', first_mes: '',
  } } }).then(response => response.json());
  const prompt = await page.request.post('/api/library', { headers, data: { revision: await libraryRevision(), kind: 'prompts', data: {
    ...defaultPrompt, name: `Literal prompt ${width}`, blocks: [
      { id: 'literal', name: 'Turn 2 · input', kind: 'text', enabled: true, role: 'system', text: 'Literal instruction' },
      ...defaultPrompt.blocks,
    ],
  } } }).then(response => response.json());
  const chat = await page.request.post('/api/chats', { headers, data: {
    title: `Literal story ${width}`, targetInputTokens: 10000, connectionId: connection.id, promptId: prompt.id,
    characterId: character.id, personaId: null, contextPresetId: 'default-context',
  } }).then(response => response.json());
  expect(typeof chat.id).toBe('string');
  const initial = z.object({ revision: z.number().int() }).parse(await page.request.get(`/api/chats/${chat.id}`).then(response => response.json()));
  const history = await page.request.put(`/api/__test/transcripts/${chat.id}`, { headers, data: { revision: initial.revision, turns: [
    { user: '', assistant: 'Literal greeting', complete: true },
    { user: 'Literal input', assistant: 'Literal response', complete: true },
  ] } });
  expect(history.ok(), await history.text()).toBe(true);
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), chat.id);
  await page.reload();
  const draft = 'Keep this original story text. Не переводить.';
  await page.getByLabel('Your next turn').fill(draft);
  const saved = z.object({ revision: z.number().int() }).parse(await page.request.get(`/api/chats/${chat.id}`).then(response => response.json()));
  const preview = async () => {
    const response = await page.request.post(`/api/chats/${chat.id}/preview`, { headers, data: { revision: saved.revision, inspection: true, text: draft } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const before = await preview();
  expect(before.body.messages.length).toBeGreaterThan(0);
  if (width <= 800) await page.getByRole('button', { name: /Chat details$/ }).click();
  await page.locator('.context-dropdown > summary').click();
  await page.getByRole('button', { name: 'Prompt peek', exact: true }).click();
  await expect(page.locator('.prompt-message.draft > summary')).toContainText('Unsent input');
  await expect(page.locator('.prompt-message.history > summary')).toHaveText([
    /Turn 1 · response/, /Turn 2 · input/, /Turn 2 · response/,
  ]);
  await page.getByRole('button', { name: 'Close peek', exact: true }).click();
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
  await page.getByRole('option', { name: 'Русский', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect(page.getByRole('heading', { name: 'Язык', exact: true })).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Размер текста чата', exact: true })).toHaveAttribute('aria-valuetext', '100%');
  const appearancePreview = page.getByRole('region', { name: 'Предпросмотр текста чата', exact: true });
  await expect(appearancePreview.locator('.part.user .direct-speech')).toHaveText('— Вы знаете девочку у вагона?');
  await expect(appearancePreview.locator('.part.assistant .direct-speech')).toHaveText('— Моя сестра. Взяла с меня слово, что я выброшу этот снимок.');
  await page.screenshot({ path: testInfo.outputPath(`russian-settings-${width}.png`) });
  await appearancePreview.screenshot({ path: testInfo.outputPath(`russian-chat-preview-${width}.png`) });
  await page.getByRole('button', { name: 'Цвет речи персонажа по умолчанию', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Выбор цвета', exact: true });
  const pickerPreview = picker.getByRole('region', { name: 'Предпросмотр текста чата', exact: true });
  await expect(pickerPreview.locator('.part.user .direct-speech')).toHaveText('— Куда дальше?');
  await expect(pickerPreview.locator('.part.assistant .direct-speech')).toHaveText('— Наверх. Смотри под ноги.');
  await picker.getByRole('button', { name: 'Закрыть', exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await navigateWorkspace(page, 'История');
  await expect(page.getByLabel('Ваш следующий ход')).toHaveValue(draft);
  expect((await preview()).body).toEqual(before.body);
  await page.screenshot({ path: testInfo.outputPath(`russian-story-${width}.png`) });
  if (width <= 800) await page.getByRole('button', { name: /О чате$/ }).click();
  await page.getByRole('button', { name: 'Просмотр промпта', exact: true }).click();
  const peek = page.getByRole('dialog', { name: 'Просмотр промпта', exact: true });
  await expect(peek.locator('.prompt-message.history > summary')).toHaveText([
    /Ход 1 · ответ/, /Ход 2 · ввод/, /Ход 2 · ответ/,
  ]);
  await expect(peek.locator('.prompt-message.draft > summary')).toContainText('Неотправленный текст');
  const profile = peek.locator('.prompt-message.character');
  await expect(profile.locator('summary')).toHaveText([/Персонаж/]);
  await profile.locator('summary').click();
  await expect(profile.locator('.prose')).toHaveText('Character profile: Literal character\nLiteral description\n\nPersonality:\nLiteral personality\n\nScenario:\nLiteral scenario\n\nExample dialogue:\nLiteral examples');
  await expect(peek.locator('.prompt-message.prompt > summary').first()).toContainText('Turn 2 · input');
  await peek.locator('.prompt-message.draft > summary').click();
  await expect(peek.locator('.prompt-message.draft .prose')).toHaveText(draft);
  await peek.locator('.prompt-message.draft').scrollIntoViewIfNeeded();
  expect(await peek.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath(`russian-prompt-peek-${width}.png`) });
  await page.getByRole('button', { name: 'Закрыть просмотр промпта', exact: true }).click();
  await openTool(page, 'Просмотр памяти');
  await expect(page.getByRole('button', { name: 'Подготовить чат', exact: true })).toBeVisible();
  await expect(page.getByText('Активные сводки', { exact: true }).locator('..').getByRole('definition')).toHaveText('0');
  await expect(page.locator('.budget')).not.toContainText('active summaries');
  await page.screenshot({ path: testInfo.outputPath(`russian-memory-${width}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Вернуться в чат', exact: true }).click();
  await openTool(page, 'Инспектор запросов');
  await expect(page.getByRole('heading', { name: 'Инспектор запросов', exact: true, level: 1 })).toBeVisible();
  await navigateWorkspace(page, 'Библиотека');
  for (const category of ['Чаты', 'Персонажи', 'Лорбуки', 'Промпты', 'Подключения', 'Пресеты памяти', 'Персоны']) {
    await selectLibraryCategory(page, category, 'Разделы библиотеки');
    await expect(page.getByRole('group', { name: 'Действия библиотеки', exact: true })).toBeVisible();
    if (category === 'Промпты') await page.screenshot({ path: testInfo.outputPath(`russian-library-prompts-${width}.png`) });
  }
  await page.getByRole('button', { name: 'Новая персона', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Новая персона', exact: true })).toBeVisible();
  await page.getByLabel('Имя', { exact: true }).fill('Literal persona name');
  await expect(page.getByRole('button', { name: 'Сохранить', exact: true })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath(`russian-editor-${width}.png`) });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.reload();
  await expectCurrentWorkspace(page, 'Библиотека');
  await expect(page.getByLabel('Имя', { exact: true })).toHaveValue('Literal persona name');
  await navigateWorkspace(page, 'История');
  await page.getByRole('dialog', { name: 'Выйти из редактора?', exact: true })
    .getByRole('button', { name: 'Выйти из редактора', exact: true }).click();
  await expect(page.getByLabel('Ваш следующий ход')).toHaveValue(draft);
});

for (const [locale, labels] of [['ru', russianMessages], ['en', englishMessages]] as const) {
  test(`import warnings explain invalid files in ${locale}`, async ({ page }) => {
    const session = await page.request.get('/api/session').then(response => response.json());
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
    await page.evaluate(locale => localStorage.setItem('ore-interface-language', locale), locale);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await navigateWorkspace(page, labels['app.libraries']);
    const library = () => page.request.get('/api/library').then(response => response.json());
    const before = await library();
    const prompt = labels['libraries.import'].replace('{{value}}', labels['interface.prompt_preset']);
    const memory = labels['libraries.import'].replace('{{value}}', labels['interface.context_preset']);
    const lorebook = labels['lorebook_editor.lorebook_json_file'];
    const character = labels['character_import.import_character'];
    const textError = labels['validation.type'].replace('{{expected}}', labels['validation.type_string']);
    const numberError = labels['validation.type'].replace('{{expected}}', labels['validation.type_number']);
    async function expectFileWarning(input: string, source: string, explanation: string) {
      await page.getByLabel(input, { exact: true }).setInputFiles({
        name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(source),
      });
      await expect(page.getByRole('alert')).toHaveText(explanation);
      await expect(page.getByRole('dialog', { name: labels['warning.title'] })).toHaveCount(0);
    }
    for (const [category, input, source, explanation] of [
      ['labels.library.prompts', prompt, '{"name":"Sample"}', labels['library_import.invalid_prompt_field'].replace('{{field}}', 'blocks')],
      ['labels.library.prompts', prompt, 'null', labels['library_import.invalid_prompt']],
      ['labels.library.prompts', prompt, '{"name":', labels['library_import.invalid_json']],
      ['labels.library.contexts', memory, '{', labels['library_import.invalid_json']],
      ['labels.library.contexts', memory, JSON.stringify({ ...defaultContextPreset, minTail: 'bad' }), `minTail: ${numberError}`],
      ['labels.library.lorebooks', lorebook, '{"name":', labels['library_import.invalid_json']],
      ['labels.library.lorebooks', lorebook, '{"name":"Sample"}', labels['importErrors.lorebook_entries']],
      ['labels.library.lorebooks', lorebook, '{"spec":"lorebook_v3"}', labels['importErrors.lorebook_v3_data']],
      ['labels.library.personas', labels['libraries.import_personas'], '{"name":4}', `name: ${textError}`],
      ['labels.library.characters', character, '{"name":4}', `name: ${textError}`],
    ] as const) {
      await selectLibraryCategory(page, labels[category], labels['libraries.library_categories']);
      await expectFileWarning(input, source, explanation);
    }

    // Intact card metadata, but no image pixels to decode.
    const card = Buffer.from(JSON.stringify({ name: 'Artwork test' })).toString('base64');
    const damaged = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('tEXt', Buffer.from(`chara\0${card}`))]);
    await page.getByLabel(character, { exact: true }).setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: damaged });
    await expect(page.getByRole('alert')).toHaveText(labels['character_import.cancel_and_select_a_card_with_valid']
      .replace('{{message}}', labels['pictures.decode_failed']));
    await expect(page.getByRole('button', { name: labels['character_import.import'], exact: true })).toBeDisabled();
    expect(await library()).toEqual(before);

    await navigateWorkspace(page, labels['app.settings']);
    await page.getByRole('button', { name: labels['application_settings.interface'], exact: true }).click();
    const pack = { formatVersion: 1, locale: 4, nativeName: 'Sample', direction: 'ltr', messages: {} };
    await expectFileWarning(labels['language.import'], JSON.stringify(pack),
      labels['language.invalidType'].replace('{{path}}', 'locale').replace('{{expected}}', labels['validation.type_string']));
  });
}
