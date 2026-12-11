import { expect } from '@playwright/test';
import { appearanceStatusSchema, type Theme } from '../../src/shared/appearance';
import type { LibrarySnapshot } from '../../src/shared/library';
import { quadrantPicture } from '../support/pictures';
import { test } from './isolated-app';

test('the story skeleton follows the sidebar and picture layout and gives way to the story or retry', async ({ page, browserApp }, testInfo) => {
  test.setTimeout(60_000);
  const headers = { Origin: browserApp.url };
  const setup = await page.request.post('/api/setup', { headers, data: { password: 'browser-synthetic-password' } });
  expect(setup.ok(), await setup.text()).toBe(true);
  const library = (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  const character = await page.request.post('/api/library', { headers, data: {
    kind: 'characters', revision: (await library()).revision, requestId: crypto.randomUUID(),
    data: { name: 'Forest guide', description: '', personality: '', scenario: '', first_mes: 'Follow the lantern.', mes_example: '' },
    tagIds: [], expectedPicture: null, picture: { mode: 'replace', base64: (await quadrantPicture()).toString('base64'),
      crop: { version: 1, x: 0.25, y: 0, width: 0.5, height: 1 } },
  } });
  expect(character.ok(), await character.text()).toBe(true);
  const characterId = (await library()).characters[0].id;
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const connection = await page.request.post('/api/library', { headers, data: {
    kind: 'connections', revision: (await library()).revision,
    data: { name: 'Forest guide model', model: 'mock', endpoint, contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} },
  } });
  expect(connection.ok(), await connection.text()).toBe(true);
  const { id: connectionId } = await connection.json();
  const title = 'The lantern trail through the northern forest';
  const created = await page.request.post('/api/chats', { headers, data: {
    title, characterId, personaId: null, promptId: 'default-en', connectionId, targetInputTokens: 32_000,
    contextPresetId: 'default-context-en', memoryMode: 'maximum',
  } });
  expect(created.ok(), await created.text()).toBe(true);
  const chat = (await library()).chats.find(item => item.title === title)!;
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Conversation' })).toBeVisible();

  const skeleton = page.locator('.story-skeleton');
  const loadingText = page.getByText('Loading your story…', { exact: true });
  const conversation = page.getByRole('region', { name: 'Conversation' });
  const layout = async ({ theme, displayCharacterPicture, sidebarVisible, showSpeakerNames = true, chatId = chat.id, fail = false, capture = false, open }: {
    theme: Theme; displayCharacterPicture: boolean; sidebarVisible: boolean;
    showSpeakerNames?: boolean; chatId?: string; fail?: boolean; capture?: boolean; open?: () => Promise<void>;
  }) => {
    const current = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const saved = await page.request.put('/api/application/appearance', { headers, data: {
      revision: current.revision, settings: { ...current.settings, theme, displayCharacterPicture, showSpeakerNames },
    } });
    expect(saved.ok(), await saved.text()).toBe(true);
    if (!open) await page.evaluate(({ chatId, sidebarVisible }) => {
      localStorage.setItem('roleplay-chat', chatId);
      localStorage.setItem('ore-story-sidebar-visible', String(sidebarVisible));
    }, { chatId, sidebarVisible });
    await page.setViewportSize({ width: 1440, height: 844 });
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    const path = `**/api/chats/${chatId}/story?*`;
    await page.route(path, async route => {
      await held;
      if (fail) await route.fulfill({ status: 503, json: { message: 'Synthetic story read failure.' } });
      else await route.continue();
    });
    try {
      const requested = page.waitForRequest(request => new URL(request.url()).pathname === `/api/chats/${chatId}/story`);
      if (open) await open();
      else await page.reload();
      await requested;
      await expect(skeleton).toBeVisible();
      await expect(skeleton).toHaveCSS('background-image', 'none');
      await expect(conversation).toHaveCount(0);
      await expect(loadingText).toHaveCSS('clip-path', 'inset(50%)');
      await expect(skeleton.getByRole('button')).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const [placeholderFill, pageFill] = await skeleton.locator('.turn-heading span').first().evaluate(element => [
        getComputedStyle(element).backgroundColor, getComputedStyle(document.documentElement).backgroundColor,
      ]);
      expect(placeholderFill).not.toBe(pageFill);
      for (const width of capture ? [1440, 801, 800, 390] : [1440]) {
        await page.setViewportSize({ width, height: 844 });
        const desktop = width > 800;
        const sidebar = skeleton.locator('.chat-details');
        const portrait = sidebar.locator('.chat-character-portrait');
        if (desktop && sidebarVisible) await expect(sidebar).toBeVisible();
        else await expect(sidebar).toBeHidden();
        if (desktop && sidebarVisible && displayCharacterPicture && chatId === chat.id) await expect(portrait).toBeVisible();
        else await expect(portrait).toBeHidden();
        await expect(skeleton.locator('.composer-field')).toBeInViewport({ ratio: 1 });
        expect(await skeleton.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        if (capture && (width === 1440 || width === 390)) {
          await page.screenshot({ path: testInfo.outputPath(`story-skeleton-${theme}-${width}.png`) });
        }
      }
      const composer = await skeleton.locator('.composer-field').boundingBox();
      expect(composer).not.toBeNull();
      release();
      if (fail) {
        const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
        await expect(warning).toContainText('Synthetic story read failure.');
        await expect(skeleton).toHaveCount(0);
        await page.unroute(path);
        await warning.getByRole('button', { name: 'Retry loading' }).click();
      }
      await expect(conversation).toBeVisible();
      await expect(skeleton).toHaveCount(0);
      if (chatId === chat.id) await expect(conversation).toContainText('Follow the lantern.');
      const loaded = await conversation.locator('.composer-field').boundingBox();
      expect(loaded?.x).toBeCloseTo(composer!.x);
      expect(loaded?.width).toBeCloseTo(composer!.width);
    } finally { release(); }
    if (!fail) await page.unroute(path);
  };

  const checkReloadLayout = async ({ pictured, sidebarVisible = true, showSpeakerNames = true }: {
    pictured: boolean; sidebarVisible?: boolean; showSpeakerNames?: boolean;
  }) => {
    await page.setViewportSize({ width: 1440, height: 844 });
    const theme = await page.locator('html').getAttribute('data-theme');
    const sidebar = page.getByRole('complementary', { name: 'Current chat' });
    const sections = ['.eyebrow', 'h1', 'h1 + p', 'dl', '.context-dropdown', '.chat-page-actions'];
    if (sidebarVisible) {
      await expect(sidebar.getByRole('meter')).toBeVisible();
      sections.push('.sidebar-request .input-meter', '.sidebar-limit');
    }
    if (pictured) sections.push('.chat-character-portrait');
    const loadedSections = sidebarVisible ? await Promise.all(sections.map(selector => sidebar.locator(selector).boundingBox())) : [];
    const loadedActions = await sidebar.locator('.chat-page-actions > button').count();
    const expectedNames = showSpeakerNames ? 4 : 0;
    const checkTranscript = async () => {
      await expect(skeleton.locator('.part-heading:visible')).toHaveCount(expectedNames);
      return skeleton.locator('.story-skeleton-prose').evaluateAll(parts => parts.map(part => part.getBoundingClientRect().top));
    };
    const checkTranscriptPosition = async (firstPaint: number[]) => {
      const actual = await checkTranscript();
      expect(actual).toHaveLength(firstPaint.length);
      for (const [index, y] of actual.entries()) expect(Math.abs(y - firstPaint[index])).toBeLessThan(2);
    };
    if (sidebarVisible) expect(loadedSections[1]?.height).toBeGreaterThan(34);
    const checkSidebar = async () => {
      const loadingSidebar = skeleton.locator('.chat-details');
      if (!sidebarVisible) {
        await expect(loadingSidebar).toBeHidden();
        return;
      }
      await expect(loadingSidebar.locator('.chat-page-actions > *')).toHaveCount(loadedActions);
      if (!pictured) await expect(loadingSidebar.locator('.chat-character-portrait')).toHaveCount(0);
      for (const [index, selector] of sections.entries()) {
        const expected = loadedSections[index];
        const actual = await loadingSidebar.locator(selector).boundingBox();
        if (!expected || !actual) throw new Error(`Missing sidebar section ${selector}`);
        expect(Math.abs(actual.y - expected.y), selector).toBeLessThan(2);
        expect(Math.abs(actual.height - expected.height), selector).toBeLessThan(2);
        if (selector === '.sidebar-request .input-meter') {
          expect(actual.x).toBeCloseTo(expected.x);
          expect(actual.width).toBeCloseTo(expected.width);
        }
      }
    };
    let releaseSession = () => {};
    let releaseStory = () => {};
    let releaseClient = () => {};
    const heldSession = new Promise<void>(resolve => { releaseSession = resolve; });
    const heldStory = new Promise<void>(resolve => { releaseStory = resolve; });
    const heldClient = new Promise<void>(resolve => { releaseClient = resolve; });
    const sessionPath = '**/api/session';
    const storyPath = `**/api/chats/${chat.id}/story?*`;
    const entryScript = await page.locator('script[type="module"][src]').first().getAttribute('src');
    if (!entryScript) throw new Error('Missing client entry script');
    const clientPath = new URL(entryScript, page.url()).href;
    await page.route(clientPath, async route => { await heldClient; await route.continue(); });
    await page.route(sessionPath, async route => { await heldSession; await route.continue(); });
    await page.route(storyPath, async route => { await heldStory; await route.continue(); });
    try {
      const requestedClient = page.waitForRequest(clientPath);
      await page.reload({ waitUntil: 'commit' });
      await requestedClient;
      await expect(skeleton).toBeVisible();
      await expect(skeleton).toHaveCSS('display', 'grid');
      await checkSidebar();
      const desktopTranscript = await checkTranscript();
      const variant = !sidebarVisible ? 'sidebar-hidden' : pictured ? 'pictured' : 'without-picture';
      await page.screenshot({ path: testInfo.outputPath(`story-first-paint-${theme}-${variant}-1440.png`) });
      let phoneTranscript: number[] | undefined;
      if (pictured && sidebarVisible) {
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(skeleton.locator('.chat-details')).toBeHidden();
        await expect(skeleton.locator('.composer-field')).toBeInViewport({ ratio: 1 });
        phoneTranscript = await checkTranscript();
        await page.screenshot({ path: testInfo.outputPath(`story-first-paint-${theme}-${variant}-390.png`) });
        await page.setViewportSize({ width: 1440, height: 844 });
      }
      const requestedSession = page.waitForRequest(sessionPath);
      releaseClient();
      await requestedSession;
      await expect(loadingText).toBeAttached();
      await checkSidebar();
      await checkTranscriptPosition(desktopTranscript);
      const requestedStory = page.waitForRequest(storyPath);
      releaseSession();
      await requestedStory;
      await checkSidebar();
      await checkTranscriptPosition(desktopTranscript);
      if (phoneTranscript) {
        await page.setViewportSize({ width: 390, height: 844 });
        await checkTranscriptPosition(phoneTranscript);
      }
    } finally {
      releaseClient();
      releaseSession();
      releaseStory();
    }
    await expect(conversation).toBeVisible();
    await page.unroute(clientPath);
    await page.unroute(sessionPath);
    await page.unroute(storyPath);
  };

  for (const theme of ['dark', 'light', 'midnight-black', 'porcelain'] as const) {
    await layout({ theme, sidebarVisible: true, displayCharacterPicture: true, showSpeakerNames: false, capture: true });
    await checkReloadLayout({ pictured: true, showSpeakerNames: false });
  }
  await layout({ theme: 'dark', sidebarVisible: false, displayCharacterPicture: true });
  await checkReloadLayout({ pictured: false, sidebarVisible: false });
  await layout({ theme: 'dark', sidebarVisible: true, displayCharacterPicture: false });
  await checkReloadLayout({ pictured: false });

  const { revision } = await page.request.get(`/api/chats/${chat.id}`).then(response => response.json());
  const targetMode = await page.request.put(`/api/chats/${chat.id}/selections`, { headers, data: { revision, settings: {
    title, characterId, personaId: null, promptId: 'default-en', connectionId, targetInputTokens: 32_000,
    contextPresetId: 'default-context-en', memoryMode: 'target',
  } } });
  expect(targetMode.ok(), await targetMode.text()).toBe(true);
  await expect(page.getByRole('complementary', { name: 'Current chat' }).locator('.sidebar-limit')).toHaveText('Input target32,000');
  await checkReloadLayout({ pictured: false });

  await layout({ theme: 'dark', sidebarVisible: true, displayCharacterPicture: true, chatId: 'main', fail: true });

  await page.getByRole('button', { name: 'Close chat', exact: true }).click();
  await page.getByRole('button', { name: 'All chats', exact: true }).click();
  await layout({ theme: 'dark', sidebarVisible: true, displayCharacterPicture: true,
    open: () => page.getByRole('button', { name: chat.title, exact: true }).click(),
  });
});
