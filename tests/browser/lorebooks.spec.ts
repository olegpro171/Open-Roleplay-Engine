import { readFile } from 'node:fs/promises';
import { navigateWorkspace } from './workspace-navigation';
import { dismissWarning } from './warning-dialog';
import { confirmLeaveEditor, openLibraryActions, libraryImportInput, selectLibraryCategory } from './library-card-helpers';
import { chooseParticipant, openChatTool, revealRequestJson, openNewChatSettings, openChatCreation, chooseNewChatCharacter } from './chat-tools';
import { test, expect, type Locator, type Page } from '@playwright/test';
import type { ChatSnapshot, RequestPreview } from '../../src/shared/contracts';
import type { LibrarySnapshot } from '../../src/shared/library';
import { newLorebook, newLoreEntry } from '../../src/shared/lorebook';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';

async function login(page: Page) {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.request.post('/__test/mode', { data: { mode: 'normal' } });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
}
async function choose(page: Page, label: string, name: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name, exact: true }).click();
}
async function library(page: Page): Promise<LibrarySnapshot> {
  return page.request.get('/api/library').then(response => response.json());
}
async function command(page: Page, url: string, data: unknown, method = 'POST') {
  const response = await page.request.fetch(url, { method, headers: { Origin: new URL(page.url()).origin }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
async function books(page: Page) {
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Lorebooks');
}

test('localizes Prompt Peek lore outcomes while keeping entry names and prose literal', async ({ page }, testInfo) => {
  await login(page);
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const connection = await command(page, '/api/library', {
    kind: 'connections', revision: (await library(page)).revision,
    data: { name: 'Lore localization model', endpoint, model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} },
  });
  const content = 'Rika watches the harbor.';
  const book = await command(page, '/api/library', {
    kind: 'lorebooks', revision: (await library(page)).revision,
    data: {
      ...newLorebook(), name: 'Harbor atlas', entries: [
        { ...newLoreEntry('rika'), name: 'Rika', content, placement: 'history', keys: ['harbor'] },
        { ...newLoreEntry('moon'), name: 'Moon', content: 'Moonlight reveals the path.', placement: 'before_note', depth: 7, keys: ['harbor'], secondaryKeys: ['moonlight'], selective: true },
        { ...newLoreEntry('tower'), name: 'Tower', content: 'The tower bell rings at dusk.', placement: 'history', keys: ['tower'] },
        ...Array.from({ length: 49 }, (_, index) => ({
          ...newLoreEntry(`appendix-${index}`), name: `Appendix ${index + 1}`, content: 'Archive note.', placement: 'history', keys: ['archive'],
        })),
      ],
    },
  });
  const chat = await command(page, '/api/chats', {
    title: 'Lore localization story', targetInputTokens: 10_000, connectionId: connection.id, lorebookId: book.id,
    characterId: null, personaId: null,
  });
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), chat.id);
  await page.reload();
  await page.getByLabel('Your next turn').fill('I arrive at the harbor.');
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('button', { name: 'Interface', exact: true }).click();
  await choose(page, 'Interface language', 'Русский');
  await navigateWorkspace(page, 'История');
  await page.locator('.context-dropdown > summary').click();
  await page.getByRole('button', { name: 'Просмотр промпта', exact: true }).click();
  const peek = page.getByRole('dialog', { name: 'Просмотр промпта', exact: true });
  await peek.getByText('Подобранный лор', { exact: true }).click();
  const region = peek.getByRole('region', { name: 'Подобранный лор' });
  const admitted = region.getByRole('group', { name: 'Допущено (1)', exact: true });
  const excluded = region.getByRole('group', { name: 'Исключено (51)', exact: true });
  await expect(admitted.getByText('Оценка токенов')).toBeVisible();
  await expect(admitted.locator('summary').filter({ hasText: 'Rika' })).toHaveAccessibleName(/Rika.*≈ [1-9][\d ]* ток/);
  await admitted.getByText('Rika', { exact: true }).click();
  await expect(admitted.getByText('ключевое слово', { exact: true })).toBeVisible();
  await expect(admitted.getByText(content, { exact: true })).toBeVisible();
  const excludedSummary = excluded.locator(':scope > summary');
  await expect(excluded.getByText('Moon', { exact: true })).toBeHidden();
  await excludedSummary.press('Enter');
  await expect(excluded.getByText('Оценка токенов')).toHaveCount(0);
  const rowBounds = await excluded.locator('.lore-outcome > summary').evaluateAll(rows =>
    rows.slice(0, 2).map(row => ({ top: row.getBoundingClientRect().top, bottom: row.getBoundingClientRect().bottom })));
  const gap = rowBounds[1].top - rowBounds[0].bottom;
  expect(gap).toBeGreaterThan(0);
  expect(gap).toBeLessThanOrEqual(10);
  for (const [name, reason] of [['Moon', 'дополнительное условие'], ['Tower', 'нет совпадения']]) {
    const entry = excluded.getByRole('group').filter({ has: page.getByText(name, { exact: true }) });
    const summary = entry.locator(':scope > summary');
    await expect(summary).toHaveText(name);
    await summary.click();
    await expect(entry.getByText(reason, { exact: true })).toBeVisible();
    if (name === 'Moon') await expect(entry).toContainText('Перед заметкой автора, система, глубина 0');
  }
  await excluded.getByRole('button', { name: 'Следующая страница' }).click();
  await expect(excluded.getByText('Appendix 49', { exact: true })).toBeVisible();
  await expect(admitted.getByText(content, { exact: true })).toBeVisible();

  const readAppearance = async () => appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
  const originalAppearance = await readAppearance();
  try {
    for (const theme of themeSchema.options) {
      const { revision, settings } = await readAppearance();
      await command(page, '/api/application/appearance', { revision, settings: { ...settings, theme } }, 'PUT');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await peek.locator('.peek-lore').evaluate(section => section.scrollIntoView({ block: 'center' }));
        expect(await peek.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        await peek.locator('.peek-lore').screenshot({ path: testInfo.outputPath(`localized-lore-${theme}-${width}.png`) });
      }
    }
  } finally {
    const { revision, settings } = await readAppearance();
    await command(page, '/api/application/appearance', { revision, settings: { ...settings, theme: originalAppearance.settings.theme } }, 'PUT');
  }
});

test('edits a shared book, prefills a character default, inspects immutable lore and chooses None', async ({ page }) => {
  await login(page);
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const connection = await command(page, '/api/library', { revision: (await library(page)).revision, kind: 'connections', data: { name: 'Lore browser model', endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} } });
  await books(page);
  await page.getByRole('button', { name: 'New lorebook', exact: true }).click();
  await page.getByLabel('Book name', { exact: true }).fill('Moon Gate atlas');
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  await page.getByLabel('Entry name', { exact: true }).fill('Moon Gate memory');
  await page.getByLabel('Primary keys', { exact: true }).fill(' MoonGate, Silver Hall\n,, harbor,  \nBell Tower \n');
  await page.getByLabel('Secondary keys', { exact: true }).fill(' crescent, moonlight\n, silver \n');
  await page.getByLabel('Require a secondary-key match', { exact: true }).check();
  const content = page.getByRole('textbox', { name: 'Lore content', exact: true });
  await content.fill('@@additional_keys secret phrase\n\nHello world');
  await expect(content).toHaveAccessibleDescription(/≈ 2 tok\./, { timeout: 3_000 });
  await content.fill('@@role system\n@@@depth 3\n\nHello\n\n![secret map](https://example.test/map.png)');
  await expect(content).toHaveAccessibleDescription(/≈ 1 tok\./);
  await content.fill('@@activate');
  await expect(content).toHaveAccessibleDescription(/≈ 0 tok\./);
  const loreText = 'The Moon Gate is sealed with a silver crescent.';
  await content.fill('@@role system\n\n' + loreText);
  await page.getByText('Entry comment', { exact: true }).click();
  await page.getByLabel('Entry comment', { exact: true }).fill('Never send this human-only comment.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const bookRow = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Moon Gate atlas', exact: true }) });
  await expect(bookRow.getByText('1 entry', { exact: true })).toBeVisible();
  const savedEntry = (await library(page)).lorebooks.find(book => book.name === 'Moon Gate atlas')?.entries[0];
  expect(savedEntry?.keys).toEqual(['MoonGate', 'Silver Hall', 'harbor', 'Bell Tower']);
  expect(savedEntry?.secondaryKeys).toEqual(['crescent', 'moonlight', 'silver']);
  await bookRow.getByRole('heading').getByRole('button').click();
  await expect(page.getByLabel('Primary keys', { exact: true })).toHaveValue('MoonGate\nSilver Hall\nharbor\nBell Tower');
  await expect(page.getByLabel('Secondary keys', { exact: true })).toHaveValue('crescent\nmoonlight\nsilver');
  // The unconditional directive is now the editable role, separate from prose.
  expect(savedEntry).toMatchObject({ role: 'system', content: loreText });
  await expect(content).toHaveValue(loreText);
  await page.getByText('Priority and placement', { exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Lore entry role' })).toHaveText(/^system$/i);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await (await openLibraryActions(page, bookRow)).getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  const copyRow = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Moon Gate atlas copy', exact: true }) });
  await expect(copyRow).toBeVisible();
  const copiedLibrary = await library(page);
  const originalBook = copiedLibrary.lorebooks.find(book => book.name === 'Moon Gate atlas');
  const copiedBook = copiedLibrary.lorebooks.find(book => book.name === 'Moon Gate atlas copy');
  expect(copiedBook?.id).not.toBe(originalBook?.id);
  expect(copiedBook?.entries[0]?.id).not.toBe(originalBook?.entries[0]?.id);
  await (await openLibraryActions(page, copyRow)).getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.locator('.confirmation-dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(copyRow).toHaveCount(0);
  await selectLibraryCategory(page, 'Characters');
  await page.getByRole('button', { name: 'New character', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Moon keeper');
  await page.getByLabel('Character description', { exact: true }).fill('Keeper of the city gate.');
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await choose(page, 'Default lorebook', 'Moon Gate atlas');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await selectLibraryCategory(page, 'Chats');
  await openChatCreation(page);
  await chooseNewChatCharacter(page, 'Moon keeper');
  await page.getByRole('button', { name: 'Start chat', exact: true }).click();
  await openNewChatSettings(page);
  await expect(page.getByLabel('Chat title')).toHaveValue('Moon keeper');
  await expect(page.getByRole('combobox', { name: 'Lorebook', exact: true })).toContainText('Moon Gate atlas');
  await page.getByLabel('Chat title').fill('Lore browser story');
  await choose(page, 'Connection', 'Lore browser model');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByLabel('Your next turn').fill('I approach Silver Hall in the moonlight.');
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Request inspector');
  await page.getByRole('tab', { name: 'Context', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Resolved lore' }).getByRole('group', { name: 'Admitted (1)', exact: true }).getByText('Moon Gate memory', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Request', exact: true }).click();
  const body = await revealRequestJson(page);
  await expect(body).toHaveValue(/silver crescent/);
  await expect(body).not.toHaveValue(/@@role/);
  await expect(body).not.toHaveValue(/human-only/);
  await navigateWorkspace(page, 'Story');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Your next turn')).toBeEnabled();
  const snapshot = await library(page);
  const chat = snapshot.chats.find(item => item.title === 'Lore browser story');
  expect(chat).toBeDefined();
  if (!chat) throw new Error('Missing browser chat.');
  const chatState = (): Promise<ChatSnapshot> => page.request.get(`/api/chats/${chat.id}`).then(response => response.json());
  await expect.poll(async () => (await chatState()).generations[0]?.status).toBe('succeeded');
  const saved = await chatState();
  expect(saved.settings.connectionId).toBe(connection.id);
  const generation = saved.generations[0];
  if (!generation) throw new Error('Missing saved generation.');
  const historical: RequestPreview = await page.request.get(`/api/chats/${chat.id}/generations/${generation.id}/request`).then(response => response.json());
  expect(historical?.lore?.outcomes.some(entry => entry.text.includes('silver crescent'))).toBe(true);
  await books(page);
  await (await openLibraryActions(page, bookRow)).getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const deletion = page.getByRole('dialog', { name: 'Delete library item?', exact: true });
  const linkedItems = deletion.getByRole('region', { name: 'Linked items', exact: true });
  await expect(linkedItems.getByText('Moon keeper', { exact: true })).toBeVisible();
  await expect(linkedItems.getByText('Lore browser story', { exact: true })).toBeVisible();
  await expect(deletion.getByRole('radio', { name: 'Clear selections', exact: true })).toBeChecked();
  await expect(deletion.getByRole('button', { name: 'Unlink and delete', exact: true })).toBeEnabled();
  await deletion.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(deletion).toHaveCount(0);
  expect(saved.settings.lorebookId).toBe(originalBook?.id);
  expect((await library(page)).characters.find(card => card.name === 'Moon keeper')?.lorebookId).toBe(saved.settings.lorebookId);
  const afterCancel = await chatState();
  expect(afterCancel.settings.lorebookId).toBe(saved.settings.lorebookId);
  await bookRow.getByRole('heading').getByRole('button').click();
  await page.getByLabel('Lore content', { exact: true }).fill('The Moon Gate now bears a golden sun.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Request inspector');
  await page.getByRole('button', { name: 'Inspect request', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: /succeeded/ }).first().click();
  await page.getByRole('tab', { name: 'Context', exact: true }).click();
  const region = page.getByRole('region', { name: 'Resolved lore' });
  await region.getByRole('group', { name: 'Admitted (1)', exact: true }).getByText('Moon Gate memory', { exact: true }).click();
  await expect(region).toContainText('silver crescent');
  await expect(region).not.toContainText('golden sun');
  const after = await chatState();
  expect(after.generations[0]?.request).toEqual(saved.generations[0]?.request);
  expect(await page.request.get(`/api/chats/${chat.id}/generations/${generation.id}/request`).then(response => response.json())).toEqual(historical);
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Chat settings');
  await chooseParticipant(page, 'Character', null);
  await expect(page.getByRole('combobox', { name: 'Lorebook', exact: true })).toContainText('Moon Gate atlas');
  await choose(page, 'Lorebook', 'None selected');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Your next turn' })).toBeVisible();
  const unlinked = await chatState();
  expect(unlinked.settings.lorebookId).toBeNull();
  expect(unlinked.turns).toEqual(after.turns);
  expect(unlinked.generations[0]?.request).toEqual(saved.generations[0]?.request);
  await page.locator('.context-dropdown > summary').click();
  await page.getByRole('button', { name: 'Prompt peek', exact: true }).click();
  const peek = page.getByRole('dialog', { name: 'Prompt peek', exact: true });
  await expect(peek.getByRole('region', { name: 'Assembled prompt', exact: true })).toBeVisible();
  await expect(peek.getByText('Resolved lore', { exact: true })).toHaveCount(0);
});

test('keeps recovery instructions with a stale lorebook review until the file is selected again', async ({ page }) => {
  await login(page); await books(page);
  const file = { name: 'harbor.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ name: 'Harbor', entries: [] })) };
  const chooser = page.getByLabel('Lorebook JSON file');
  const importButton = page.getByRole('button', { name: 'Import reviewed lorebook', exact: true });
  await chooser.setInputFiles(file);
  await expect(importButton).toBeEnabled();
  await command(page, '/api/library/tags', { revision: (await library(page)).revision, name: 'library-change-during-lorebook-review' });
  await dismissWarning(page, 'The library changed. Select the file again to review the import.');
  await expect(importButton).toBeDisabled();
  await expect(importButton).toHaveAccessibleDescription(/Select the file again/);
  await expect(page.getByRole('status').filter({ hasText: 'Select the file again' })).toBeVisible();
  await chooser.setInputFiles(file);
  await expect(importButton).toBeEnabled();
  await expect(page.getByText('Select the file again', { exact: false })).toHaveCount(0);
});

test('reviews separate and embedded imports and retries a lost import acknowledgement without duplication', async ({ page }) => {
  await login(page); await books(page);
  const raw = { name: 'Imported harbor atlas', entries: { '17': { uid: 17, key: ['harbor'], keysecondary: [], content: 'The harbor bell rings at dusk.', comment: 'Harbor bell', constant: false, disable: false, order: 1, position: 1, probability: 50, useProbability: true, group: 'unsupported-group' } } };
  await page.getByLabel('Lorebook JSON file').setInputFiles({ name: 'harbor.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(raw)) });
  await expect(page.getByRole('heading', { name: 'Review Imported harbor atlas' })).toBeVisible();
  await expect(page.locator('.lore-import-review')).toContainText('Enabled 1/1');
  await page.locator('.lore-import-review').getByText(/Compatibility notices/).click();
  const notices = page.getByRole('dialog', { name: /Compatibility notices/ });
  await expect(notices).toContainText('earlier or more often');
  await expect(notices).toContainText('group');
  await notices.getByRole('button', { name: 'Dismiss', exact: true }).click();
  const before = (await library(page)).lorebooks.length;
  const commands: unknown[] = [];
  await page.route('**/api/library/lorebooks/import', async route => { commands.push(route.request().postDataJSON()); await route.fetch(); await route.abort('failed'); });
  await page.getByRole('button', { name: 'Import reviewed lorebook', exact: true }).click();
  await dismissWarning(page, 'Could not reach the server. Check your connection and try again.');
  await expect(page.getByRole('button', { name: 'Retry reviewed import', exact: true })).toBeEnabled();
  await expect.poll(async () => (await library(page)).lorebooks.length).toBe(before + 1);
  await page.unroute('**/api/library/lorebooks/import');
  await page.route('**/api/library/lorebooks/import', async route => { commands.push(route.request().postDataJSON()); await route.continue(); });
  await page.getByRole('button', { name: 'Retry reviewed import', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Review Imported harbor atlas' })).toHaveCount(0);
  expect(commands).toHaveLength(2); expect(commands[1]).toEqual(commands[0]);
  expect((await library(page)).lorebooks.length).toBe(before + 1);
  const imported = (await library(page)).lorebooks.find(book => book.name === 'Imported harbor atlas');
  expect(imported).toBeDefined();
  if (!imported) throw new Error('Missing imported book.');
  const exported = await page.request.get(`/api/library/lorebooks/${imported.id}/export`).then(response => response.json());
  expect(exported.entries['0']).toMatchObject({ uid: 0, key: ['harbor'], content: raw.entries['17'].content, disable: false });
  expect(exported.entries['0']).not.toHaveProperty('group');
  expect(imported.source?.raw).toEqual(raw);
  await selectLibraryCategory(page, 'Characters');
  const character = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Imported harbor keeper', description: 'The keeper waits.', personality: '', scenario: '', first_mes: '', mes_example: '', character_book: { name: 'Embedded harbor book', entries: [{ keys: ['bell'], content: 'The bell is bronze.', enabled: true, insertion_order: 0, extensions: {} }], extensions: {} } } };
  await libraryImportInput(page, 'Import character').setInputFiles({ name: 'keeper.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(character)) });
  await expect(page.locator('.character-import-review')).toContainText("Imported harbor keeper's lorebook");
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.locator('.character-import-review')).toHaveCount(0);
  const keeper = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Imported harbor keeper', exact: true }) });
  await expect(keeper).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toHaveCount(0);
  await keeper.getByRole('heading').getByRole('button').click();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Default lorebook', exact: true })).toContainText("Imported harbor keeper's lorebook");
  await page.getByRole('button', { name: 'Open book', exact: true }).click();
  await expect(page.getByLabel('Book name', { exact: true })).toHaveValue("Imported harbor keeper's lorebook");
  await expect(page.getByLabel('Lore content', { exact: true })).toHaveValue('The bell is bronze.');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const legacySource = { ...character, data: { ...character.data, name: 'Legacy harbor keeper' } };
  const legacy = await command(page, '/api/library', { kind: 'characters', revision: (await library(page)).revision, data: { name: 'Legacy harbor keeper', description: 'Existing editable description.', personality: '', scenario: '', first_mes: '', mes_example: '', source: legacySource } });
  const beforeExtraction = (await library(page)).lorebooks.length;
  await selectLibraryCategory(page, 'Characters');
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Legacy harbor keeper', exact: true }) }).getByRole('heading').getByRole('button').click();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  await page.getByRole('button', { name: 'Extract embedded lorebook', exact: true }).click();
  const extractedName = "Legacy harbor keeper's lorebook";
  await expect(page.getByLabel('Book name', { exact: true })).toHaveValue(extractedName);
  await expect(page.getByLabel('Lore content', { exact: true })).toHaveValue('The bell is bronze.');
  await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toHaveCount(0);
  const afterExtraction = await library(page);
  expect(afterExtraction.lorebooks.length).toBe(beforeExtraction + 1);
  const extracted = afterExtraction.lorebooks.find(book => book.name === extractedName);
  expect(extracted).toBeDefined();
  const linked = afterExtraction.characters.find(item => item.id === legacy.id);
  expect(linked?.description).toBe('Existing editable description.');
  expect(linked?.lorebookId).toBe(extracted?.id);
});

async function inspectExchange(page: Page, stage: string, region: Locator) {
  const readAppearance = async () => appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
  const original = await readAppearance();
  const viewport = page.viewportSize();
  try {
    for (const theme of themeSchema.options) {
      const { revision, settings } = await readAppearance();
      await command(page, '/api/application/appearance', { revision, settings: { ...settings, theme } }, 'PUT');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await region.scrollIntoViewIfNeeded();
        expect(await region.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        await region.screenshot({ path: test.info().outputPath(`exchange-${stage}-${theme}-${width}.png`) });
      }
    }
  } finally {
    const { revision, settings } = await readAppearance();
    await command(page, '/api/application/appearance', { revision, settings: { ...settings, theme: original.settings.theme } }, 'PUT');
    if (viewport) await page.setViewportSize(viewport);
  }
}

test('reviews an archived book before extraction and replays an uncertain acknowledgement only once', async ({ page }) => {
  test.setTimeout(60_000);
  await login(page);
  await navigateWorkspace(page, 'Libraries');
  const name = 'Archive keeper';
  const before = await library(page);
  const source = { spec: 'chara_card_v2', data: { name, character_book: { entries: [
    { keys: ['dock'], enabled: true, insertion_order: 0, content: 'Old dock.', position: '10' },
  ] } } };
  const card = await command(page, '/api/library', { kind: 'characters', revision: before.revision,
    data: { name, description: 'New keeper.', personality: '', scenario: '', first_mes: '', mes_example: '', source } });
  await selectLibraryCategory(page, 'Characters');
  await page.getByRole('button', { name, exact: true }).click();
  await page.getByRole('tab', { name: 'Lore & tags', exact: true }).click();
  const extract = page.getByRole('button', { name: 'Extract embedded lorebook', exact: true });
  const confirmation = page.getByRole('dialog', { name: 'Extract embedded lorebook' });
  await extract.click();
  await expect(confirmation).toContainText('"10"');
  await inspectExchange(page, 'extract', confirmation);
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  expect((await library(page)).lorebooks).toEqual(before.lorebooks);
  await extract.click();
  await expect(confirmation).toBeVisible();
  await command(page, '/api/library/tags', { revision: (await library(page)).revision, name: 'change-during-extraction' });
  const conflict = page.getByRole('dialog', { name: 'Warning', exact: true });
  await expect(conflict).toContainText('The library changed');
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  await conflict.getByRole('button', { name: /Use current text and tags/ }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  expect((await library(page)).lorebooks).toEqual(before.lorebooks);
  const commands: unknown[] = [];
  await page.route('**/api/library/characters/' + card.id + '/extract', async route => {
    if (route.request().method() === 'POST') {
      commands.push(route.request().postDataJSON());
      if (commands.length === 1) {
        await route.fetch();
        await route.abort('failed');
        return;
      }
    }
    await route.continue();
  });
  await extract.click();
  await confirmation.getByRole('button', { name: 'Extract embedded lorebook' }).click();
  await dismissWarning(page, 'Could not reach the server. Check your connection and try again.');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.getByLabel('Name', { exact: true })).toBeDisabled();
  const retry = page.getByRole('button', { name: 'Retry extraction' });
  await inspectExchange(page, 'retry', retry.locator('..'));
  await page.setViewportSize({ width: 390, height: 760 });
  await retry.click();
  await expect(page.getByLabel('Book name', { exact: true })).toHaveValue(name + "'s lorebook");
  await expect(page.getByLabel('Entry enabled', { exact: true })).toBeDisabled();
  expect(commands).toHaveLength(2);
  expect(commands[0]).toEqual(commands[1]);
  expect((await library(page)).lorebooks).toHaveLength(before.lorebooks.length + 1);
});

test('normalizes a card and a standalone book, corrects disabled placement and downloads the exact reviewed export', async ({ page }) => {
  test.setTimeout(90_000);
  await login(page);
  await books(page);
  const before = await library(page);
  const invalid = Buffer.concat([Buffer.from('{"name":"'), Buffer.from([0xff]), Buffer.from('","entries":[]}')]);
  await page.getByLabel('Lorebook JSON file').setInputFiles({ name: 'encoding.json', mimeType: 'application/json', buffer: invalid });
  await expect(page.getByText(/invalid UTF-8 text/)).toBeVisible();
  expect((await library(page)).revision).toBe(before.revision);
  await selectLibraryCategory(page, 'Characters');
  const name = 'Northern keeper';
  const title = name + "'s lorebook";
  const source = { spec: 'chara_card_v3', character_book: { entries: [] }, data: { name, description: 'The harbor.', alternate_greetings: 'A greeting.', tags: ['North'],
    extensions: { private_setting: 'omitted' }, character_book: { token_budget: '4096', entries: [
      { name: 'Lost dock', content: 'Docks.', position: '10', keys: ['pier'], enabled: true, insertion_order: 1 },
      { name: 'The bell', content: 'A bell.', position: 3, keys: ['bell'], enabled: true, insertion_order: 2, extensions: { group: 'group', custom_flag: true } },
    ] } } };
  await libraryImportInput(page, 'Import character').setInputFiles({ name: 'card.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(source)) });
  const review = page.locator('.character-import-review');
  await expect(review).toContainText('Enabled 1/2');
  await expect(review).toContainText('"10"');
  await expect(review).toContainText('earlier or more often');
  await expect(review).not.toContainText('data.character_book');
  await review.getByRole('button', { name: /Compatibility notices/ }).click();
  const notices = page.getByRole('dialog', { name: /Compatibility notices/ });
  await expect(notices).toContainText('data.character_book');
  await expect(notices).toContainText('extensions.custom_flag');
  await inspectExchange(page, 'notices', notices);
  await notices.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await inspectExchange(page, 'import', review);
  await page.setViewportSize({ width: 390, height: 760 });
  await review.getByRole('radio', { name: 'Skip tags' }).check();
  await review.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(review).toHaveCount(0);
  expect((await library(page)).characters.find(item => item.name === name)?.source).toEqual(source);
  await page.setViewportSize({ width: 1280, height: 800 });
  await selectLibraryCategory(page, 'Lorebooks');
  await page.getByRole('button', { name: title, exact: true }).click();
  await expect(page.getByLabel('Entry name', { exact: true })).toHaveValue('Lost dock');
  const enabled = page.getByLabel('Entry enabled', { exact: true });
  await expect(enabled).toBeDisabled();
  await expect(enabled).not.toBeChecked();
  await expect(page.locator('.lore-entry-select[aria-pressed="true"]')).toContainText('Disabled · Choose a placement');
  await inspectExchange(page, 'disabled', page.locator('.lore-entry-writing'));
  await page.getByText('Priority and placement', { exact: true }).click();
  await choose(page, 'Lore entry placement', 'Before Author’s note');
  await expect(page.getByRole('combobox', { name: 'Lore entry role' })).toHaveCount(0);
  await expect(page.getByText(/even when its text is empty/)).toBeVisible();
  await inspectExchange(page, 'note', page.locator('.lore-entry-editor details[open]:has([aria-label="Lore entry placement"])'));
  await expect(enabled).not.toBeChecked();
  await enabled.check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const bookCard = page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await expect(bookCard).toBeVisible();
  const saved = (await library(page)).lorebooks.find(item => item.name === title)!;
  expect(saved.entries[0]).toMatchObject({ placement: 'before_note', enabled: true });
  expect(saved.source?.raw).toEqual(source.data.character_book);
  await (await openLibraryActions(page, bookCard)).getByRole('menuitem', { name: 'Export', exact: true }).click();
  const bookDialog = page.getByRole('dialog', { name: 'Export World Info' });
  await expect(bookDialog).toContainText('World Info settings');
  await inspectExchange(page, 'world', bookDialog);
  const download = page.waitForEvent('download');
  await bookDialog.getByRole('button', { name: 'Download JSON' }).click();
  const file = await download;
  const bytes = await readFile(await file.path());
  const world = JSON.parse(bytes.toString());
  expect(world.entries).toMatchObject({ '0': { position: 2, disable: false }, '1': { position: 3 } });
  expect(world.entries['1']).not.toHaveProperty('group');
  await page.getByLabel('Lorebook JSON file').setInputFiles({ name: file.suggestedFilename(), mimeType: 'application/json', buffer: bytes });
  await expect(page.locator('.lore-import-review')).toContainText('Enabled 2/2');
  await page.getByRole('button', { name: 'Cancel import', exact: true }).click();
  await selectLibraryCategory(page, 'Characters');
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const openExport = async () => (await openLibraryActions(page, card)).getByRole('menuitem', { name: /^Export JSON/ }).click();
  await openExport();
  const dialog = page.getByRole('dialog', { name: 'Export Character Card V2' });
  await expect(dialog).toContainText('unsupported extensions');
  await expect(dialog).toContainText('embedded tags');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await openExport();
  await expect(dialog).toBeVisible();
  await inspectExchange(page, 'export', dialog);
  const { id, revision: _revision, ...fields } = saved;
  await command(page, '/api/library/' + id, { kind: 'lorebooks', revision: (await library(page)).revision,
    data: { ...fields, name: 'A newer title' } }, 'PUT');
  await page.setViewportSize({ width: 390, height: 760 });
  const transfer = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download JSON' }).click();
  const character = JSON.parse(await readFile(await (await transfer).path(), 'utf8'));
  expect(character).toMatchObject({ spec: 'chara_card_v2', data: { alternate_greetings: ['A greeting.'], tags: ['North'],
    character_book: { name: title, entries: [{ enabled: true, extensions: { position: 2 } }, { extensions: { position: 3 } }] } } });
  expect(character.data.extensions).not.toHaveProperty('private_setting');
  expect((await library(page)).lorebooks.find(item => item.id === id)?.name).toBe('A newer title');
});

test('keeps the draft when a directive limit blocks saving and allows a corrected entry', async ({ page }) => {
  await login(page);
  await books(page);
  const before = await library(page);
  const name = 'Guarded lore';
  await page.getByRole('button', { name: 'New lorebook', exact: true }).click();
  await page.getByLabel('Book name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  const text = page.getByLabel('Lore content', { exact: true });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const overLimit = '@@dont_activate\n'.repeat(257) + 'Do not disclose.';
  await text.fill(overLimit);
  await save.click();
  const dialog = page.getByRole('dialog', { name: 'Warning', exact: true });
  await expect(dialog.getByRole('alert')).toContainText('256 directive lines');
  await inspectExchange(page, 'limit', dialog);
  await dialog.getByRole('button', { name: 'Dismiss' }).click();
  await expect(text).toHaveValue(overLimit);
  expect((await library(page)).revision).toBe(before.revision);
  const corrected = '@@dont_activate\nDo not disclose.';
  await text.fill(corrected);
  await save.click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  expect((await library(page)).lorebooks.find(b => b.name === name)?.entries[0].content).toBe(corrected);
});

test('preserves regex commas and key boundaries when switching modes and entries', async ({ page }, testInfo) => {
  await login(page);
  await books(page);
  await page.getByRole('button', { name: 'New lorebook', exact: true }).click();
  await page.getByLabel('Book name', { exact: true }).fill('Key editor atlas');
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  await page.getByLabel('Entry name', { exact: true }).fill('Regex commas');
  const primary = page.getByLabel('Primary keys', { exact: true });
  const secondary = page.getByLabel('Secondary keys', { exact: true });
  const regex = page.getByLabel('Use regular expressions', { exact: true });
  await regex.check();
  await primary.fill('gate{1,3}\n[red,blue]+\n  literal, spaces  ');
  await secondary.fill('moon,light\nstar{2,4}');
  await page.getByLabel('Lore content', { exact: true }).fill('The gate opens at moonrise.');
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  await page.getByLabel('Entry name', { exact: true }).fill('Literal keys');
  await primary.fill('gate, tower');
  await secondary.fill('moon, star');
  await regex.check();
  await expect(primary).toHaveValue('gate\ntower');
  await expect(secondary).toHaveValue('moon\nstar');
  await regex.uncheck();
  await page.getByRole('button', { name: /^Regex commas/ }).click();
  await expect(primary).toHaveValue('gate{1,3}\n[red,blue]+\n  literal, spaces  ');
  await expect(secondary).toHaveValue('moon,light\nstar{2,4}');
  await regex.uncheck();
  await expect(primary).toHaveValue('gate{1,3}\n[red,blue]+\n  literal, spaces  ');
  await regex.check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const saved = (await library(page)).lorebooks.find(book => book.name === 'Key editor atlas');
  expect(saved?.entries.map(entry => ({ keys: entry.keys, secondaryKeys: entry.secondaryKeys, useRegex: entry.useRegex }))).toEqual([
    { keys: ['gate{1,3}', '[red,blue]+', '  literal, spaces  '], secondaryKeys: ['moon,light', 'star{2,4}'], useRegex: true },
    { keys: ['gate', 'tower'], secondaryKeys: ['moon', 'star'], useRegex: false },
  ]);
  await page.getByRole('heading', { name: 'Key editor atlas', exact: true }).getByRole('button').click();
  await expect(primary).toHaveValue('gate{1,3}\n[red,blue]+\n  literal, spaces  ');
  await page.getByRole('button', { name: /^Literal keys/ }).click();
  const originalAppearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
  try {
    for (const theme of ['dark', 'light', 'midnight-black', 'porcelain']) {
      const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
      await command(page, '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } }, 'PUT');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await primary.scrollIntoViewIfNeeded();
        await expect(primary).toBeVisible();
        await expect(secondary).toHaveValue('moon\nstar');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.locator('.lore-entry-editor').screenshot({ path: testInfo.outputPath(`${theme}-${width}-keys.png`) });
      }
    }
  } finally {
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    await command(page, '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme: originalAppearance.settings.theme } }, 'PUT');
  }
});

test('keeps unsaved entries on failures and revision conflicts, with bounded editors on a phone', async ({ page }) => {
  await login(page);
  const large = { ...newLorebook(), name: 'Large browser atlas', entries: Array.from({ length: 125 }, (_, i) => ({ ...newLoreEntry(`browser-entry-${i}`), name: `Record ${i}`, keys: [`key-${i}`], content: `Saved detail ${i}.`, insertionOrder: i })) };
  const created = await command(page, '/api/library', { kind: 'lorebooks', revision: (await library(page)).revision, data: large });
  await books(page);
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Large browser atlas', exact: true }) }).getByRole('heading').getByRole('button').click();
  const entries = page.getByRole('group', { name: 'Lorebook entries', exact: true });
  await expect(entries.locator('button[aria-pressed]')).toHaveCount(50);
  await page.getByRole('tab', { name: 'Arrange entries' }).click();
  const acrossPages = entries.getByRole('button', { name: 'Move Record 49 down', exact: true });
  await acrossPages.press('Enter');
  await expect(entries.locator('.lore-entry-row').first()).toContainText('Record 49');
  await expect(acrossPages).toBeFocused();
  await page.getByRole('tab', { name: 'Entries', exact: true }).click();
  await expect(page.getByLabel('Lore content', { exact: true })).toHaveCount(1);
  await page.getByLabel('Search entries', { exact: true }).fill('key-124');
  await page.getByRole('button', { name: /^Record 124/ }).click();
  await page.getByLabel('Lore content', { exact: true }).fill('Unsaved detail survives the failed write.');
  await page.getByLabel('Primary keys', { exact: true }).fill(' key-124, lighthouse\n bell ');
  await page.getByLabel('Entry name', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/lorebook-desktop.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Entry name', { exact: true }).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/lorebook-phone-editor.png' });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.route(`**/api/library/${created.id}`, route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic shared-edit conflict.' }) }));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic shared-edit conflict');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByLabel('Lore content', { exact: true })).toHaveValue('Unsaved detail survives the failed write.');
  await expect(page.getByLabel('Primary keys', { exact: true })).toHaveValue(' key-124, lighthouse\n bell ');
  await page.unroute(`**/api/library/${created.id}`);
  const current = (await library(page)).lorebooks.find(book => book.id === created.id);
  if (!current) throw new Error('Missing large book.');
  const { id: _id, revision: _revision, ...data } = current;
  await command(page, `/api/library/${created.id}`, { kind: 'lorebooks', revision: (await library(page)).revision, data: { ...data, description: 'Changed from another tab.' } }, 'PUT');
  const conflict = page.getByRole('dialog', { name: 'Warning', exact: true });
  await expect(conflict).toContainText('Your unsaved edits remain here');
  await conflict.getByRole('button', { name: 'Dismiss' }).click();
  await page.getByLabel('Search entries', { exact: true }).fill('key-123');
  await page.getByRole('button', { name: /^Record 123/ }).click();
  await expect(page.getByLabel('Lore content', { exact: true })).toHaveValue('Saved detail 123.');
  await page.getByLabel('Search entries', { exact: true }).fill('key-124');
  await page.getByRole('button', { name: /^Record 124/ }).click();
  await expect(page.getByLabel('Lore content', { exact: true })).toHaveValue('Unsaved detail survives the failed write.');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Cancel', exact: true }).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/lorebook-phone.png', fullPage: true });
});

test('keeps the entry navigator readable and independent of the writing area', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await login(page);
  await command(page, '/api/library', {
    kind: 'lorebooks', revision: (await library(page)).revision,
    data: {
      ...newLorebook(), name: 'Scrolling entry atlas',
      entries: Array.from({ length: 65 }, (_, index) => ({
        ...newLoreEntry(`scroll-entry-${index}`), name: `Scroll record ${index}`,
        keys: [`scroll-key-${index}`], insertionOrder: index,
        content: index === 49 ? 'A long lore detail.\n'.repeat(150) : 'A short lore detail.',
      })),
    },
  });
  await books(page);
  await page.getByRole('heading', { name: 'Scrolling entry atlas', exact: true }).getByRole('button').click();
  const list = page.getByRole('group', { name: 'Lorebook entries', exact: true });
  const editor = page.getByRole('region', { name: 'Selected lore entry', exact: true });
  const search = page.getByLabel('Search entries', { exact: true });
  const content = page.getByLabel('Lore content', { exact: true });
  const measure = () => list.evaluate(element => ({
    box: element.getBoundingClientRect().toJSON(), scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
  }));
  const originalAppearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
  try {
    for (const theme of ['dark', 'light', 'midnight-black', 'porcelain']) {
      const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
      await command(page, '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } }, 'PUT');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1440, 801, 800, 776, 775, 477, 476, 390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await search.fill('');
        await search.scrollIntoViewIfNeeded();
        await expect(search).toBeInViewport();
        await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-search.png`) });
        await list.getByRole('button', { name: /^Scroll record 0 / }).click();
        const initial = await measure();
        expect(initial.scrollHeight).toBeGreaterThan(initial.clientHeight);
        const entryBox = await editor.boundingBox();
        expect(initial.box.width).toBeGreaterThan(220);
        if ([1440, 800, 776].includes(width)) expect(initial.box.right).toBeLessThan(entryBox!.x);
        else expect(initial.box.bottom).toBeLessThan(entryBox!.y);
        await list.getByRole('button', { name: /^Scroll record 49 / }).click();
        expect(await list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
        await expect(content).toHaveValue('A long lore detail.\n'.repeat(150));
        expect((await measure()).clientHeight).toBe(initial.clientHeight);
        await page.getByRole('button', { name: 'Next page', exact: true }).click();
        await list.getByRole('button', { name: /^Scroll record 64 / }).click();
        await expect(page.getByLabel('Entry name', { exact: true })).toHaveValue('Scroll record 64');
        await expect(content).toHaveValue('A short lore detail.');
        expect((await measure()).clientHeight).toBeLessThanOrEqual(initial.clientHeight);
        await search.fill('scroll-key-64');
        await expect(list.locator('button[aria-pressed]')).toHaveCount(1);
        expect(await list.locator('button[aria-pressed]').evaluate(button => button.getBoundingClientRect().height)).toBeLessThan(200);
        await search.fill('');
        await list.getByRole('button', { name: /^Scroll record 0 / }).click();
        await editor.getByLabel('Entry name', { exact: true }).scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-entries-top.png`) });
        await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
        await editor.getByRole('button', { name: 'Delete entry', exact: true }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-entries-bottom.png`) });
        for (const tab of ['Arrange entries', 'Book settings', 'Entries']) {
          await page.getByRole('tab', { name: tab, exact: true }).click();
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          if (tab !== 'Entries') await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-${tab}.png`) });
        }
      }
    }
  } finally {
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    await command(page, '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme: originalAppearance.settings.theme } }, 'PUT');
  }
});

for (const browserName of ['chromium', 'webkit'] as const) {
  for (const width of [1280, 390]) {
    test.describe(`${browserName} entry selection at ${width}px`, () => {
      test('preserves page and list scrolling after replacing selected entry fields', async ({ playwright, baseURL }, testInfo) => {
        const browser = await playwright[browserName].launch();
        try {
          const context = await browser.newContext({ baseURL, locale: 'en-US', viewport: { width, height: 844 }, isMobile: width === 390, hasTouch: width === 390 });
          const page = await context.newPage();
          await login(page);
          const name = `Scroll preservation atlas ${browserName} ${width}`;
          const shortContent = 'A short saved detail.';
          const longContent = 'A long saved detail.\n'.repeat(150);
          await command(page, '/api/library', {
            kind: 'lorebooks', revision: (await library(page)).revision,
            data: {
              ...newLorebook(), name,
              entries: Array.from({ length: 50 }, (_, index) => ({
                ...newLoreEntry(`preserved-scroll-${index}`), name: `Anchored record ${index}`,
                keys: [`anchor-${index}`], insertionOrder: index,
                content: index === 47 ? longContent : shortContent,
              })),
            },
          });
          await books(page);
          await page.getByRole('heading', { name, exact: true }).getByRole('button').click();
          const list = page.getByRole('group', { name: 'Lorebook entries', exact: true });
          const scroller = page.locator(width > 800 ? '.library-panel' : 'main.library-layout');
          const originalAppearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
          try {
            for (const theme of ['dark', 'light', 'midnight-black', 'porcelain']) {
              const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
              await command(page, '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } }, 'PUT');
              await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
              for (const index of [49, 48, 47, 48]) {
                await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
                await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
                const entry = list.getByRole('button', { name: new RegExp(`^Anchored record ${index} `) });
                // Reveal the target before measuring: native click/tap navigation
                // may legitimately scroll to an offscreen button.
                await entry.scrollIntoViewIfNeeded();
                const pageTop = await scroller.evaluate(element => element.scrollTop);
                const listTop = await list.evaluate(element => element.scrollTop);
                expect(pageTop).toBeGreaterThan(0);
                expect(listTop).toBeGreaterThan(0);
                if (width === 390) await entry.tap();
                else await entry.click();
                await expect(page.getByLabel('Entry name', { exact: true })).toHaveValue(`Anchored record ${index}`);
                await expect(page.getByLabel('Primary keys', { exact: true })).toHaveValue(`anchor-${index}`);
                await expect(page.getByLabel('Lore content', { exact: true })).toHaveValue(index === 47 ? longContent : shortContent);
                // A shorter entry can reduce the available range; selection must
                // preserve every offset that still fits after that change.
                await expect.poll(() => scroller.evaluate((element, before) => Math.abs(element.scrollTop - Math.min(before, element.scrollHeight - element.clientHeight)), pageTop)).toBeLessThanOrEqual(1);
                await expect.poll(() => list.evaluate((element, before) => Math.abs(element.scrollTop - Math.min(before, element.scrollHeight - element.clientHeight)), listTop)).toBeLessThanOrEqual(1);
              }
              await page.screenshot({ path: testInfo.outputPath(`${theme}-preserved-selection.png`) });
            }
            const duplicate = page.getByRole('button', { name: 'Duplicate entry', exact: true });
            await duplicate.scrollIntoViewIfNeeded();
            const beforeDuplicate = await scroller.evaluate(element => element.scrollTop);
            await duplicate.click();
            await expect(page.getByLabel('Entry name', { exact: true })).toHaveValue('Anchored record 48 copy');
            await expect(page.getByLabel('Primary keys', { exact: true })).toHaveValue('anchor-48');
            // A duplicate stays next to its source and keeps the page position.
            await expect.poll(() => scroller.evaluate((element, before) => Math.abs(element.scrollTop - Math.min(before, element.scrollHeight - element.clientHeight)), beforeDuplicate)).toBeLessThanOrEqual(1);
            const beforeDelete = await scroller.evaluate(element => element.scrollTop);
            await page.getByRole('button', { name: 'Delete entry', exact: true }).click();
            await page.locator('.confirmation-dialog').getByRole('button', { name: 'Delete entry', exact: true }).click();
            await expect(page.getByLabel('Entry name', { exact: true })).toHaveValue('Anchored record 0');
            await expect(page.getByLabel('Primary keys', { exact: true })).toHaveValue('anchor-0');
            await expect(page.getByLabel('Lore content', { exact: true })).toHaveValue(shortContent);
            await expect.poll(() => scroller.evaluate((element, before) => Math.abs(element.scrollTop - Math.min(before, element.scrollHeight - element.clientHeight)), beforeDelete)).toBeLessThanOrEqual(1);
          } finally {
            const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
            await command(page, '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme: originalAppearance.settings.theme } }, 'PUT');
          }
        } finally {
          await browser.close();
        }
      });
    });
  }
}

test('reorders a lorebook draft with drag and arrows and changes admission without rewriting saved requests', async ({ page }) => {
  await login(page);
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const connection = await command(page, '/api/library', { kind: 'connections', revision: (await library(page)).revision,
    data: { name: 'Order model', endpoint, model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} },
  });
  const { id: bookId } = await command(page, '/api/library', { kind: 'lorebooks', revision: (await library(page)).revision,
    data: { ...newLorebook(), name: 'Ordered lore', tokenBudget: 15, entries: [
      { ...newLoreEntry('raw-first'), name: 'Far', content: 'D', constant: true, placement: 'history', insertionOrder: 15 },
      { ...newLoreEntry('early'), name: 'Harbor', content: 'A', constant: true, placement: 'history', insertionOrder: -4.5 },
      { ...newLoreEntry('tied'), name: 'Tower', content: 'B', constant: true, placement: 'history', insertionOrder: -4.5 },
      { ...newLoreEntry('priority'), name: 'Priority', content: 'C', constant: true, placement: 'history', priority: 1, insertionOrder: 9 },
    ] },
  });
  const { id } = await command(page, '/api/chats', {
    title: 'Story with ordered lore', connectionId: connection.id, lorebookId: bookId, targetInputTokens: 20_000,
    characterId: null, personaId: null,
  });
  const state = async (): Promise<ChatSnapshot> => page.request.get(`/api/chats/${id}`).then(response => response.json());
  const request = async (text: string): Promise<RequestPreview> => command(page, `/api/chats/${id}/preview`, { revision: (await state()).revision, text, inspection: true });
  const before = await request('Take a step.');
  const admitted = (preview: RequestPreview) => preview.lore?.outcomes.filter(entry => entry.status === 'admitted').map(entry => entry.name);
  expect(admitted(before)).toEqual(['Harbor', 'Tower', 'Priority']);
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), id);
  await page.reload();
  await page.getByLabel('Your next turn').fill('Take a step.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await state()).turns[0]?.complete).toBe(true);
  const savedRequest = (await state()).generations[0].request;
  await books(page);
  const editBook = page.getByRole('heading', { name: 'Ordered lore', exact: true }).getByRole('button');
  await editBook.click();
  const list = page.getByRole('group', { name: 'Lorebook entries', exact: true });
  const rowNames = () => list.locator('.lore-row-label strong').allTextContents();
  expect(await rowNames()).toEqual(['Harbor', 'Tower', 'Priority', 'Far']);
  const arrange = page.getByRole('tab', { name: 'Arrange entries' });
  const edit = page.getByRole('tab', { name: 'Entries', exact: true });
  const tower = list.getByRole('button', { name: /^Tower/ });
  await tower.click();
  await page.getByText('Entry comment', { exact: true }).click();
  const comment = page.getByLabel('Entry comment', { exact: true });
  await comment.fill('Unsaved text stays with this entry.');
  await arrange.click();
  const search = page.getByRole('searchbox', { name: 'Search entries', exact: true });
  await search.fill('Tower');
  await expect(list.getByRole('button', { name: 'Move Tower up', exact: true })).toBeDisabled();
  await search.clear();
  await list.getByRole('button', { name: 'Move Tower up', exact: true }).press('Enter');
  expect(await rowNames()).toEqual(['Tower', 'Harbor', 'Priority', 'Far']);
  await edit.click();
  await expect(tower).toHaveAttribute('aria-pressed', 'true');
  await expect(comment).toHaveValue('Unsaved text stays with this entry.');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await confirmLeaveEditor(page);
  await editBook.click();
  expect(await rowNames()).toEqual(['Harbor', 'Tower', 'Priority', 'Far']);

  await arrange.click();
  const farHandle = list.locator('.lore-entry-row').filter({ has: page.getByText('Far', { exact: true }) }).locator('.drag-handle');
  await farHandle.dragTo(list.getByText('Tower', { exact: true }), { targetPosition: { x: 10, y: 2 } });
  expect(await rowNames()).toEqual(['Harbor', 'Far', 'Tower', 'Priority']);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editBook).toBeVisible();
  const after = await request('Take another step.');
  expect(admitted(after)).toEqual(['Harbor', 'Far', 'Priority']);
  expect(after.body.messages.filter(message => /^[A-D]$/.test(message.content)).map(message => message.content)).toEqual(['A', 'D', 'C']);
  expect((await state()).generations[0].request).toEqual(savedRequest);
  await editBook.click();
  expect(await rowNames()).toEqual(['Harbor', 'Far', 'Tower', 'Priority']);
});

test('gives entry names room beside the Library sidebar and moves directly across pages', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 865, height: 900 });
  await login(page);
  const entries = Array.from({ length: 125 }, (_, i) => ({
    ...newLoreEntry(`atlas-${i}`), name: `Персонаж ${i + 1} — история города`, insertionOrder: i,
  }));
  const { id } = await command(page, '/api/library', { kind: 'lorebooks', revision: (await library(page)).revision,
    data: { ...newLorebook(), name: 'City archive', entries } });
  const original = (await library(page)).lorebooks.find(book => book.id === id)!.entries;
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await navigateWorkspace(page, 'Библиотека');
  await page.getByRole('button', { name: 'Лорбуки', exact: true }).click();
  await page.getByRole('button', { name: 'City archive', exact: true }).click();
  const first = page.getByRole('button', { name: /^Персонаж 1 —/ });
  expect((await first.boundingBox())!.width).toBeGreaterThan(220);
  await page.screenshot({ path: testInfo.outputPath('ru-865-writing.png') });
  await page.setViewportSize({ width: 593, height: 900 });
  await page.getByRole('tab', { name: 'Порядок записей' }).click();
  await page.screenshot({ path: testInfo.outputPath('ru-593-order.png') });
  await page.getByRole('button', { name: 'Переместить «Персонаж 1 — история города» на позицию' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('spinbutton').fill('126');
  await dialog.getByRole('button', { name: 'Переместить', exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('spinbutton').fill('125');
  await expect(dialog).toContainText('После «Персонаж 125 — история города»');
  await page.screenshot({ path: testInfo.outputPath('ru-move-dialog.png') });
  await dialog.getByRole('button', { name: 'Переместить', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Переместить «Персонаж 1 — история города» ниже' })).toBeDisabled();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByRole('button', { name: 'City archive', exact: true })).toBeVisible();
  const saved = (await library(page)).lorebooks.find(book => book.id === id)!;
  expect(saved.entries.sort((a, b) => a.insertionOrder - b.insertionOrder).map(entry => entry.id))
    .toEqual([...original.slice(1), original[0]].map(entry => entry.id));
});

test.describe('touch lorebook ordering', () => {
  test.use({ viewport: { width: 390, height: 720 }, isMobile: true, hasTouch: true });
  test('carries a record past the initial viewport in one drag', async ({ page }) => {
    await login(page);
    await command(page, '/api/library', { kind: 'lorebooks', revision: (await library(page)).revision, data: {
      ...newLorebook(), name: 'Travel journal', entries: Array.from({ length: 35 }, (_, i) => ({
        ...newLoreEntry(String(i)), name: `Chapter ${i + 1}`, insertionOrder: i,
      })),
    } });
    await books(page);
    await page.getByRole('button', { name: 'Travel journal', exact: true }).tap();
    await page.getByRole('tab', { name: 'Arrange entries' }).tap();
    const rows = page.locator('.lore-organizer .lore-entry-row');
    const handle = rows.first().locator('.drag-handle');
    await handle.scrollIntoViewIfNeeded();
    const grip = (await handle.boundingBox())!;
    const nextTarget = rows.nth(11);
    await expect(nextTarget).not.toBeInViewport();
    const client = await page.context().newCDPSession(page);
    const x = grip.x + grip.width / 2;
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: grip.y + grip.height / 2 }] });
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 710 }] });
    await expect(nextTarget).toBeInViewport({ ratio: 1 });
    const target = (await nextTarget.boundingBox())!;
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: target.y + target.height * .75 }] });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await client.detach();
    const names = await rows.locator('strong').allTextContents();
    expect(names[0]).toBe('Chapter 2');
    expect(names.indexOf('Chapter 1')).toBeGreaterThanOrEqual(11);
    expect(new Set(names).size).toBe(35);
  });
});

test('reveals unfinished fields across tabs and saves book and entry settings together', async ({ page }) => {
  await login(page);
  await books(page);
  await page.getByRole('button', { name: 'New lorebook' }).click();
  await page.getByLabel('Book name').fill('Gate ledger');
  await page.getByRole('button', { name: 'Add entry' }).click();
  await page.getByText('Priority and placement', { exact: true }).click();
  const priority = page.getByLabel('Admission priority');
  await priority.fill('-');
  await page.getByRole('button', { name: 'Add entry' }).click();
  await page.getByLabel('Entry name', { exact: true }).fill('Second gate');
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(page.getByLabel('Entry name', { exact: true })).toHaveValue('Second gate');
  await page.getByRole('tab', { name: 'Book settings' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(priority).toBeFocused();
  await expect(priority).toHaveValue('-');
  await priority.fill('-3.5');
  await choose(page, 'Lore entry placement', 'In message history');
  await page.getByLabel('History depth', { exact: true }).fill('6');
  await page.getByRole('tab', { name: 'Book settings' }).click();
  const depth = page.getByLabel('Book scan depth', { exact: true });
  await depth.fill('');
  await page.getByRole('tab', { name: 'Arrange entries' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(depth).toBeFocused();
  await depth.fill('8');
  await page.getByLabel('Lore token cap').fill('3200');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Gate ledger', exact: true })).toBeVisible();
  const book = (await library(page)).lorebooks.find(item => item.name === 'Gate ledger');
  expect(book).toMatchObject({ scanDepth: 8, tokenBudget: 3200, entries: [{ priority: -3.5, depth: 6, placement: 'history' }, { name: 'Second gate', priority: 0 }] });
});
