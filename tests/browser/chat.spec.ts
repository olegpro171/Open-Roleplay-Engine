import { enterModel } from './model-picker-helpers';
import { confirmLeaveEditor, openLibraryActions, selectLibraryCategory } from './library-card-helpers';
import { openChatTool, openNewChatSettings, openChatCreation, chooseNewChatCharacter, openBlankChatFixture } from './chat-tools';
import { expect, devices, type Page } from '@playwright/test';
import { test as isolatedTest } from './isolated-app';
import { defaultPrompt, type LibrarySnapshot } from '../../src/shared/library';

const test = isolatedTest.extend<{ phone: Page }>({
  phone: async ({ browser, browserApp }, use) => {
    const context = await browser.newContext({ ...devices['iPhone 13'], baseURL: browserApp.url });
    try { await use(await context.newPage()); }
    finally { await context.close(); }
  },
});

const password = 'browser-synthetic-password';

async function choose(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

async function createOwner(page: Page) {
  await page.goto('/');
  await page.getByLabel('Owner password').fill(password);
  await page.getByRole('button', { name: 'Create owner account' }).click();
  await expect(page.getByRole('region', { name: 'Conversation', exact: true }).getByRole('button', { name: 'Open chat settings', exact: true })).toBeVisible();
}

async function createTowerConnection(page: Page) {
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await selectLibraryCategory(page, 'Connections');
  await page.getByRole('button', { name: 'New Connection', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Tower model');
  await page.getByLabel('API base URL').fill(endpoint);
  await page.getByLabel('API key', { exact: true }).fill('browser-api-secret');
  await enterModel(page, 'synthetic-roleplay');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
}

test('desktop and phone share streaming, recovery, edits, and inspectable requests', async ({ page, phone, request }) => {
  await createOwner(page);
  await createTowerConnection(page);
  await selectLibraryCategory(page, 'Characters');
  await page.getByRole('button', { name: 'New character', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Keeper');
  await page.getByLabel('Character description', { exact: true }).fill('You play the keeper of the tower.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await selectLibraryCategory(page, 'Personas');
  await page.getByRole('button', { name: 'New persona', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Traveller');
  await page.getByLabel('Persona description').fill('The user is a traveller.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Story', exact: true }).click();
  await openChatTool(page, 'Chat settings');
  await page.getByLabel('Chat title').fill('The Lantern Tower');
  await choose(page, 'Connection', 'Tower model');
  await choose(page, 'Character', 'Keeper');
  await choose(page, 'Persona', 'Traveller');
  await page.getByRole('button', { name: 'Save and return' }).click();
  await expect(page.getByRole('heading', { name: 'The Lantern Tower' })).toBeVisible();

  await phone.goto('/');
  await phone.getByLabel('Owner password').fill(password);
  await phone.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(phone.getByLabel('Your next turn')).toBeVisible();

  await request.post('/__test/mode', { data: { mode: 'hold-first-token' } });
  await page.getByLabel('Your next turn').fill('I enter the tower.');
  await page.getByRole('button', { name: 'Story', exact: true }).click();
  await openChatTool(page, 'Request inspector');
  await expect(page.getByRole('button', { name: 'Prompt peek', exact: true })).toBeEnabled();
  await expect(page.getByTestId('request-body')).toBeHidden();
  await page.getByText('Endpoint and request body', { exact: true }).click();
  await expect(page.getByTestId('request-body')).toContainText('I enter the tower.');
  const preview = JSON.parse((await page.getByTestId('request-body').textContent())!);
  await page.getByRole('button', { name: 'Story', exact: true }).click();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const firstTurn = page.getByRole('article', { name: 'Turn 1', exact: true });
  await expect(firstTurn.locator('.part.assistant .prose')).toHaveText('Connecting…');
  await expect(firstTurn.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  await expect(firstTurn.getByRole('textbox', { name: 'Response version', exact: true })).toHaveValue('1');
  await expect(firstTurn.getByRole('textbox', { name: 'Response version', exact: true })).toBeDisabled();
  await expect(firstTurn.getByLabel('1 response versions', { exact: true })).toHaveText('/ 1');
  await expect(page.getByText('Generating…', { exact: true })).toHaveCount(0);
  await expect.poll(() => request.get('/__test/requests').then(response => response.json()).then(calls => calls.length)).toBe(1);
  await request.post('/__test/finish', { data: {} });
  await expect(page.getByLabel('Conversation')).toContainText('The lantern');
  await expect(phone.getByLabel('Conversation')).toContainText('I enter the tower.');
  await expect(phone.getByLabel('Your next turn')).toBeEnabled();
  await phone.goto('about:blank');
  await request.post('/__test/finish', { data: {} });
  await expect(page.getByLabel('Conversation')).toContainText('The lantern flickers.');
  await expect(page.getByLabel('Your next turn')).toBeEnabled();
  await expect(firstTurn.getByRole('textbox', { name: 'Response version', exact: true })).toHaveValue('1');
  await expect(firstTurn.getByRole('textbox', { name: 'Response version', exact: true })).toBeEnabled();
  await expect(firstTurn.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();
  await phone.goto('/');
  await expect(phone.getByLabel('Conversation')).toContainText('The lantern flickers.');
  await expect(phone.getByLabel('Your next turn')).toBeEnabled();

  await phone.getByRole('button', { name: 'Story', exact: true }).click();
  await openChatTool(phone, 'Request inspector');
  await expect(phone.getByTestId('request-body')).toBeHidden();
  await phone.getByText('Endpoint and request body', { exact: true }).click();
  await expect(phone.getByTestId('request-body')).toContainText('I enter the tower.');
  await phone.getByRole('combobox', { name: 'Inspect request', exact: true }).click();
  await phone.getByRole('option').filter({ hasText: 'succeeded' }).first().click();
  const saved = JSON.parse((await phone.getByTestId('request-body').textContent())!);
  await page.getByRole('article').first().locator('.turn-usage').waitFor();
  await expect(page.locator('.turn-usage').first()).toHaveText('321 in · 17 out');
  const captured = await request.get('/__test/requests').then((response) => response.json());
  expect(saved).toEqual(preview);
  expect(saved).toEqual(captured[0].body);
  expect(await phone.locator('body').textContent()).not.toContain('browser-api-secret');
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await phone.screenshot({ path: 'test-results/phone-request.png', fullPage: true });

  for (const part of ['input', 'response']) {
    await page.getByRole('button', { name: `Edit ${part}`, exact: true }).click();
    await page.getByLabel(`Edit ${part === 'input' ? 'user' : 'assistant'} text`).fill('');
    await page.getByRole('button', { name: 'Save edit' }).click();
  }
  await expect(page.getByText('blank', { exact: true })).toHaveCount(2);
  await expect(page.getByLabel('Your next turn')).toBeEnabled();
  await phone.getByRole('button', { name: 'Story', exact: true }).click();
  await expect(phone.getByText('blank', { exact: true })).toHaveCount(2);

  await page.getByLabel('Your next turn').fill('I light the lantern.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const pendingTurn = page.getByRole('article', { name: 'Turn 2', exact: true });
  const phonePendingTurn = phone.getByRole('article', { name: 'Turn 2', exact: true });
  await expect(pendingTurn.locator('.part.assistant .prose')).toHaveText('Connecting…');
  await expect(pendingTurn.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  await expect(phonePendingTurn.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  for (const visibleTurn of [pendingTurn, phonePendingTurn]) {
    const selector = visibleTurn.getByRole('group', { name: 'Response versions', exact: true });
    await expect(selector.getByRole('textbox')).toHaveValue('1');
    await expect(selector.getByRole('textbox')).toBeDisabled();
    await expect(selector.getByRole('button', { name: 'Previous response', exact: true })).toBeDisabled();
    await expect(selector.getByRole('button', { name: 'Next response', exact: true })).toBeDisabled();
    const selectorBounds = await selector.boundingBox();
    const cancelBounds = await visibleTurn.getByRole('button', { name: 'Cancel', exact: true }).boundingBox();
    if (!selectorBounds || !cancelBounds) throw new Error('Missing generation footer controls');
    expect(cancelBounds.x).toBeGreaterThan(selectorBounds.x + selectorBounds.width);
    expect(Math.abs(cancelBounds.y + cancelBounds.height / 2 - selectorBounds.y - selectorBounds.height / 2)).toBeLessThan(2);
  }
  await expect(page.getByText('Generating…', { exact: true })).toHaveCount(0);
  await phone.screenshot({ path: 'test-results/phone-new-response-inline-cancel.png', fullPage: true });
  await page.screenshot({ path: 'test-results/desktop-new-response-inline-cancel.png', fullPage: true });
  await phonePendingTurn.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(pendingTurn.locator('.part.assistant .prose')).toHaveText('Generation cancelled.');
  await expect(phonePendingTurn.locator('.part.assistant .prose')).toHaveText('Generation cancelled.');
  await expect(pendingTurn.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(pendingTurn.locator('.part.assistant .prose')).toHaveText('Generation cancelled.');
  await phone.screenshot({ path: 'test-results/phone-new-response-cancelled.png', fullPage: true });
  const regenerate = pendingTurn.getByRole('button', { name: 'Regenerate', exact: true });
  const phoneRegenerate = phonePendingTurn.getByRole('button', { name: 'Regenerate', exact: true });
  const nextDraft = 'I look for a way upstairs.';
  await page.getByLabel('Your next turn').fill(nextDraft);
  await expect(regenerate).toBeEnabled();
  await expect(firstTurn.getByRole('button', { name: 'Regenerate…', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await expect(page.locator('.composer-notices')).toBeHidden();
  await request.post('/__test/mode', { data: { mode: 'hold' } });
  await regenerate.click();
  await expect(pendingTurn.locator('.part.assistant .prose')).toHaveText('The lantern');
  await pendingTurn.getByRole('button', { name: 'Cancel', exact: true }).click();
  for (const turn of [pendingTurn, phonePendingTurn]) {
    await expect(turn.getByRole('status').filter({ hasText: 'Generation cancelled.' })).toBeVisible();
    await expect(turn.getByRole('button', { name: 'Regenerate', exact: true })).toBeEnabled();
  }
  await page.reload();
  await expect(pendingTurn.locator('.part.assistant .prose')).toHaveText('The lantern');
  await expect(phonePendingTurn.locator('.part.assistant .prose')).toHaveText('The lantern');
  await expect(page.getByLabel('Your next turn')).toHaveValue(nextDraft);
  await expect(phone.getByLabel('Your next turn')).toHaveValue(nextDraft);
  await request.post('/__test/mode', { data: { mode: 'normal' } });
  await phoneRegenerate.tap();
  await expect(pendingTurn.locator('.part.assistant .prose')).toHaveText('The lantern flickers. 🕯');
  for (const device of [page, phone]) {
    await expect(device.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await expect(device.getByLabel('Your next turn')).toHaveValue(nextDraft);
  }
  await expect(page.getByRole('article')).toHaveCount(2);
  await expect(pendingTurn.locator('.part.user .prose')).toHaveText('I light the lantern.');
  await phone.screenshot({ path: 'test-results/phone-chat.png', fullPage: true });
  await page.screenshot({ path: 'test-results/desktop-chat.png', fullPage: true });

  await phone.getByRole('button', { name: 'Libraries', exact: true }).click();
  await selectLibraryCategory(phone, 'Connections');
  await phone.getByRole('article').getByRole('heading').getByRole('button').click();
  await expect(phone.getByLabel('API key', { exact: true })).toHaveValue('');
  await expect(phone.getByLabel('API key', { exact: true })).toHaveAttribute('placeholder', 'Saved · leave blank to keep it');
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('libraries, name substitution, greetings, prompt restoration and reviewed JSONL chat import', async ({ page }) => {
  await createOwner(page);
  await createTowerConnection(page);
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await selectLibraryCategory(page, 'Personas');
  const persona = { personas: { 'visitor.png': 'Visitor' }, persona_descriptions: { 'visitor.png': { description: '{{user}} is visiting {{char}}.' } } };
  await page.getByLabel('Import persona').setInputFiles({ name: 'personas.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(persona)) });
  await expect(page.getByRole('heading', { name: 'Visitor', exact: true })).toBeVisible();
  await selectLibraryCategory(page, 'Characters');
  const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Moon', description: '{{char}} welcomes {{user}}.', personality: 'Kind', scenario: 'An observatory', first_mes: 'Hello, {{user}}. I am {{char}}.', alternate_greetings: ['Welcome back, {{user}}.'], mes_example: '', character_book: { extensions: {}, entries: [{ keys: [], content: 'INACTIVE LORE', enabled: false, insertion_order: 0, extensions: {} }] } } };
  await page.getByLabel('Import character', { exact: true }).setInputFiles({ name: 'moon.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(card)) });
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Moon', exact: true })).toBeVisible();
  await selectLibraryCategory(page, 'Prompts');
  await page.getByRole('button', { name: 'New prompt', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Observatory prompt');
  await page.getByRole('button', { name: 'Expand block 2', exact: true }).click();
  await page.getByLabel('Fallback text').fill('Play {{char}} in a story with {{user}}.');
  const textPosition = await page.locator('.prompt-block').count() + 1;
  const markerPosition = textPosition + 1;
  await page.getByRole('button', { name: 'Add text block', exact: true }).click();
  await page.getByRole('button', { name: `Expand block ${textPosition}`, exact: true }).click();
  await page.getByLabel('Block text').fill('After history: {{char}} answers.');
  await page.getByRole('button', { name: 'Add marker', exact: true }).click();
  await page.getByRole('button', { name: `Expand block ${markerPosition}`, exact: true }).click();
  await choose(page, `Marker source for block ${markerPosition}`, 'Character scenario');
  await page.getByRole('button', { name: `Move block ${markerPosition} up`, exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await selectLibraryCategory(page, 'Chats');
  await openChatCreation(page);
  await chooseNewChatCharacter(page, 'Moon');
  await choose(page, 'Persona', 'Visitor');
  await page.getByRole('button', { name: 'Start chat', exact: true }).click();
  await openNewChatSettings(page);
  await expect(page.getByLabel('Chat title')).toHaveValue('Moon');
  await page.getByLabel('Chat title').fill('The Observatory');
  await choose(page, 'Connection', 'Tower model');
  await choose(page, 'Prompt preset', 'Observatory prompt');
  await page.getByRole('button', { name: 'Save and return', exact: true }).click();
  await expect(page.getByLabel('Conversation')).toContainText('Hello, Visitor. I am Moon.');
  await expect(page.locator('.part.user')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit input', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Story', exact: true }).click();
  await openChatTool(page, 'Request inspector');
  await expect(page.getByRole('button', { name: 'Prompt peek', exact: true })).toBeEnabled();
  const preview = JSON.parse((await page.getByTestId('request-body').textContent())!);
  expect(preview.messages[0].content).toBe('Play Moon in a story with Visitor.');
  expect(preview.messages.at(-2).content).toBe('An observatory');
  expect(preview.messages.at(-1).content).toBe('After history: Moon answers.');
  expect(JSON.stringify(preview)).not.toContain('INACTIVE LORE');
  await page.getByRole('button', { name: 'Story', exact: true }).click();
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await selectLibraryCategory(page, 'Chats');
  const entries = [{ user_name: 'Visitor', character_name: 'Moon', chat_metadata: { summary: 'IGNORE OLD SUMMARY' } },
    { is_user: false, mes: 'Imported opening', extra: { advancedMemorySnapshot: 'x'.repeat(1_200_000), hiddenFromAI: true } },
    { is_user: false, mes: 'Another assistant entry' }, { is_user: true, mes: 'A question' }, { is_user: false, mes: 'An answer' }, { is_user: true, mes: 'Unanswered question' }];
  const importButton = page.getByRole('button', { name: 'Import chat from JSONL', exact: true });
  const review = page.getByRole('dialog', { name: 'Import chat from JSONL' });
  async function browseTranscript(name: string, buffer: Buffer) {
    await importButton.click();
    const chooser = page.waitForEvent('filechooser');
    await review.getByRole('button', { name: 'Drop file here or click to browse' }).click();
    await (await chooser).setFiles({ name, mimeType: 'application/jsonl', buffer });
  }
  await browseTranscript('bad.jsonl', Buffer.from('{broken'));
  await expect(review.getByRole('alert')).toContainText('Line 1');
  await review.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(importButton).toBeFocused();
  await browseTranscript('story.jsonl', Buffer.from(entries.map(e => JSON.stringify(e)).join('\n')));
  await expect(review.getByText('5 messages · 4 turns')).toBeVisible();
  await expect(review.getByText('The final user turn will await a response.')).toBeVisible();
  await expect(review.getByText('1 separate turn', { exact: false })).toBeVisible();
  await expect(review.getByLabel('Chat title')).toHaveValue('story');
  await expect(review.getByRole('combobox', { name: 'Character' }).getByText('Moon', { exact: true })).toBeVisible();
  await expect(review.getByRole('combobox', { name: 'Persona' })).toHaveText('Visitor');
  await review.getByLabel('Chat title').fill('Imported Observatory');
  await choose(page, 'Persona', 'None selected');
  await review.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByLabel('Chat title')).toHaveValue('Imported Observatory');
  await expect(page.getByRole('combobox', { name: 'Character', exact: true }).getByText('Moon', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Persona', exact: true })).toHaveText('None selected');
  await expect(page.getByRole('combobox', { name: 'Lorebook' })).toContainText('Moon');
  await expect(page.getByLabel('Chat JSONL file')).toHaveCount(0);
  await page.getByRole('button', { name: 'Story', exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(4);
  await expect(page.getByLabel('Conversation')).toContainText('Imported opening');
  await expect(page.getByLabel('Conversation')).not.toContainText(/Hello, Visitor|Welcome back/);
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
  await page.reload();
  await expect(page.getByLabel('Conversation')).toContainText('An answer');
  await page.getByRole('article', { name: 'Turn 4', exact: true }).getByRole('button', { name: 'Regenerate', exact: true }).click();
  await expect(page.getByLabel('Conversation')).toContainText('The lantern flickers.');
  await expect(page.getByRole('article')).toHaveCount(4);
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await page.getByRole('button', { name: 'The Observatory', exact: true }).click();
  await expect(page.getByLabel('Conversation')).toContainText('Hello, Visitor. I am Moon.');
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await selectLibraryCategory(page, 'Prompts');
  const builtIn = page.getByRole('article').filter({ has: page.getByRole('heading', { name: defaultPrompt.name }) });
  await builtIn.getByRole('heading').getByRole('button').click();
  await page.getByRole('button', { name: 'Expand block 1', exact: true }).click();
  await page.getByLabel('Fallback text').fill('Modified default');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await (await openLibraryActions(page, builtIn)).getByRole('menuitem', { name: 'Restore', exact: true }).click();
  const restoreDialog = page.locator('.confirmation-dialog');
  await expect(restoreDialog.getByText(`Restore ${defaultPrompt.name}?`, { exact: false })).toBeVisible();
  await restoreDialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await builtIn.getByRole('heading').getByRole('button').click();
  await page.getByRole('button', { name: 'Expand block 1', exact: true }).click();
  await expect(page.getByLabel('Fallback text')).toHaveValue('');
  const restored: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  expect(restored.prompts.find(prompt => prompt.id === 'default')).toMatchObject(defaultPrompt);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/phone-libraries.png', fullPage: true });
  await page.getByRole('button', { name: 'Story', exact: true }).click();
  await page.screenshot({ path: 'test-results/phone-imported-chat.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await selectLibraryCategory(page, 'Chats');
  await page.screenshot({ path: 'test-results/desktop-libraries.png', fullPage: true });
});


test('UI controls, prompt collapse and drop position, model completion, and repeated chat deletion', async ({ page }) => {
  await createOwner(page);
  await createTowerConnection(page);
  await expect(page.getByRole('combobox', { name: 'Current chat', exact: true })).toHaveCount(0);
  await expect(page.locator('.topbar .tabs button')).toHaveText(['Story', 'Libraries', 'Settings']);
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await selectLibraryCategory(page, 'Connections');
  await page.getByRole('article').getByRole('heading').getByRole('button').click();
  for (const name of ['Model context window', 'Reserved output tokens']) {
    const field = page.getByLabel(name, { exact: true });
    await field.fill('');
    await expect(field).toHaveValue('');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(field).toBeVisible();
    await field.fill(name === 'Model context window' ? '128000' : '3000');
  }
  await expect(page.locator('input[type=number]')).toHaveCount(0);
  const model = page.getByRole('button', { name: 'Model identifier', exact: true });
  await model.click();
  const picker = page.getByRole('dialog', { name: 'Select model', exact: true });
  await picker.getByRole('textbox').fill('roleplay');
  await expect(picker.locator('[data-model]')).toHaveCount(1);
  await picker.getByRole('button', { name: 'synthetic-roleplay', exact: true }).click();
  await expect(model).toHaveText('synthetic-roleplay');
  await page.getByLabel('Remove the saved API key').check();
  await expect(page.getByLabel('API key', { exact: true })).toBeDisabled();
  await page.getByLabel('Remove the saved API key').uncheck();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await selectLibraryCategory(page, 'Prompts');
  await page.getByRole('button', { name: 'New prompt', exact: true }).click();
  const first = page.getByRole('region', { name: 'Prompt block 1', exact: true });
  const blockCount = await page.locator('.prompt-block').count();
  const last = page.getByRole('region', { name: `Prompt block ${blockCount}`, exact: true });
  await expect(page.locator('.block-toggle[aria-expanded=false]')).toHaveCount(blockCount);
  await expect(page.locator('.block-content')).toHaveCount(0);
  await expect(first.getByRole('textbox', { name: 'Block text', exact: true })).toHaveCount(0);
  await expect(first.getByLabel('Block name', { exact: true })).toBeVisible();
  await first.getByRole('button', { name: 'Expand block 1', exact: true }).click();
  await expect(first.getByRole('textbox', { name: 'Block text', exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Enable block 1', exact: true }).uncheck();
  await page.getByRole('checkbox', { name: 'Enable block 1', exact: true }).check();
  const firstName = await first.getByLabel('Block name', { exact: true }).inputValue();
  await last.scrollIntoViewIfNeeded();
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await page.getByLabel('Drag block 1', { exact: true }).dispatchEvent('dragstart', { dataTransfer: transfer });
  const rect = (await last.boundingBox())!;
  await last.dispatchEvent('dragover', { dataTransfer: transfer, clientY: rect.y + rect.height - 1 });
  await expect(last).toHaveClass(/drop-after/);
  await page.screenshot({ path: 'test-results/desktop-prompt-drop.png', fullPage: true });
  await last.dispatchEvent('drop', { dataTransfer: transfer, clientY: rect.y + rect.height - 1 });
  await expect(last.getByLabel('Block name', { exact: true })).toHaveValue(firstName);
  await expect(page.locator('.drop-before, .drop-after')).toHaveCount(0);
  await page.getByRole('button', { name: `Move block ${blockCount} up`, exact: true }).click();
  await expect(page.getByRole('region', { name: `Prompt block ${blockCount - 1}`, exact: true }).getByLabel('Block name', { exact: true })).toHaveValue(firstName);
  const handle = page.getByLabel(`Drag block ${blockCount - 1}`, { exact: true });
  await handle.scrollIntoViewIfNeeded();
  const source = (await handle.boundingBox())!;
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  // Begin the drag before scrolling; centering both elements can otherwise leave the mouse stationary.
  await page.mouse.move(source.x + 30, source.y + source.height / 2, { steps: 4 });
  await first.scrollIntoViewIfNeeded();
  const destination = (await first.boundingBox())!;
  await page.mouse.move(destination.x + 20, destination.y + 10, { steps: 5 });
  await page.mouse.move(destination.x + 21, destination.y + 11);
  await page.mouse.up();
  await expect(first.getByLabel('Block name', { exact: true })).toHaveValue(firstName);
  const third = page.getByRole('region', { name: 'Prompt block 3', exact: true });
  const gap = (await third.boundingBox())!.y - 8;
  await page.getByLabel('Drag block 1', { exact: true }).dispatchEvent('dragstart', { dataTransfer: transfer });
  await page.locator('.prompt-blocks').dispatchEvent('dragover', { dataTransfer: transfer, clientY: gap });
  await expect(third).toHaveClass(/drop-before/);
  await page.locator('.prompt-blocks').dispatchEvent('drop', { dataTransfer: transfer, clientY: gap });
  await expect(page.getByRole('region', { name: 'Prompt block 2', exact: true }).getByLabel('Block name', { exact: true })).toHaveValue(firstName);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/phone-prompt.png', fullPage: true });
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await confirmLeaveEditor(page);
  await selectLibraryCategory(page, 'Chats');
  await openBlankChatFixture(page);
  await openNewChatSettings(page);
  await page.getByLabel('Chat title').fill('Temporary sweep chat');
  await page.getByLabel('Target input tokens').fill('');
  await expect(page.getByLabel('Target input tokens')).toHaveValue('');
  await page.getByLabel('Target input tokens').fill('24000');
  const connection = page.getByRole('combobox', { name: 'Connection', exact: true });
  await connection.focus(); await connection.press('ArrowDown'); await connection.press('Home'); await connection.press('Enter');
  await page.getByRole('button', { name: 'Save and return', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Conversation', exact: true }).getByRole('button', { name: 'Open chat settings', exact: true })).toBeVisible();
  const header = await page.locator('.topbar').boundingBox();
  const tabs = await page.getByRole('navigation', { name: 'Workspace' }).boundingBox();
  expect(tabs!.y).toBe(header!.y);
  await expect(page.locator('.topbar .brand')).toBeHidden();
  await page.screenshot({ path: 'test-results/phone-empty-story.png', fullPage: true });
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  const temporary = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Temporary sweep chat', exact: true }) });
  const confirmDelete = page.getByRole('dialog', { name: 'Delete chat?', exact: true }).getByRole('button', { name: 'Delete chat', exact: true });
  const deleteFromMenu = page.getByRole('menu').getByRole('menuitem', { name: 'Delete chat', exact: true });
  await temporary.getByRole('button', { name: 'Actions for Temporary sweep chat', exact: true }).click();
  await deleteFromMenu.click();
  await confirmDelete.click();
  await expect(temporary).toHaveCount(0);
  const chats = page.getByRole('region', { name: 'Chats', exact: true });
  await expect(chats.getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
  // All fixture chats, including the original and final chat, can be removed without leaving the library.
  const cards = chats.getByRole('article');
  while (await cards.count()) {
    const before = await cards.count();
    await cards.first().getByRole('button', { name: /^Actions for / }).click();
    await deleteFromMenu.click();
    await confirmDelete.click();
    await expect(cards).toHaveCount(before - 1);
    await expect(chats.getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
  }
  await page.reload();
  await expect(page.getByRole('heading', { name: 'New chat', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  await expect(page.getByText('Create a chat to start your next story.')).toBeVisible();
  await openChatCreation(page);
  await expect(page.getByRole('button', { name: 'Start chat', exact: true })).toBeDisabled();
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
