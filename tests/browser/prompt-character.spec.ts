import { navigateWorkspace } from './workspace-navigation';
import { expect, type Page } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import { test } from './appearance-test';
import type { ChatSnapshot, RequestPreview } from '../../src/shared/contracts';
import type { LibrarySnapshot, PromptPreset } from '../../src/shared/library';
import { newLorebook, newLoreEntry } from '../../src/shared/lorebook';
import { legacyLorePrompt } from '../../src/persistence/legacy-prompt';
import { libraryImportInput, selectLibraryCategory } from './library-card-helpers';

async function choose(page: Page, label: string, value: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: value, exact: true }).click();
}

test('selects Character fields, inspects a flat prompt with remembered lore disclosure and sends exact lore placement', async ({ page, setAppearance }, testInfo) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const library = () => page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const command = async (url: string, data: unknown) => {
    const response = await page.request.post(url, { headers: { Origin: 'http://127.0.0.1:4173' }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  await page.request.post('/__test/mode', { data: { mode: 'normal' } });
  const connection = await command('/api/library', { revision: (await library()).revision, kind: 'connections', data: { name: 'Field proof model', endpoint, model: 'synthetic-roleplay', contextWindow: 100000, maxOutputTokens: 1000, customParameters: {} } });
  const character = await command('/api/library', { revision: (await library()).revision, kind: 'characters', data: { name: 'Mira', description: '{{char}} keeps the key.', personality: 'PERSONALITY EXCLUDED', scenario: 'A quiet tower.', mes_example: 'EXAMPLES EXCLUDED', first_mes: '' } });
  const persona = await command('/api/library', { revision: (await library()).revision, kind: 'personas', data: { name: 'Leon', description: 'A visiting scholar.' } });
  const book = await command('/api/library', { revision: (await library()).revision, kind: 'lorebooks', data: { ...newLorebook(), name: 'Field proof lore', entries: [
    { ...newLoreEntry('description'), name: 'Tower secret', constant: true, placement: 'after_desc', content: 'The key opens the northern vault.' },
    { ...newLoreEntry('personality'), name: 'Absent personality lore', constant: true, placement: 'personality', content: 'MUST NOT INSERT' },
    { ...newLoreEntry('history'), name: 'History lore', constant: true, placement: 'history', content: 'The moon is rising.' },
  ] } });
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Prompts');
  await page.getByRole('button', { name: 'New prompt', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Selectable fields proof');
  await page.getByRole('button', { name: 'Expand block 1', exact: true }).click();
  await page.getByLabel('Block text', { exact: true }).fill('Keep the tower scene going.');
  await page.getByRole('button', { name: 'Expand block 3', exact: true }).click();
  const fields = page.getByRole('group', { name: 'Included character fields', exact: true });
  await expect(fields.getByRole('checkbox')).toHaveCount(5);
  for (const label of ['Name', 'Personality', 'Example dialogue']) await fields.getByRole('checkbox', { name: label, exact: true }).uncheck();
  await choose(page, 'Role for block 3', 'user');
  await choose(page, 'Marker source for block 3', 'Character — selected card fields');
  await expect(fields.getByRole('checkbox', { name: 'Personality', exact: true })).not.toBeChecked();
  await page.getByRole('combobox', { name: 'Marker source for block 3', exact: true }).click();
  await expect(page.getByRole('option', { name: /Lore/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  for (const theme of themeSchema.options) {
    await setAppearance({ theme });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(fields.getByRole('checkbox', { name: 'Description', exact: true })).toBeChecked();
      expect(await fields.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await fields.screenshot({ path: testInfo.outputPath(`character-fields-${theme}-${width}.png`) });
    }
  }
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const saved = (await library()).prompts.find(prompt => prompt.name === 'Selectable fields proof');
  expect(saved?.blocks.find(block => block.kind === 'marker' && block.marker === 'character')).toMatchObject({ fields: ['description', 'scenario'], role: 'user' });
  if (!saved) throw new Error('Missing saved prompt.');
  const row = page.getByRole('article').filter({ has: page.getByRole('heading', { name: saved.name, exact: true }) });
  await row.getByRole('heading').getByRole('button').click();
  await page.getByRole('button', { name: /\bExpand block 3$/ }).click();
  await expect(fields.getByRole('checkbox', { name: 'Name', exact: true })).not.toBeChecked();
  await expect(fields.getByRole('checkbox', { name: 'Description', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const exported = await page.request.get(`/api/library/prompts/${saved.id}/export`).then(response => response.json() as Promise<PromptPreset>);
  expect(exported.blocks).toEqual(saved.blocks);
  const chat = await command('/api/chats', { title: 'Character field story', targetInputTokens: 5000, connectionId: connection.id, characterId: character.id, promptId: saved.id, personaId: persona.id, lorebookId: book.id });
  await selectLibraryCategory(page, 'Chats');
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Character field story', exact: true }) }).click();
  await page.getByLabel('Your next turn').fill('I enter the tower.');
  const state = () => page.request.get(`/api/chats/${chat.id}`).then(response => response.json() as Promise<ChatSnapshot>);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('.context-dropdown > summary').click();
  await page.getByRole('button', { name: 'Prompt peek', exact: true }).click();
  const peek = page.getByRole('dialog', { name: 'Prompt peek', exact: true });
  const messages = peek.getByRole('region', { name: 'Assembled prompt', exact: true });
  await expect(messages).toBeVisible();
  await expect(messages.getByRole('region', { name: 'Character messages', exact: true })).toHaveCount(0);
  expect(await messages.locator(':scope > .prompt-message > summary').allTextContents()).toEqual([
    expect.stringContaining('Pre-history instructions'), expect.stringContaining('Description'),
    expect.stringContaining('Lore: Tower secret'), expect.stringContaining('Scenario'),
    expect.stringContaining('Persona'), expect.stringContaining('Unsent input'), expect.stringContaining('Lore: History lore'),
  ]);
  const colors = await messages.locator(':scope > .prompt-message').evaluateAll(elements => elements.map(element => getComputedStyle(element).borderLeftColor));
  expect(colors[2]).toBe(colors[6]);
  expect(new Set([colors[0], colors[1], colors[2], colors[4], colors[5]]).size).toBe(5);
  const loreLegendColor = await peek.locator('.allocation-legend .allocation.lore').evaluate(element => getComputedStyle(element).backgroundColor);
  expect(colors[2]).toBe(loreLegendColor);
  const lore = peek.locator('.peek-lore');
  await expect(lore).not.toHaveAttribute('open');
  await expect(lore.getByRole('region', { name: 'Resolved lore' })).not.toBeVisible();
  await lore.locator(':scope > summary').click();
  const excluded = lore.getByRole('group', { name: 'Excluded (1)', exact: true });
  await expect(excluded.getByText('Absent personality lore')).toBeHidden();
  await excluded.locator(':scope > summary').click();
  await expect(excluded.getByText('Absent personality lore')).toBeVisible();
  await expect(lore.getByRole('region', { name: 'Resolved lore' })).toBeVisible();
  await lore.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/character-peek-lore-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await lore.scrollIntoViewIfNeeded();
  expect(await peek.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/character-peek-lore-phone.png', fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: 'Close peek', exact: true }).click();
  await page.getByRole('button', { name: 'Prompt peek', exact: true }).click();
  await expect(lore).toHaveAttribute('open');
  await lore.locator(':scope > summary').focus();
  await page.keyboard.press('Space');
  await expect(lore).not.toHaveAttribute('open');
  await page.getByRole('button', { name: 'Close peek', exact: true }).click();
  await page.reload();
  await page.locator('.context-dropdown > summary').click();
  await page.getByRole('button', { name: 'Prompt peek', exact: true }).click();
  await expect(lore).not.toHaveAttribute('open');
  await lore.locator(':scope > summary').focus();
  await page.keyboard.press('Enter');
  await expect(lore).toHaveAttribute('open');
  await page.reload();
  await page.locator('.context-dropdown > summary').click();
  await page.getByRole('button', { name: 'Prompt peek', exact: true }).click();
  await expect(lore).toHaveAttribute('open');
  await lore.locator(':scope > summary').click();
  await peek.evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: 'test-results/character-peek-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await messages.scrollIntoViewIfNeeded();
  expect(await peek.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/character-peek-phone.png', fullPage: true });
  await page.getByRole('button', { name: 'Close peek', exact: true }).click();
  const preview: RequestPreview = await command(`/api/chats/${chat.id}/preview`, { revision: (await state()).revision, text: 'I enter the tower.' });
  expect(preview.body.messages).toEqual([
    { role: 'system', content: 'Keep the tower scene going.' },
    { role: 'user', content: 'Character profile:\nMira keeps the key.' }, { role: 'system', content: 'The key opens the northern vault.' },
    { role: 'user', content: 'Character profile:\nScenario:\nA quiet tower.' }, { role: 'system', content: 'Player persona: Leon\nA visiting scholar.' },
    { role: 'user', content: 'I enter the tower.' }, { role: 'system', content: 'The moon is rising.' },
  ]);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await state()).generations[0]?.status).toBe('succeeded');
  const requests: { body: object }[] = await page.request.get('/__test/requests').then(response => response.json());
  expect(requests.at(-1)?.body).toEqual(preview.body);
  const retained = (await state()).generations[0]?.request;
  expect(retained?.body).toEqual(preview.body);
  expect(retained?.budget).toEqual(preview.budget);
  expect(retained?.layout?.filter(part => part.group)).toEqual(preview.layout?.filter(part => part.group));
});

test('imports older prompt exports with retired lore controls as selectable fields', async ({ page }) => {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/'); await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Libraries', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await selectLibraryCategory(page, 'Prompts');
  await libraryImportInput(page, 'Import prompt preset').setInputFiles({ name: 'old-prompt.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...legacyLorePrompt, name: 'Legacy fields import' })) });
  await expect(page.getByRole('heading', { name: 'Legacy fields import', exact: true })).toBeVisible();
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const prompt = library.prompts.find(item => item.name === 'Legacy fields import');
  expect(prompt?.blocks).toHaveLength(5);
  expect(prompt?.blocks.find(block => block.kind === 'marker' && block.marker === 'character')).toMatchObject({ fields: ['name', 'description', 'personality', 'scenario', 'examples'] });
});
