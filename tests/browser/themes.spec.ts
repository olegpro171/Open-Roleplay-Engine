import { navigateWorkspace } from './workspace-navigation';
import { expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { test } from './isolated-app';
import { appearanceStatusSchema, themeSchema, type Theme } from '../../src/shared/appearance';
import { faviconLinks, installIconLinks } from '../../src/shared/favicon';
import type { LibrarySnapshot } from '../../src/shared/library';
import type { ChatSnapshot } from '../../src/shared/contracts';
import { defaultContextPreset } from '../../src/shared/context';
import { openChatTool } from './chat-tools';
import { createCompactPrompt } from './compact-prompt';
import { selectLibraryCategory } from './library-card-helpers';

const themeCases = [
  { theme: 'light', label: 'Light', russian: 'Светлая', character: '#805638', persona: '#405e78', speech: 'rgb(128, 86, 56)', personaSpeech: 'rgb(64, 94, 120)', chrome: '#eeebe5', page: 'rgb(247, 245, 241)', input: 'rgb(255, 255, 255)', scheme: 'light' },
  { theme: 'midnight-black', label: 'Midnight Black', russian: 'Полночная чёрная', character: '#e8e8e8', persona: '#e8e8e8', speech: 'rgb(232, 232, 232)', personaSpeech: 'rgb(232, 232, 232)', chrome: /^#(?:000|000000)$/, page: 'rgb(0, 0, 0)', input: 'rgb(0, 0, 0)', scheme: 'dark' },
  { theme: 'porcelain', label: 'Porcelain', russian: 'Фарфор', character: '#903b40', persona: '#262424', speech: 'rgb(144, 59, 64)', personaSpeech: 'rgb(38, 36, 36)', chrome: '#fcfaf8', page: 'rgb(252, 250, 248)', input: 'rgb(252, 250, 248)', scheme: 'light' },
] as const;

async function expectThemeIconLinks(page: Page, theme: Theme, initialHtml?: string, installTheme = theme) {
  const { png, svg } = faviconLinks(theme);
  const { appleTouch, manifest } = installIconLinks(installTheme);
  for (const [selector, href] of [
    ['link[rel="icon"][type="image/png"]', png],
    ['link[rel="icon"][type="image/svg+xml"]', svg],
    ['link[rel="apple-touch-icon"][sizes="180x180"]', appleTouch],
    ['link[rel="manifest"]', manifest],
  ]) {
    await expect(page.locator(`head ${selector}`)).toHaveAttribute('href', href);
    if (initialHtml !== undefined) expect(initialHtml).toContain(`href="${href}"`);
  }
}

test('pins the offered app icon across live theme changes and reloads, and resumes following on request', async ({ page, context, browserApp }, testInfo) => {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  const openAppearance = async () => {
    await navigateWorkspace(page, 'Settings');
    await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Interface', exact: true }).click();
  };
  const settings = page.getByRole('region', { name: 'Interface', exact: true });
  const theme = settings.getByRole('combobox', { name: 'Theme', exact: true });
  const follow = settings.getByRole('checkbox', { name: 'Update app icon with the theme', exact: true });
  const chooseTheme = async (label: string) => {
    await theme.click();
    await page.getByRole('option', { name: label, exact: true }).click();
  };
  const path = '/api/application/appearance';
  const read = async () => appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));

  await openAppearance();
  await expect(follow).toBeChecked();
  await chooseTheme('Light');
  await expectThemeIconLinks(page, 'light');
  const observer = await context.newPage();
  await observer.goto('/');

  let fail = true;
  await page.route(`**${path}`, route => route.request().method() === 'PUT' && fail
    ? route.fulfill({ status: 503, json: { message: 'Synthetic icon preference save failure' } }) : route.continue());
  await theme.press('Tab');
  await expect(follow).toBeFocused();
  await follow.press('Space');
  await expect(page.getByRole('alert')).toContainText('Synthetic icon preference save failure');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(follow).not.toBeChecked();
  expect((await read()).settings.appIconTheme).toBeNull();
  fail = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(async () => (await read()).settings.appIconTheme).toBe('light');
  await expect(page.getByRole('alert')).toHaveCount(0);

  for (const choice of [{ theme: 'dark', label: 'Dark' } as const, ...themeCases]) {
    await chooseTheme(choice.label);
    await expect(page.locator('html')).toHaveAttribute('data-theme', choice.theme);
    await expectThemeIconLinks(page, choice.theme, undefined, 'light');
    const crest = page.locator('.topbar .brand img');
    await expect(crest).toHaveAttribute('src', faviconLinks(choice.theme).svg);
    for (const width of [1440, 1101, 1100, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(follow).toBeInViewport({ ratio: 1 });
      await expect(follow).not.toBeChecked();
      if (width > 1100) {
        await expect(crest).toBeInViewport({ ratio: 1 });
        await expect(crest).toHaveCSS('width', '60px');
        await expect(page.locator('.topbar')).toHaveCSS('height', '76px');
        await crest.evaluate(img => (img as HTMLImageElement).decode());
        await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeInViewport({ ratio: 1 });
      } else {
        await expect(crest).toBeHidden();
      }
      if (width === 1440 || width === 390) {
        await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`${choice.theme}-pinned-${width}.png`) });
      }
    }
  }
  await expectThemeIconLinks(observer, 'porcelain', undefined, 'light');
  const loginContext = await context.browser()?.newContext();
  if (!loginContext) throw new Error('Missing browser');
  try {
    const login = await loginContext.newPage();
    const response = await login.goto(browserApp.url);
    if (!response) throw new Error('Missing sign-in response');
    await expect(login.getByLabel('Owner password')).toBeVisible();
    await expectThemeIconLinks(login, 'porcelain', await response.text(), 'light');
  } finally { await loginContext.close(); }

  await page.reload();
  await openAppearance();
  await expect(follow).not.toBeChecked();
  await expectThemeIconLinks(page, 'porcelain', undefined, 'light');
  await follow.check();
  await expectThemeIconLinks(page, 'porcelain');
  await expectThemeIconLinks(observer, 'porcelain');
  expect((await read()).settings.appIconTheme).toBeNull();
  await observer.close();
});

test('serves the tested favicon and install artwork for every theme', async ({ request }) => {
  for (const theme of themeSchema.options) {
    const { svg, png } = faviconLinks(theme);
    const { manifest, appleTouch } = installIconLinks(theme);
    const response = await request.get(manifest);
    expect(response.ok(), manifest).toBe(true);
    const manifestFile = await readFile(new URL(`../../public${manifest}`, import.meta.url), 'utf8');
    const served: { icons: { src: string }[] } = await response.json();
    expect(served).toEqual(JSON.parse(manifestFile));
    for (const [href, type] of [
      [svg, 'image/svg+xml'], [png, 'image/png'], [appleTouch, 'image/png'],
      ...served.icons.map(icon => [icon.src, 'image/png']),
    ]) {
      const asset = await request.get(href);
      expect(asset.ok(), href).toBe(true);
      expect(asset.headers()['content-type'], href).toContain(type);
      const artwork = await readFile(new URL(`../../public${href}`, import.meta.url));
      expect((await asset.body()).equals(artwork), href).toBe(true);
    }
  }
});

for (const choice of themeCases) for (const width of [1440, 390]) test(`${choice.theme} saves recover, synchronize and preserve speech overrides at ${width}px`, async ({ page, context, browserApp }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  const headers = { Origin: browserApp.url };
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const read = async () => appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Interface', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Interface', exact: true });
  const chatAppearance = page.getByRole('region', { name: 'Chat appearance', exact: true });
  const preview = chatAppearance.getByRole('region', { name: 'Chat text preview' });
  const userSpeech = preview.locator('.part.user .direct-speech');
  const assistantSpeech = preview.locator('.part.assistant .direct-speech');
  const theme = settings.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(theme).toHaveText('Dark');
  await page.screenshot({ animations: 'disabled', path: testInfo.outputPath('dark-settings.png') });
  const observer = await context.newPage();
  await observer.goto('/');
  await expect(observer.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  await expect(observer.locator('html')).toHaveAttribute('data-theme', 'dark');
  let fail = true;
  await page.route('**/api/application/appearance', route => route.request().method() === 'PUT' && fail
    ? route.fulfill({ status: 503, json: { message: 'Synthetic theme save failure' } }) : route.continue());
  await theme.click();
  await page.getByRole('option', { name: choice.label, exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic theme save failure');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(theme).toHaveText(choice.label);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(observer.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect((await read()).settings.theme).toBe('dark');
  await expectThemeIconLinks(page, 'dark');
  fail = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', choice.theme);
  await expect(observer.locator('html')).toHaveAttribute('data-theme', choice.theme);
  await expectThemeIconLinks(page, choice.theme);
  await expectThemeIconLinks(observer, choice.theme);
  await expect(page.getByRole('button', { name: 'Default character speech color', exact: true })).toContainText(choice.character.toUpperCase());
  await expect(page.getByRole('button', { name: 'Default persona speech color', exact: true })).toContainText(choice.persona.toUpperCase());
  await expect(userSpeech).toHaveCSS('color', choice.personaSpeech);
  await expect(assistantSpeech).toHaveCSS('color', choice.speech);
  await expect(page.locator('html')).toHaveCSS('color-scheme', choice.scheme);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', choice.chrome);
  await expect(theme).toHaveCSS('background-color', choice.input);
  await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`${choice.theme}-settings.png`) });
  await chatAppearance.getByRole('button', { name: 'Default character speech color', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Choose color', exact: true });
  const pickerPreview = picker.getByRole('region', { name: 'Chat text preview', exact: true });
  await expect(pickerPreview).toHaveCSS('background-color', choice.page);
  await expect(pickerPreview.locator('.part.user .direct-speech')).toHaveCSS('color', choice.personaSpeech);
  await expect(pickerPreview.locator('.part.assistant .direct-speech')).toHaveCSS('color', choice.speech);
  await expect(pickerPreview).toBeInViewport({ ratio: 1 });
  await expect(picker.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 });
  await picker.screenshot({ path: testInfo.outputPath(`${choice.theme}-color-picker.png`) });
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await theme.press('ArrowDown');
  await expect(page.getByRole('option', { name: choice.label, exact: true })).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`${choice.theme}-theme-menu.png`) });
  await page.keyboard.press('Escape');

  // A competing save while this window has an old revision preserves unrelated fields.
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  await page.route('**/api/application/appearance', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    if (!held) { held = true; await gate; }
    await route.fallback();
  });
  await theme.click();
  await page.getByRole('option', { name: 'Dark', exact: true }).click();
  await expect.poll(() => held).toBe(true);
  const current = await read();
  const overrides = { characterSpeechColor: '#765432', personaSpeechColor: choice.persona };
  const external = await page.request.put('/api/application/appearance', { headers, data: { revision: current.revision, settings: { ...current.settings, chatTextScale: 110, ...overrides } } });
  expect(external.ok()).toBe(true);
  release();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(async () => (await read()).settings).toEqual({ ...current.settings, theme: 'dark', chatTextScale: 110, ...overrides });
  await expect(page.getByRole('button', { name: 'Default character speech color', exact: true })).toContainText('#765432');
  await theme.click();
  await page.getByRole('option', { name: choice.label, exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', choice.theme);
  await expect(userSpeech).toHaveCSS('color', choice.personaSpeech);
  await expect(assistantSpeech).toHaveCSS('color', 'rgb(118, 84, 50)');
  // A saved override can match the current theme swatch and still need a reset.
  const personaPicker = chatAppearance.getByRole('button', { name: 'Default persona speech color', exact: true });
  const restorePersona = chatAppearance.getByRole('button', { name: 'Restore theme color for persona speech', exact: true });
  await restorePersona.press('Enter');
  await expect(personaPicker).toBeFocused();
  await expect(restorePersona).toHaveCount(0);
  await expect(personaPicker).toHaveAccessibleDescription('From theme');
  await expect(personaPicker).toContainText(choice.persona.toUpperCase());
  await expect.poll(async () => (await read()).settings).toMatchObject({ ...overrides, personaSpeechColor: null });
  await chatAppearance.getByRole('button', { name: 'Restore theme color for character speech', exact: true }).click();
  await expect.poll(async () => (await read()).settings.characterSpeechColor).toBeNull();
  await expect(assistantSpeech).toHaveCSS('color', choice.speech);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', choice.theme);
  const fresh = await context.browser()?.newContext({ viewport: { width, height: 900 } });
  if (!fresh) throw new Error('Missing browser');
  try {
    const login = await fresh.newPage();
    const response = await login.goto(browserApp.url);
    if (!response) throw new Error('Missing sign-in response');
    await expect(login.getByLabel('Owner password')).toBeVisible();
    await expect(login.locator('html')).toHaveAttribute('data-theme', choice.theme);
    await expectThemeIconLinks(login, choice.theme, await response.text());
    await expect(login.locator('html')).toHaveCSS('background-color', choice.page);
    if (choice.theme === 'porcelain') {
      const signIn = login.getByRole('button', { name: 'Sign in', exact: true });
      await expect(signIn).toHaveCSS('background-color', 'rgb(144, 59, 64)');
      await expect(signIn).toHaveCSS('color', 'rgb(255, 255, 255)');
    }
    await login.screenshot({ path: testInfo.outputPath(`${choice.theme}-login.png`) });
  } finally { await fresh.close(); }
  await navigateWorkspace(page, 'Libraries');
  for (const card of [
    { category: 'Characters', create: 'New character', kind: 'characters', color: choice.character },
    { category: 'Personas', create: 'New persona', kind: 'personas', color: choice.persona },
  ] as const) {
    const name = `${choice.label} ${card.kind} default ${width}`;
    await selectLibraryCategory(page, card.category);
    await page.getByRole('button', { name: card.create, exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Speech color', exact: true }).click();
    await expect(picker.getByRole('textbox', { name: 'Hex color', exact: true })).toHaveValue(card.color);
    await picker.getByRole('button', { name: 'Apply color', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Speech color', exact: true })).toContainText(card.color.toUpperCase());
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
    const saved: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
    expect(saved[card.kind].find(item => item.name === name)?.speechColor).toBe(card.color);
  }
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
  await page.getByRole('option', { name: /Русский/ }).click();
  await expect(page.getByRole('combobox', { name: 'Тема', exact: true })).toHaveText(choice.russian);
  await expect(page.getByRole('checkbox', { name: 'Обновлять значок приложения при смене темы', exact: true })).toBeChecked();
  await observer.close();
});

for (const choice of themeCases) test(`${choice.theme} covers story, menus, memory and editable repair at responsive boundaries`, async ({ page, context, browserApp }, testInfo) => {
  test.setTimeout(90_000);
  const headers = { Origin: browserApp.url };
  const command = async (path: string, data: unknown, method = 'POST'): Promise<unknown> => {
    const response = await page.request.fetch(path, { method, headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const read = async () => appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
  const initial = await read();
  await command('/api/application/appearance', { revision: initial.revision, settings: { ...initial.settings, theme: choice.theme } }, 'PUT');
  await expect(page.locator('html')).toHaveAttribute('data-theme', choice.theme);
  const contrast = await page.evaluate(theme => {
    const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Missing canvas');
    const styles = getComputedStyle(document.documentElement);
    function luminance(role: string) {
      if (!context) throw new Error('Missing canvas');
      context.fillStyle = styles.getPropertyValue(`--${role}`);
      context.fillRect(0, 0, 1, 1);
      const channels = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
        const channel = value / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
      });
      return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
    }
    const pairs = [['text', 'page'], ['muted', 'page'], ['text-faint', 'page'], ['text', 'input-bg'],
      ['accent', 'chrome'], ['muted', 'input-bg'], ['header-highlight', 'chrome'], ['link', 'page'], ['speech-character', 'page'],
      ['on-accent', 'accent'], ['danger-text', 'danger-surface'], ['danger-text-strong', 'danger-surface'],
      ['danger-text-strong', 'danger-surface-strong'], ['warning-text', 'warning-surface'], ['success-text', 'success-surface'], ['info-text', 'info-surface'],
      ['on-danger-button', 'danger-button'], ['on-retained', 'border-strong']];
    if (theme === 'porcelain') pairs.push(['header-highlight', 'accent-selected'], ['text', 'text-selection'], ['muted', 'surface-raised'], ['speech-persona', 'page']);
    return pairs.map(([foreground, background]) => {
        const a = luminance(foreground), b = luminance(background);
        return { foreground, background, ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
      });
  }, choice.theme);
  for (const pair of contrast) expect(pair.ratio, `${pair.foreground} on ${pair.background}`).toBeGreaterThanOrEqual(4.5);
  if (choice.theme === 'midnight-black') {
    const colors = await page.evaluate(() => {
      const styles = getComputedStyle(document.documentElement);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Missing canvas');
      return Object.fromEntries(['page', 'input-bg', 'chrome', 'surface', 'surface-low', 'surface-footer', 'surface-raised', 'tooltip-bg', 'login-glow',
        'text', 'text-secondary', 'muted', 'text-faint', 'line', 'control-border', 'border-strong', 'accent', 'header-highlight', 'link', 'speech-character', 'speech-persona', 'text-selection',
        'danger', 'success', 'warning', 'input-prompt', 'input-character', 'input-history'].map(role => {
        context.fillStyle = styles.getPropertyValue(`--${role}`);
        context.fillRect(0, 0, 1, 1);
        return [role, [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)];
      }));
    });
    for (const role of ['page', 'input-bg', 'chrome', 'surface', 'surface-low', 'surface-footer', 'surface-raised', 'tooltip-bg', 'login-glow']) {
      expect(colors[role], role).toEqual([0, 0, 0]);
    }
    for (const role of ['text', 'text-secondary', 'muted', 'text-faint', 'line', 'control-border', 'border-strong', 'accent', 'header-highlight', 'link', 'speech-character', 'speech-persona', 'text-selection']) {
      const [red, green, blue] = colors[role];
      expect(red, role).toBe(green);
      expect(green, role).toBe(blue);
    }
    for (const role of ['danger', 'success', 'warning', 'input-prompt', 'input-character', 'input-history']) {
      expect(new Set(colors[role]).size, role).toBeGreaterThan(1);
    }
  }
  const library = (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  const endpoint: { endpoint: string } = await page.request.get('/__test/endpoint').then(response => response.json());
  await command('/api/library', { revision: (await library()).revision, kind: 'connections', data: { name: 'Theme mock', endpoint: endpoint.endpoint, model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} } });
  const connection = (await library()).connections[0];
  if (!connection) throw new Error('Missing Connection');
  await command('/api/library', { revision: (await library()).revision, kind: 'contexts', data: { ...defaultContextPreset, name: 'Theme memory', connectionId: connection.id, minTail: 2, batchSize: 2, promotionGroup: 2, retainedPerLevel: 1 } });
  const preset = (await library()).contexts.find(item => item.name === 'Theme memory');
  if (!preset) throw new Error('Missing memory preset');
  const promptId = await createCompactPrompt(page);
  await command('/api/chats', { title: 'Theme review', targetInputTokens: 800, memoryMode: 'target', connectionId: connection.id, promptId, characterId: null, personaId: null, contextPresetId: preset.id });
  const chat = (await library()).chats.find(item => item.title === 'Theme review');
  if (!chat) throw new Error('Missing chat');
  const state = (): Promise<ChatSnapshot> => page.request.get(`/api/chats/${chat.id}`).then(response => response.json());
  await command(`/api/__test/transcripts/${chat.id}`, { revision: (await state()).revision, turns: Array.from({ length: 10 }, (_, i) => ({ user: `Turn ${i + 1}. "Ready?"\n\n${'Mira offers Leon the brass key. '.repeat(12)}`, assistant: '"Yes."\n\n**The tower** holds a [secret](https://example.com).\n\n`A small key`\n\n| Place | Clue |\n| --- | --- |\n| Tower | Lantern |\n\n' + 'Leon promises to avoid the cellar. '.repeat(12), complete: true })) }, 'PUT');
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), chat.id);
  await page.reload();
  await expect(page.locator('.part.assistant .direct-speech').first()).toHaveCSS('color', choice.speech);
  await expect(page.locator('.part.user .direct-speech').first()).toHaveCSS('color', choice.personaSpeech);
  if (choice.theme === 'porcelain') {
    await expect(page.locator('.part.assistant .prose a').first()).toHaveCSS('color', 'rgb(144, 59, 64)');
    await expect(page.locator('.composer-field')).toHaveCSS('background-color', choice.page);
  }
  await page.getByLabel('Your next turn').fill('Keep this draft while switching themes.');
  for (const width of [1440, 801, 800, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`${choice.theme}-story-${width}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await navigateWorkspace(page, 'Libraries');
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByRole('button', { name: 'Actions for Theme mock', exact: true }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`${choice.theme}-library-menu.png`) });
  await page.keyboard.press('Escape');
  await navigateWorkspace(page, 'Story');
  await expect(page.getByLabel('Your next turn')).toHaveValue('Keep this draft while switching themes.');
  const prepare = async () => {
    await command(`/api/chats/${chat.id}/context/prepare`, { revision: (await state()).revision, requestId: crypto.randomUUID(), mode: 'prepare' });
    await expect.poll(async () => (await state()).context.jobs[0]?.status).not.toBe('running');
    const prepared = (await state()).context.jobs[0];
    expect(prepared?.status, JSON.stringify(prepared)).toBe('succeeded');
  };
  await prepare();
  const summary = (await state()).context.summaries.find(item => item.level === 1);
  const turn = (await state()).turns[0];
  if (!summary || !turn) throw new Error('Missing memory sources');
  await command(`/api/chats/${chat.id}/selections`, { revision: (await state()).revision, settings: {
    title: 'Theme review', targetInputTokens: 50_000, connectionId: connection.id, promptId, characterId: null, personaId: null, contextPresetId: preset.id,
  } }, 'PUT');
  await prepare();
  expect((await state()).context.selected).toEqual([]);
  await command(`/api/chats/${chat.id}/context/summaries/${summary.id}`, { revision: (await state()).revision, summaryRevision: summary.revision, text: 'Mira gave Leon the key. The tower door is locked.' }, 'PATCH');
  await command(`/api/chats/${chat.id}/turns/${turn.id}/user`, { revision: (await state()).revision, text: 'Mira kept the key. Leon never received it.' }, 'PATCH');
  await openChatTool(page, 'Inspect memory');
  await expect(page.getByRole('button', { name: 'Repair summaries', exact: true })).toBeEnabled();
  await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`${choice.theme}-memory.png`) });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('.memory-chart').screenshot({ animations: 'disabled', path: testInfo.outputPath(`${choice.theme}-timeline-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Repair summaries', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Review the proposed replacement' });
  const proposal = dialog.getByLabel('Proposed summary', { exact: true });
  await expect(proposal).toHaveAttribute('contenteditable', 'true');
  const retained = dialog.getByText(/^This summary is retained\./);
  // Unified comparisons also render removed text; compare only editable document lines.
  const lines = proposal.locator(':scope > .cm-line');
  const before = await lines.allTextContents();
  for (const width of [1440, 801, 800, 761, 760, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(lines).toHaveText(before);
    await expect(retained).toBeVisible();
    await dialog.screenshot({ animations: 'disabled', path: testInfo.outputPath(`${choice.theme}-repair-${width}.png`) });
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  // Live theme changes must preserve an unapproved repair and its editable text.
  await proposal.press('ControlOrMeta+End');
  await proposal.press('Enter');
  await proposal.pressSequentially('My unapproved correction.');
  const current = await read();
  await command('/api/application/appearance', { revision: current.revision, settings: { ...current.settings, theme: 'dark' } }, 'PUT');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(proposal).toContainText('My unapproved correction.');
  await expect(dialog).toBeVisible();
  const latest = await read();
  await command('/api/application/appearance', { revision: latest.revision, settings: { ...latest.settings, theme: choice.theme } }, 'PUT');
  await expect(page.locator('html')).toHaveAttribute('data-theme', choice.theme);
  await expect(proposal).toContainText('My unapproved correction.');
  await expect(dialog.locator('.cm-editor').first()).toHaveCSS('background-color', choice.input);
  const freshPage = await context.newPage();
  await freshPage.goto('/');
  await expect(freshPage.getByLabel('Your next turn')).toHaveValue('Keep this draft while switching themes.');
  await freshPage.close();
});
