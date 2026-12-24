import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';
import { addChatCharacter, addChatModel, chooseNewChatCharacter, openNewChatSettings, openChatCreation } from './chat-tools';
import { expect, type Page, type Route } from '@playwright/test';
import { defaultPrompt, type LibrarySnapshot } from '../../src/shared/library';
import { defaultContextPreset } from '../../src/shared/context';
import { defaultChatPolicy, type ChatDefaultsStatus, type ChatDefaultKind } from '../../src/shared/chat-defaults';
import type { ChatSnapshot } from '../../src/shared/contracts';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';

const readLibrary = (page: Page): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
const readDefaults = (page: Page): Promise<ChatDefaultsStatus> => page.request.get('/api/application/chat-defaults').then(response => response.json());

test('Cache-first defaults apply to new chats and the optional limit can be removed independently', async ({ page }, testInfo) => {
  const f = await setupScene(page);
  const before = (await f.state()).settings;
  const openDefaults = async () => {
    await navigateWorkspace(page, 'Settings');
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets' }).click();
  };
  await openDefaults();
  const defaults = page.getByRole('region', { name: 'New chat defaults', exact: true });
  const toggle = defaults.getByRole('checkbox', { name: 'Set a lower input limit' });
  const mode = defaults.getByRole('combobox', { name: 'Memory mode' });
  await mode.click();
  const cache = page.getByRole('option', { name: 'Cache-first', exact: true });
  await expect(cache).toHaveAccessibleDescription(/discount/);
  await cache.click();
  await expect(mode).toHaveAccessibleDescription(/Pricing/);
  await expect(defaults.getByRole('textbox', { name: 'Target input tokens' })).toHaveAccessibleDescription(/only if/);
  await toggle.check();
  const ceiling = defaults.getByRole('textbox', { name: 'Input limit (tokens)' });
  await ceiling.fill('16000');
  await expect.poll(async () => (await readDefaults(page)).settings).toMatchObject({ cacheInputLimit: 16_000, memoryMode: 'cache' });
  for (const theme of themeSchema.options) {
    await f.setTheme(theme);
    await openDefaults();
    await expect(ceiling).toHaveValue('16000');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await defaults.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await defaults.screenshot({ path: testInfo.outputPath(`cache-defaults-${theme}-${width}.png`) });
      await mode.press('Enter');
      await expect(cache).toBeInViewport({ ratio: 1 });
      const menu = page.getByRole('listbox', { name: 'Memory mode' });
      await expect(menu.getByRole('option').first()).toBeInViewport({ ratio: 1 });
      await menu.screenshot({ path: testInfo.outputPath(`mode-options-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await expect(mode).toBeFocused();
    }
  }
  const { id } = await f.write('/api/chats', { title: 'A second story', characterId: null, personaId: null });
  const settings = async (): Promise<ChatSnapshot> => page.request.get(`/api/chats/${id}`).then(response => response.json());
  await toggle.uncheck();
  await expect.poll(async () => (await readDefaults(page)).settings.cacheInputLimit).toBeUndefined();
  expect((await readDefaults(page)).settings.memoryMode).toBe('cache');
  expect((await settings()).settings).toMatchObject({ memoryMode: 'cache', cacheInputLimit: 16_000, targetInputTokens: 32_000 });
  expect((await f.state()).settings).toEqual(before);
  expect(await f.calls()).toHaveLength(0);
});

for (const width of [1440, 390]) {
  test(`sets new-chat input defaults without modifying the current chat at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await setupScene(page, 'Mira waits.');
    const before = (await f.state()).settings;
    const categories = page.getByRole('navigation', { name: 'Settings categories' });
    const openDefaults = async () => {
      await navigateWorkspace(page, 'Settings');
      await categories.getByRole('button', { name: 'Chats & presets', exact: true }).click();
    };
    await openDefaults();
    const defaults = page.getByRole('region', { name: 'New chat defaults', exact: true });
    const target = defaults.getByRole('textbox', { name: 'Target input tokens', exact: true });
    const mode = defaults.getByRole('combobox', { name: 'Memory mode', exact: true });
    await expect(target).toHaveValue('32000');
    await expect(mode).toHaveText('Maximum compression');
    for (const invalid of ['0', '1.5', '']) {
      await target.fill(invalid);
      await mode.focus();
      await expect(mode).toBeFocused();
      await expect(defaults.getByRole('alert')).toContainText('Enter a whole number');
      await expect(target).toHaveAccessibleDescription(/Enter a whole number/);
      await expect(target).toHaveValue(invalid);
      expect((await readDefaults(page)).settings.targetInputTokens).toBe(defaultChatPolicy.targetInputTokens);
    }
    await target.fill('24000');
    await target.press('Enter');
    await expect(target).not.toBeFocused();
    await expect(defaults.getByRole('alert')).toHaveCount(0);
    await mode.click();
    await page.getByRole('option', { name: 'Fit input target', exact: true }).click();
    await expect.poll(async () => (await readDefaults(page)).settings).toMatchObject({ targetInputTokens: 24000, memoryMode: 'target' });
    await page.reload();
    await openDefaults();
    await expect(target).toHaveValue('24000');
    await expect(mode).toHaveText('Fit input target');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`new-chat-defaults-${width}.png`) });
    await expect.poll(async () => (await f.state()).settings).toEqual(before);

    const earlier = await readLibrary(page);
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Chats');
    await openChatCreation(page);
    await page.getByRole('button', { name: 'Start chat', exact: true }).click();
    await expect.poll(async () => (await readLibrary(page)).chats.length).toBe(earlier.chats.length + 1);
    const created = (await readLibrary(page)).chats.find(chat => !earlier.chats.some(old => old.id === chat.id));
    if (!created) throw new Error('Missing created chat');
    const snapshot: ChatSnapshot = await page.request.get(`/api/chats/${created.id}`).then(response => response.json());
    expect(snapshot.settings.targetInputTokens).toBe(24000);
    expect(snapshot.settings.memoryMode ?? 'target').toBe('target');
  });
}

for (const width of [1440, 390]) {
  test(`fresh installations use Maximum compression and both English presets at ${width}px`, async ({ page, browserApp }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
    expect((await readDefaults(page)).settings).toEqual({ connections: null, targetInputTokens: 32_000, memoryMode: 'maximum' });
    const library = await readLibrary(page);
    const builtIns = [
      { category: 'Prompts', preset: library.prompts.find(item => item.id === 'default-en') },
      { category: 'Memory presets', preset: library.contexts.find(item => item.id === 'default-context-en') },
    ];
    const headers = { Origin: browserApp.url };
    for (const theme of themeSchema.options) {
      const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
      const saved = await page.request.put('/api/application/appearance', { headers, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } } });
      expect(saved.ok()).toBe(true);
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await navigateWorkspace(page, 'Settings');
      await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets', exact: true }).click();
      const defaults = page.getByRole('region', { name: 'New chat defaults', exact: true });
      await expect(defaults.getByRole('combobox', { name: 'Memory mode', exact: true })).toHaveText('Maximum compression');
      const target = defaults.getByRole('textbox', { name: 'Target input tokens', exact: true });
      await target.fill('0');
      await target.press('Enter');
      await expect(target).not.toBeFocused();
      await expect(defaults.getByRole('alert')).toBeVisible();
      await defaults.screenshot({ path: testInfo.outputPath(`${theme}-maximum-compression-${width}.png`), animations: 'disabled' });
      await navigateWorkspace(page, 'Libraries');
      for (const { category, preset } of builtIns) {
        if (!preset) throw new Error('Missing factory preset');
        await selectLibraryCategory(page, category);
        await expect(page.getByRole('button', { name: `Set ${preset.name} as default`, exact: true })).toHaveAttribute('aria-pressed', 'false');
        await page.screenshot({ path: testInfo.outputPath(`${theme}-${preset.id}-${width}.png`), animations: 'disabled' });
      }
    }
    await addChatModel(page);
    await addChatCharacter(page, 'Factory defaults character');
    await selectLibraryCategory(page, 'Chats');
    await openChatCreation(page);
    await chooseNewChatCharacter(page, 'Factory defaults character');
    await page.getByRole('button', { name: 'Start chat', exact: true }).click();
    await openNewChatSettings(page);
    await expect(page.getByRole('radio', { name: 'Maximum compression', exact: true })).toBeChecked();
    for (const { category, preset } of builtIns) {
      if (!preset) throw new Error('Missing factory preset');
      await expect(page.getByRole('combobox', { name: category === 'Prompts' ? 'Prompt preset' : 'Memory preset', exact: true })).toContainText(preset.name);
    }
    const created = (await readLibrary(page)).chats.find(chat => !library.chats.some(old => old.id === chat.id));
    if (!created) throw new Error('Missing created chat');
    const snapshot: ChatSnapshot = await page.request.get(`/api/chats/${created.id}`).then(response => response.json());
    expect(snapshot.settings).toMatchObject({ promptId: 'default-en', contextPresetId: 'default-context-en', memoryMode: 'maximum' });
  });
}

for (const width of [1440, 390]) {
  test(`bookmarks persist defaults for all new-chat selections at ${width}px`, async ({ page, browserApp }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
    const headers = { Origin: browserApp.url };
    const before = await readLibrary(page);
    const oldChat = before.chats[0];
    const oldState: ChatSnapshot | null = oldChat ? await page.request.get(`/api/chats/${oldChat.id}`).then(response => response.json()) : null;
    const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
    const fixtures: { kind: ChatDefaultKind; category: string; label: string; name: string; data: object; id?: string }[] = [
      { kind: 'prompts', category: 'Prompts', label: 'Prompt preset', name: `Bookmarked prompt ${width}`, data: defaultPrompt },
      { kind: 'connections', category: 'Connections', label: 'Connection', name: `Bookmarked connection ${width}`, data: { endpoint, model: 'mock', contextWindow: 100000, maxOutputTokens: 1000, customParameters: {} } },
      { kind: 'contexts', category: 'Memory presets', label: 'Memory preset', name: `Bookmarked context ${width}`, data: defaultContextPreset },
    ];
    const character = `Bookmarked defaults character ${width}`;
    await addChatCharacter(page, character);
    for (const fixture of fixtures) {
      const response = await page.request.post('/api/library', { headers, data: { kind: fixture.kind, revision: (await readLibrary(page)).revision, data: { ...fixture.data, name: fixture.name } } });
      expect(response.ok(), await response.text()).toBe(true);
      fixture.id = (await response.json()).id;
    }
    await navigateWorkspace(page, 'Libraries');
    for (const fixture of fixtures) {
      await selectLibraryCategory(page, fixture.category);
      const set = page.getByRole('button', { name: `Set ${fixture.name} as default`, exact: true });
      await expect(set).toHaveAttribute('aria-pressed', 'false');
      if (fixture.kind === 'prompts') {
        // Failed writes never show a committed filled bookmark.
        const failSave = (route: Route) => route.request().method() === 'PUT'
          ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic defaults save failure.' }) })
          : route.continue();
        await page.route('**/api/application/chat-defaults', failSave);
        await set.click();
        await expect(page.getByRole('alert')).toContainText('Synthetic defaults save failure.');
        await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
        await expect(set).toHaveAttribute('aria-pressed', 'false');
        await page.unroute('**/api/application/chat-defaults', failSave);
      }
      await set.click();
      await expect(page.getByRole('button', { name: `Clear ${fixture.name} as default`, exact: true })).toHaveAttribute('aria-pressed', 'true');
      expect((await readDefaults(page)).settings[fixture.kind]).toBe(fixture.id);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`default-${fixture.kind}-${width}.png`), fullPage: true });
    }
    // Choosing another default in a category replaces the previous bookmark.
    await selectLibraryCategory(page, 'Prompts');
    const builtIn = (await readLibrary(page)).prompts.find(item => item.id === 'default');
    if (!builtIn) throw new Error('Missing built-in prompt');
    await page.getByRole('button', { name: `Set ${builtIn.name} as default`, exact: true }).click();
    const prompt = fixtures.find(fixture => fixture.kind === 'prompts');
    if (!prompt) throw new Error('Missing prompt fixture');
    await expect(page.getByRole('button', { name: `Set ${prompt.name} as default`, exact: true })).toHaveAttribute('aria-pressed', 'false');
    await page.getByRole('button', { name: `Set ${prompt.name} as default`, exact: true }).click();
    await page.reload();
    await navigateWorkspace(page, 'Libraries');
    await expect(page.getByRole('button', { name: `Clear ${prompt.name} as default`, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await selectLibraryCategory(page, 'Chats');
    await openChatCreation(page);
    await chooseNewChatCharacter(page, character);
    await page.getByRole('button', { name: 'Start chat', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Conversation', exact: true })).toBeVisible();
    await openNewChatSettings(page);
    for (const fixture of fixtures) await expect(page.getByRole('combobox', { name: fixture.label, exact: true })).toContainText(fixture.name);
    const after = await readLibrary(page);
    const created = after.chats.find(chat => !before.chats.some(old => old.id === chat.id));
    if (!created) throw new Error('Missing created chat');
    const saved: ChatSnapshot = await page.request.get(`/api/chats/${created.id}`).then(response => response.json());
    expect(saved.settings).toMatchObject({ promptId: fixtures[0]?.id, connectionId: fixtures[1]?.id, contextPresetId: fixtures[2]?.id });
    if (oldState) expect(await page.request.get(`/api/chats/${oldState.id}`).then(response => response.json())).toEqual(oldState);
    await page.screenshot({ path: testInfo.outputPath(`default-chat-settings-${width}.png`), fullPage: true });
    // Clear a bookmark without changing the chat that already selected it.
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Prompts');
    await page.getByRole('button', { name: `Clear ${prompt.name} as default`, exact: true }).click();
    await expect(page.getByRole('button', { name: `Set ${prompt.name} as default`, exact: true })).toHaveAttribute('aria-pressed', 'false');
    expect((await readDefaults(page)).settings.prompts).toBeNull();
    const retained: ChatSnapshot = await page.request.get(`/api/chats/${created.id}`).then(response => response.json());
    expect(retained.settings).toEqual(saved.settings);
  });
}

test('offers the remaining prompt as an explicit choice after deletion of the language default', async ({ browserApp, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  await addChatModel(page);
  await addChatCharacter(page, 'Traveler');
  const removed = await page.request.delete('/api/library/default-en', {
    headers: { Origin: browserApp.url }, data: { revision: (await readLibrary(page)).revision, kind: 'prompts' },
  });
  expect(removed.ok(), await removed.text()).toBe(true);
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Chats');
  await openChatCreation(page);
  const panel = page.getByRole('region', { name: 'Prompt', exact: true });
  const start = page.getByRole('button', { name: 'Start chat', exact: true });
  await expect(panel).toContainText('Choose a prompt preset');
  await expect(start).toBeDisabled();
  await panel.getByRole('combobox').click();
  await page.getByRole('option', { name: defaultPrompt.name, exact: true }).click();
  await expect(start).toBeEnabled();
  const created = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/chats');
  await start.click();
  const { id } = await (await created).json();
  const snapshot: ChatSnapshot = await page.request.get(`/api/chats/${id}`).then(response => response.json());
  expect(snapshot.settings).toMatchObject({ promptId: 'default', contextPresetId: 'default-context-en' });
});

test.describe('Russian first launch', () => {
  test.use({ starterChat: false, locale: 'ru-RU' });

  test('a fresh Russian workspace uses the bundled Russian memory preset for the first new chat', async ({ browserApp, page }) => {
    const setup = await page.request.post('/api/setup', {
      headers: { Origin: browserApp.url }, data: { password: 'browser-synthetic-password' },
    });
    expect(setup.ok()).toBe(true);
    await page.goto('/');
    await expect(page.getByRole('main', { name: 'Новый чат', exact: true })).toBeVisible();
    expect((await readLibrary(page)).chats).toHaveLength(0);
    await addChatModel(page);
    await addChatCharacter(page, 'First-run character');
    await page.reload();
    await chooseNewChatCharacter(page, 'First-run character', 'ru');
    await page.getByRole('button', { name: 'Начать чат', exact: true }).click();
    await openNewChatSettings(page, 'ru');
    await expect(page.getByRole('combobox', { name: 'Пресет памяти', exact: true })).toContainText('Эпистемика 1.5-RU');
    const current = await readLibrary(page);
    expect(current.chats).toHaveLength(1);
    const chat: ChatSnapshot = await page.request.get(`/api/chats/${current.chats[0].id}`).then(response => response.json());
    expect(chat.settings).toMatchObject({ promptId: 'default', contextPresetId: 'default-context' });
    expect(current.contexts.find(preset => preset.id === 'default-context')).toMatchObject({
      minTail: 5, minTailTokens: 2_000, retainedPerLevel: 3, connectionId: null,
      extractionPrompt: expect.stringContaining('complete summary in Russian'),
      promotionPrompt: expect.stringContaining('complete compressed replacement in Russian'),
    });
    expect((await readDefaults(page)).settings).not.toHaveProperty('contexts');
  });
});

test.describe('Empty prompt library', () => {
  test.use({ starterChat: false });

  test('offers a usable path to add a prompt from an empty prompt library', async ({ browserApp, page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
    await addChatModel(page);
    await addChatCharacter(page, 'Traveler');
    for (const { id } of (await readLibrary(page)).prompts) {
      const removed = await page.request.delete('/api/library/' + id, {
        headers: { Origin: browserApp.url }, data: { revision: (await readLibrary(page)).revision, kind: 'prompts' },
      });
      expect(removed.ok(), await removed.text()).toBe(true);
    }
    await page.reload();
    const prompt = page.getByRole('region', { name: 'Prompt', exact: true });
    await expect(page.getByRole('button', { name: 'Start chat', exact: true })).toBeDisabled();
    const open = prompt.getByRole('button', { name: 'Open prompt library' });
    await expect(open).toBeVisible();
    await open.scrollIntoViewIfNeeded();
    await expect(open).toBeInViewport({ ratio: 1 });
    await open.click();
    await expect(page.getByRole('button', { name: 'New prompt', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import prompt preset', exact: true })).toBeVisible();
  });
});
