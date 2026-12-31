import { phoneUrl } from './phone-access';
import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';
import { expect, type Page } from '@playwright/test';
import { test } from './isolated-app';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import type { ChatSnapshot } from '../../src/shared/contracts';
import { defaultContextPreset } from '../../src/shared/context';
import { defaultPrompt, type LibrarySnapshot } from '../../src/shared/library';
import { openChatTool, openNewChatSettings, openChatCreation, addChatModel } from './chat-tools';

test.use({ ignoreHTTPSErrors: true });
const password = 'synthetic-password-ноябрь';
async function register(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
}

for (const theme of ['dark', 'light', 'midnight-black'] as const) {
  test(`password visibility preserves authentication and fits in ${theme}`, async ({ page, browserApp }, testInfo) => {
    await page.goto('/');
    await navigateWorkspace(page, 'Settings');
    await page.getByRole('button', { name: 'Set password' }).click();
    const input = page.getByLabel(/^(New|Owner) password$/).and(page.locator('input'));
    const show = page.getByRole('button', { name: 'Show password', exact: true });
    let submissions = 0;
    page.on('request', request => { if (request.url().endsWith('/api/application/password')) submissions++; });
    await expect(input).toHaveAttribute('type', 'password');
    await expect(input).toHaveAttribute('autocomplete', 'new-password');
    await expect(input).toHaveAttribute('minlength', '8');
    await expect(input).toHaveAttribute('maxlength', '256');
    await expect(input).toHaveAttribute('required', '');
    await show.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toHaveAttribute('type', 'text');
    await input.fill(password);
    await page.getByRole('button', { name: 'Hide password', exact: true }).press('Space');
    await expect(input).toHaveValue(password);
    await expect(input).toHaveAttribute('type', 'password');
    expect(submissions).toBe(0);
    await page.getByLabel('Confirm password').fill(password);
    await input.press('Enter');
    await expect(page.getByRole('button', { name: 'Change password' })).toBeVisible();
    expect(submissions).toBe(1);
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    expect((await page.request.put('/api/application/appearance', { headers: { Origin: browserApp.url }, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } } })).ok()).toBe(true);
    await page.context().clearCookies();
    await page.goto(await phoneUrl(browserApp.url));
    await expect(input).toHaveAttribute('type', 'password');
    await expect(input).toHaveAttribute('autocomplete', 'current-password');
    await expect(input).toHaveValue('');
    await input.fill('synthetic-wrong-password');
    await show.click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(input).toHaveValue('synthetic-wrong-password');
    await expect(input).toHaveAttribute('type', 'text');
    for (const width of [1280, 801, 800, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(input).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('button', { name: 'Hide password', exact: true })).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-login.png`) });
      await page.getByRole('button', { name: 'Hide password', exact: true }).click();
      await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-login-masked.png`) });
      await show.click();
    }
    await input.fill(password);
    await input.press('Enter');
    await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
    await navigateWorkspace(page, 'Settings');
    await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
    await page.getByRole('option', { name: 'Русский', exact: true }).click();
    await page.getByRole('button', { name: 'Выйти', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Показать пароль', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Показать пароль', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Скрыть пароль', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Пароль владельца', { exact: true })).toHaveAttribute('type', 'password');
  });

  test(`chat warnings and preparation in ${theme}`, async ({ page, browserApp }, testInfo) => {
    test.setTimeout(60_000);
    await register(page);
    const headers = { Origin: browserApp.url };
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    expect((await page.request.put('/api/application/appearance', { headers, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } } })).ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const library = async (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
    async function create(kind: string, data: unknown) {
      const response = await page.request.post('/api/library', { headers, data: { revision: (await library()).revision, kind, data } });
      expect(response.ok()).toBe(true);
      return (await response.json()).id as string;
    }
    const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
    const connectionId = await create('connections', { name: 'Sweep Connection', endpoint, model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} });
    const contextPresetId = await create('contexts', { ...defaultContextPreset, name: 'Sweep context', minTail: 1, batchSize: 2, summaryTokens: 100 });
    await create('prompts', { ...defaultPrompt, name: 'Alternate sweep prompt' });
    const response = await page.request.post('/api/chats', { headers, data: { title: 'Sweep chat', connectionId, contextPresetId, promptId: 'default', memoryMode: 'target', targetInputTokens: 600, characterId: null, personaId: null } });
    expect(response.ok()).toBe(true);
    const id: string = (await response.json()).id;
    const state = async (): Promise<ChatSnapshot> => page.request.get(`/api/chats/${id}`).then(result => result.json());
    await page.evaluate(id => localStorage.setItem('roleplay-chat', id), id);
    await page.reload();
    await expect(page.getByLabel('Your next turn')).toBeVisible();
    await openChatTool(page, 'Chat settings');
    await expect(page.getByRole('status').filter({ hasText: 'Checking prompt configuration' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Prompt configuration warnings', exact: true })).toHaveCount(0);
    await page.route('**/api/chats/*/prompt-diagnostics', route => route.fulfill({ status: 503, json: { message: 'Synthetic diagnostic failure' } }));
    await page.getByRole('combobox', { name: 'Prompt preset', exact: true }).click();
    await page.getByRole('option', { name: 'Alternate sweep prompt', exact: true }).click();
    const warnings = page.getByRole('region', { name: 'Prompt configuration warnings', exact: true });
    await expect(warnings.getByRole('alert')).toContainText('Synthetic diagnostic failure');
    await page.unroute('**/api/chats/*/prompt-diagnostics');
    await warnings.getByRole('button', { name: 'Check again', exact: true }).click();
    await expect(warnings).toHaveCount(0);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Leave editor', exact: true }).click();
    expect((await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision: (await state()).revision, turns: Array.from({ length: 6 }, (_, i) => ({ user: `Turn ${i}. ` + 'Mira carries the silver key. '.repeat(20), assistant: 'Leon waits beside the tower. '.repeat(20), complete: true })) } })).ok()).toBe(true);
    await page.request.post('/__test/mode', { data: { mode: 'hold' } });
    let jobId: string | undefined;
    try {
      const started = await page.request.post(`/api/chats/${id}/context/prepare`, { headers, data: { revision: (await state()).revision, requestId: crypto.randomUUID(), mode: 'prepare' } });
      expect(started.ok()).toBe(true);
      jobId = (await started.json()).jobId;
      const status = page.locator('.memory-preparation-status');
      await expect(status.getByRole('status')).toHaveText(/^Preparing memory…\s*Generating…$/);
      const transcript = page.locator('.transcript');
      const latest = page.getByRole('button', { name: 'Latest turn', exact: true });
      for (const width of [1280, 801, 800, 390]) {
        await page.setViewportSize({ width, height: 850 });
        await expect(status).toBeInViewport({ ratio: 1 });
        const stop = status.getByRole('button', { name: 'Stop', exact: true });
        await expect(stop).toBeEnabled();
        expect((await stop.boundingBox())?.height).toBeGreaterThanOrEqual(44);
        const notice = await status.boundingBox(), composer = await page.locator('.composer-surface').boundingBox();
        if (!notice || !composer) throw new Error('Missing preparation notice or composer');
        expect(notice.x).toBeCloseTo(composer.x);
        expect(notice.width).toBeCloseTo(composer.width);
        expect(composer.y - (notice.y + notice.height)).toBeGreaterThanOrEqual(0);
        expect(composer.y - (notice.y + notice.height)).toBeLessThan(24);
        expect(await status.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        await transcript.evaluate(element => { element.scrollTop = 0; });
        await expect(latest).toBeVisible();
        const jump = await latest.boundingBox();
        expect(jump && jump.y + jump.height <= notice.y).toBe(true);
        expect(await status.boundingBox()).toEqual(notice);
        await latest.click();
        await expect(latest).toHaveCount(0);
        const lastReply = transcript.locator('.part.assistant').last();
        await expect(lastReply).toBeInViewport();
        const reply = await lastReply.boundingBox();
        expect(reply && reply.y + reply.height <= notice.y).toBe(true);
        await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-preparation-notice.png`) });
        const trigger = page.getByRole('button', { name: /Chat details$/ });
        if (await trigger.isVisible() && await trigger.getAttribute('aria-expanded') === 'false') await trigger.click();
        await page.getByRole('button', { name: 'Guidance', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Guidance', exact: true });
        await expect(dialog.getByRole('status')).toHaveText('Preparing memory…');
        await expect(dialog.getByLabel('Author’s note')).toBeDisabled();
        await expect(dialog.getByLabel('Depth', { exact: true })).toHaveValue('0');
        await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-preparing.png`) });
        await dialog.getByRole('button', { name: 'Close Guidance' }).click();
        const details = page.getByRole('button', { name: /Chat details$/ });
        if (await details.isVisible() && await details.getAttribute('aria-expanded') === 'true') await details.click();
      }
    } finally {
      if (jobId) await page.request.post(`/api/context/jobs/${jobId}/cancel`, { headers, data: {} });
      await page.request.post('/__test/mode', { data: { mode: 'normal' } });
    }
  });
}

test('shows the empty example dialogue directly after Scenario on the Character profile', async ({ page, browserApp }, testInfo) => {
  await register(page);
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Characters');
  await page.getByRole('button', { name: 'New character', exact: true }).click();
  const profile = page.getByRole('tabpanel', { name: 'Profile', exact: true });
  const example = profile.getByRole('textbox', { name: 'Example dialogue', exact: true });
  const scenario = profile.getByRole('textbox', { name: 'Scenario', exact: true });
  await scenario.press('Tab');
  await expect(scenario).toBeFocused();
  const top = (await example.boundingBox())!.y;
  const preceding = (await scenario.boundingBox())!;
  expect(top).toBeGreaterThanOrEqual(preceding.y + preceding.height);
  await example.focus();
  await expect(example).toHaveValue('');
  await expect(example).toHaveAttribute('placeholder', '<START>\n{{user}}: \n{{char}}:');
  await expect(example).toHaveAccessibleDescription('Show how the character sounds in a short exchange. Start each new example with <START>. ≈ 0 tok.');
  for (const theme of themeSchema.options) {
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    expect((await page.request.put('/api/application/appearance', { headers: { Origin: browserApp.url }, data: {
      revision: appearance.revision, settings: { ...appearance.settings, theme },
    } })).ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 850 });
      await example.scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-example.png`) });
    }
  }
});

test('Character and Persona choices follow each Library sort in new and existing chats', async ({ page, browserApp }) => {
  await register(page);
  await addChatModel(page);
  const headers = { Origin: browserApp.url };
  for (const kind of ['characters', 'personas']) {
    for (const name of ['Zulu', 'Alpha']) {
      const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
      const data = kind === 'characters' ? { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '' } : { name, description: '' };
      expect((await page.request.post('/api/library', { headers, data: { kind, revision: library.revision, data } })).ok()).toBe(true);
    }
  }
  await page.getByRole('button', { name: 'Libraries', exact: true }).click();
  for (const category of ['Characters', 'Personas']) {
    await page.getByRole('button', { name: category, exact: true }).click();
    await page.getByRole('combobox', { name: `Sort ${category.toLowerCase()}`, exact: true }).click();
    await page.getByRole('option', { name: category === 'Characters' ? 'Name Z–A' : 'Name A–Z', exact: true }).click();
  }
  await selectLibraryCategory(page, 'Chats');
  await openChatCreation(page);
  const check = async (newChat: boolean) => {
    for (const [label, names] of [['Character', ['Zulu', 'Alpha']], ['Persona', ['Alpha', 'Zulu']]] as const) {
      await page.getByRole('button', { name: label, exact: true }).click();
      const picker = page.getByRole('dialog', { name: `Select ${label.toLowerCase()}`, exact: true });
      await expect(picker.getByRole('button', { name: newChat && label === 'Character' ? 'Clear selection' : `No ${label.toLowerCase()}`, exact: true })).toBeVisible();
      const options = picker.getByRole('region', { name: 'Search results' }).getByRole('button');
      await expect(options).toHaveCount(names.length);
      for (const [index, name] of names.entries()) await expect(options.nth(index)).toHaveAccessibleName(name);
      await picker.getByRole('button', { name: 'Alpha', exact: true }).click();
    }
  };
  await check(true);
  await page.getByRole('button', { name: 'Start chat', exact: true }).click();
  await openNewChatSettings(page);
  await expect(page.getByRole('region', { name: 'Chat settings', exact: true })).toBeVisible();
  await check(false);
});

test('reuses the file drop box and fits the Russian editing controls across themes', async ({ page, browserApp }, testInfo) => {
  test.setTimeout(60_000);
  await register(page);
  const headers = { Origin: browserApp.url };
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const connectionName = 'Connection with saved key';
  const connection = await page.request.post('/api/library', { headers, data: {
    revision: library.revision, kind: 'connections', apiKey: 'synthetic-key-only',
    data: { name: connectionName, endpoint, model: 'synthetic', contextWindow: 20_000, maxOutputTokens: 512, customParameters: {} },
  } });
  expect(connection.ok(), await connection.text()).toBe(true);
  await navigateWorkspace(page, 'Settings');
  const languageActions = page.getByRole('button', { name: 'Language file actions', exact: true });
  const drop = page.getByRole('button', { name: 'Drop file here or click to browse', exact: true });
  await languageActions.click();
  await page.getByRole('menuitem', { name: 'Import language file', exact: true }).click();
  await expect(drop).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(languageActions).not.toBeFocused();
  await page.getByRole('button', { name: 'Select file...', exact: true }).click();
  await expect(drop).toBeVisible();
  await page.keyboard.press('Escape');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Characters');
  await page.getByRole('button', { name: 'New character', exact: true }).click();
  const choosePicture = page.getByRole('button', { name: 'Choose picture', exact: true });
  await choosePicture.click();
  await expect(drop).toBeVisible();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  const picker = page.waitForEvent('filechooser');
  await choosePicture.click();
  await (await picker).setFiles([]);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
  await page.getByRole('option', { name: 'Русский', exact: true }).click();

  for (const theme of themeSchema.options) {
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const result = await page.request.put('/api/application/appearance', { headers, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } } });
    expect(result.ok(), await result.text()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 801, 800, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await navigateWorkspace(page, 'Библиотека');
      await selectLibraryCategory(page, 'Подключения', 'Разделы библиотеки');
      await page.getByRole('button', { name: connectionName, exact: true }).click();
      const key = page.getByLabel('API-ключ', { exact: true });
      const remove = page.getByRole('checkbox', { name: 'Удалить сохранённый API-ключ', exact: true });
      await expect(key).toHaveValue('');
      await remove.scrollIntoViewIfNeeded();
      const removeLabel = page.getByText('Удалить сохранённый API-ключ', { exact: true });
      await expect(key).toBeInViewport({ ratio: 1 });
      await expect(removeLabel).toBeInViewport({ ratio: 1 });
      const [inputBox, labelBox] = await Promise.all([key.boundingBox(), removeLabel.boundingBox()]);
      if (!inputBox || !labelBox) throw new Error('Missing saved-key controls');
      expect(labelBox.y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
      expect(labelBox.x).toBeCloseTo(inputBox.x);
      expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(inputBox.x + inputBox.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: testInfo.outputPath(`saved-key-${theme}-${width}.png`) });
      await remove.check();
      await expect(key).toBeDisabled();
      await remove.uncheck();
      await expect(key).toBeEnabled();
      await page.getByRole('button', { name: 'Отмена', exact: true }).click();
      await navigateWorkspace(page, 'История');
      if (width <= 800) await page.getByRole('button', { name: /О чате$/ }).click();
      await page.getByRole('button', { name: 'Указания', exact: true }).click();
      const note = page.getByRole('dialog', { name: 'Указания', exact: true });
      const role = note.getByRole('combobox', { name: 'Роль', exact: true });
      await role.click();
      await note.getByRole('option', { name: 'пользователь', exact: true }).click();
      await expect(role).toHaveText('пользователь');
      const lines = await role.locator('.select-label').evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length;
      });
      expect(lines).toBe(1);
      await note.screenshot({ path: testInfo.outputPath(`author-role-${theme}-${width}.png`) });
      await note.getByRole('button', { name: 'Закрыть указания', exact: true }).click();
    }
  }
});
