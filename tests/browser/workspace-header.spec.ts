import { expect } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';
import { navigateWorkspace } from './workspace-navigation';

for (const [language, view] of [['en', 'story'], ['ru', 'story'], ['ru', 'new-chat']] as const) {
  test(`loading preserves ${language} ${view} workspace tab and menu positions`, async ({ page, browserApp }) => {
    const setup = await page.request.post('/api/setup', {
      headers: { Origin: browserApp.url }, data: { password: 'browser-synthetic-password' },
    });
    expect(setup.ok(), await setup.text()).toBe(true);
    await page.addInitScript(({ language, view }) => {
      localStorage.setItem('ore-interface-language', language);
      if (view === 'new-chat') localStorage.removeItem('roleplay-chat');
    }, { language, view });
    const content = page.locator(view === 'story' ? '.story-sidebar-control button' : 'main.story-home');
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(content).toBeVisible();
    const header = page.locator('.topbar');
    const positions = async () => {
      const sizes = [];
      for (const width of [1440, 801, 800, 600, 599, 390]) {
        await page.setViewportSize({ width, height: 844 });
        const controls = header.locator(width < 600
          ? '.compact-navigation, .compact-navigation :is(.story-skeleton-line, .ui-icon)'
          : '.tabs > *, .story-sidebar-control:visible');
        sizes.push(await controls.evaluateAll(items => items.map(item => {
          const { x, y, width, height } = item.getBoundingClientRect();
          return [x, y, width, height].map(Math.round);
        })));
      }
      return sizes;
    };
    const ready = await positions();
    const entry = await page.locator('script[type="module"][src]').first().getAttribute('src');
    if (!entry) throw new Error('Missing client entry script');
    const client = new URL(entry, page.url()).href;
    const block = async (path: string) => {
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      await page.route(path, async route => { await held; await route.continue(); });
      return release;
    };
    const releaseClient = await block(client);
    const releaseLanguage = await block('**/api/localization');
    const releaseSession = await block('**/api/session');
    try {
      await page.reload({ waitUntil: 'commit' });
      await expect(header.locator('.story-skeleton-brand')).toBeAttached();
      await expect(header.locator('.workspace-nav')).toHaveCSS('display', 'flex');
      expect(await positions(), 'first paint').toEqual(ready);
      const session = page.waitForRequest('**/api/session');
      releaseClient();
      await session;
      await expect(header.getByRole('button')).toHaveCount(0);
      expect(await positions(), 'waiting for language').toEqual(ready);
      if (view === 'new-chat') {
        releaseSession();
        await expect(content).toBeVisible();
        expect(await positions(), 'workspace ready before language').toEqual(ready);
      } else {
        releaseLanguage();
        await expect(page.locator('html')).toHaveAttribute('lang', language);
        expect(await positions(), 'waiting for session').toEqual(ready);
      }
    } finally {
      releaseClient();
      releaseLanguage();
      releaseSession();
    }
    await expect(header.getByRole('navigation')).toBeVisible();
    await expect(content).toBeAttached();
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    expect(await positions()).toEqual(ready);
  });
}

test('header fits workspace navigation beside the chat title and keeps chat details accessible at each width', async ({ page, browserApp }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account' }).click();
  const header = page.getByRole('banner');
  const short = header.getByRole('button', { name: 'A new story — Chat details', exact: true });
  await expect(short).toBeVisible();
  await expect(short.locator('.chat-title')).toHaveCSS('mask-image', 'none');
  const headers = { Origin: browserApp.url };
  const chat = await page.request.get('/api/chats/main').then(response => response.json());
  const seeded = await page.request.put('/api/__test/transcripts/main', { headers, data: { revision: chat.revision, turns: [
    { user: 'We reach the harbour.', assistant: 'The ferry is waiting.', complete: true },
    { user: 'I step aboard.', assistant: 'The captain raises a lantern.', complete: true },
  ] } });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  const draft = page.getByLabel('Your next turn');
  await draft.fill('Hold my place in the story.');
  const title = 'Письма с Севера — Экспедиция к заброшенному маяку у кромки полярного моря';
  const { revision, settings } = await page.request.get('/api/chats/main').then(response => response.json());
  const renamed = await page.request.put('/api/chats/main/selections', { headers, data: { revision, settings: {
    title, targetInputTokens: settings.targetInputTokens, characterId: null, personaId: null, connectionId: null, promptId: 'default',
  } } });
  expect(renamed.ok(), await renamed.text()).toBe(true);
  const details = header.getByRole('button', { name: title + ' — Chat details', exact: true });
  const hideSidebar = header.getByRole('button', { name: 'Hide chat sidebar', exact: true });
  const showSidebar = header.getByRole('button', { name: 'Show chat sidebar', exact: true });
  const menu = header.getByRole('button', { name: 'Workspace', exact: true });
  const choices = page.getByRole('menu', { name: 'Workspace', exact: true });
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const composer = page.locator('.composer-surface');
  const sidebar = page.getByRole('complementary', { name: 'Current chat' });
  await page.setViewportSize({ width: 1600, height: 844 });
  await expect(sidebar.getByRole('heading', { name: title, exact: true })).toBeVisible();
  const maxTurnWidth = (await turn.boundingBox())!.width;
  const maxComposerWidth = (await composer.boundingBox())!.width;
  for (const theme of themeSchema.options) {
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const saved = await page.request.put('/api/application/appearance', { headers, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } } });
    expect(saved.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [320, 390, 599, 600, 780, 800, 801, 1049, 1050, 1051, 1280, 1600]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(header.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
      const versions = page.getByRole('group', { name: 'Response versions', exact: true });
      await expect(versions).toHaveCount(2);
      if (width <= 800) {
        await expect(hideSidebar).toBeHidden();
        await expect(details).toBeInViewport({ ratio: 1 });
        expect((await details.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await expect(details.locator('svg')).toBeInViewport({ ratio: 1 });
        await expect(header).toHaveCSS('height', '52px');
        if (width <= 390) await expect(details.locator('.chat-title')).not.toHaveCSS('mask-image', 'none');
        await details.click();
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      }
      if (width < 600) {
        await expect(menu).toBeInViewport({ ratio: 1 });
        const menuTarget = (await menu.boundingBox())!;
        expect(menuTarget.width).toBeGreaterThanOrEqual(50);
        expect(menuTarget.height).toBeGreaterThanOrEqual(50);
        expect(menuTarget.x + menuTarget.width).toBeLessThanOrEqual((await details.boundingBox())!.x);
        await menu.press('Enter');
        await expect(details).toHaveAttribute('aria-expanded', 'false');
        await expect(choices.getByRole('menuitem')).toHaveText(['Story', 'Libraries', 'Settings']);
        await expect(choices.getByRole('menuitem', { name: 'Story' })).toHaveAttribute('aria-current', 'page');
        await page.keyboard.down('Control');
        await expect(header.locator('kbd:visible')).toHaveCount(0);
        await page.keyboard.up('Control');
        if (width === 390) await page.screenshot({ path: testInfo.outputPath(theme + '-menu.png') });
        await page.keyboard.press('Escape');
        await expect(menu).toBeFocused();
      } else {
        await expect(menu).toBeHidden();
        const tabs = header.getByRole('navigation').getByRole('button');
        await expect(tabs).toHaveText(['Story', 'Libraries', 'Settings']);
        await expect(tabs.first()).toHaveAttribute('aria-current', 'page');
        if (width <= 800) {
          await details.press('Escape');
          await expect(details).toHaveAttribute('aria-expanded', 'false');
          const last = (await tabs.last().boundingBox())!;
          expect(last.height).toBeGreaterThanOrEqual(44);
          expect(last.x + last.width).toBeLessThan((await details.boundingBox())!.x);
        } else {
          const sidebarTitle = page.getByRole('heading', { name: title, exact: true });
          await expect(sidebarTitle).toBeVisible();
          const sidebarWidth = (await sidebar.boundingBox())!.width;
          const turnBefore = (await turn.boundingBox())!;
          const composerBefore = (await composer.boundingBox())!;
          const buttonBefore = (await hideSidebar.boundingBox())!;
          const settingsTab = (await tabs.last().boundingBox())!;
          expect(buttonBefore.x).toBeGreaterThan(settingsTab.x + settingsTab.width);
          await hideSidebar.press('Enter');
          await expect(showSidebar).toBeFocused();
          await expect(showSidebar).toHaveAttribute('aria-expanded', 'false');
          await expect(sidebarTitle).toBeHidden();
          expect(await showSidebar.boundingBox()).toEqual(buttonBefore);
          for (const [content, before, maximum] of [[turn, turnBefore, maxTurnWidth], [composer, composerBefore, maxComposerWidth]] as const) {
            const after = (await content.boundingBox())!;
            expect(after.width).toBeCloseTo(Math.min(before.width + sidebarWidth, maximum), 0);
            expect(after.x).toBeLessThan(before.x);
          }
          const centered = (await composer.boundingBox())!;
          expect(centered.x + centered.width / 2).toBeCloseTo(width / 2, 0);
          expect(await page.locator('.transcript').evaluate(node => node.getBoundingClientRect().right)).toBeCloseTo(width, 0);
          if ([801, 1280].includes(width)) await page.screenshot({ path: testInfo.outputPath(theme + '-sidebar-hidden-' + width + '.png') });
          await showSidebar.press('Space');
          await expect(hideSidebar).toHaveAttribute('aria-expanded', 'true');
          await expect(sidebarTitle).toBeVisible();
          expect(await composer.boundingBox()).toEqual(composerBefore);
        }
      }
      if ([600, 800, 801, 1280].includes(width)) {
        const nav = header.getByRole('navigation');
        const tabs = nav.getByRole('button');
        const positions = () => tabs.evaluateAll(buttons => buttons.map(button => {
          const label = document.createRange();
          label.selectNodeContents(button.firstChild!);
          return [button.getBoundingClientRect().toJSON(), label.getBoundingClientRect().toJSON()];
        }));
        const before = await positions();
        await page.keyboard.down('Control');
        const hints = nav.locator('kbd:visible');
        await expect(hints).toHaveText(['1', '2', '3']);
        await expect(tabs.last()).toHaveAccessibleName('Settings');
        expect(await positions()).toEqual(before);
        for (const hint of await hints.all()) await expect(hint).toBeInViewport({ ratio: 1 });
        if (width === 600 || width === 1280) {
          await header.screenshot({ path: testInfo.outputPath(`${theme}-hints-${width}.png`) });
        }
        await page.keyboard.up('Control');
        await expect(hints).toHaveCount(0);
        expect(await positions()).toEqual(before);
      }
      if ([390, 780, 1280].includes(width)) {
        await page.screenshot({ path: testInfo.outputPath(theme + '-story-' + width + '.png') });
        await navigateWorkspace(page, 'Settings');
        const settingsEyebrow = page.getByText('APPLICATION SETTINGS', { exact: true });
        if (width < 600) {
          await expect(header.getByText('Settings', { exact: true }).filter({ visible: true })).toBeVisible();
          await expect(settingsEyebrow).toBeHidden();
          await page.screenshot({ path: testInfo.outputPath(theme + '-mobile-settings.png') });
        } else await expect(settingsEyebrow).toBeVisible();
        await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Access', exact: true }).click();
        const session = page.getByRole('region', { name: 'Session', exact: true });
        await expect(session.getByRole('button', { name: 'Sign out' })).toBeInViewport({ ratio: 1 });
        if (width <= 800) expect((await session.getByRole('button').boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await session.screenshot({ path: testInfo.outputPath(theme + '-session-' + width + '.png') });
        await navigateWorkspace(page, 'Story');
        await expect(draft).toHaveValue('Hold my place in the story.');
      }
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await menu.click({ position: { x: 47, y: 25 } });
  await expect(choices).toBeVisible();
  const bounds = await draft.boundingBox();
  if (!bounds) throw new Error('Missing composer');
  await page.mouse.click(bounds.x + 10, bounds.y + 10);
  await expect(choices).toBeHidden();
  await expect(draft).not.toBeFocused();
  await menu.click();
  await page.setViewportSize({ width: 600, height: 844 });
  await expect(choices).toBeHidden();
  await expect(header.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  const russianTabs = header.getByRole('navigation').getByRole('button');
  await expect(russianTabs).toHaveText(['История', 'Библиотека', 'Настройки']);
  const rusTitle = header.getByRole('button', { name: title + ' — О чате', exact: true });
  await expect(rusTitle.locator('.chat-title')).not.toHaveCSS('mask-image', 'none');
  const lastTab = (await russianTabs.last().boundingBox())!;
  expect(lastTab.x + lastTab.width).toBeLessThan((await rusTitle.boundingBox())!.x);
  await russianTabs.last().click();
  await expect(russianTabs.last()).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('НАСТРОЙКИ ПРИЛОЖЕНИЯ', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(header.getByText('Настройки', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText('НАСТРОЙКИ ПРИЛОЖЕНИЯ', { exact: true })).toBeHidden();
  await expect(page.getByRole('navigation', { name: 'Разделы настроек' })).toBeVisible();
});

test('remembers the desktop Story sidebar while mobile details and chat tools stay accessible', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account' }).click();
  const header = page.getByRole('banner');
  const hide = header.getByRole('button', { name: 'Hide chat sidebar' });
  const show = header.getByRole('button', { name: 'Show chat sidebar' });
  const draft = page.getByLabel('Your next turn');
  await draft.fill('I wait at the dock.');
  await hide.click();
  await page.reload();
  await expect(show).toBeVisible();
  await expect(draft).toHaveValue('I wait at the dock.');
  await navigateWorkspace(page, 'Libraries');
  await expect(show).toBeHidden();
  await navigateWorkspace(page, 'Story');
  await expect(show).toBeVisible();

  await page.setViewportSize({ width: 800, height: 844 });
  await expect(show).toBeHidden();
  await header.getByRole('button', { name: /Chat details$/ }).click();
  await page.getByRole('button', { name: 'Chat settings', exact: true }).click();
  await page.setViewportSize({ width: 801, height: 844 });
  await expect(page.getByRole('complementary', { name: 'Current chat' })).toBeVisible();
  await expect(show).toBeHidden();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(show).toBeVisible();
  const secondTab = await page.context().newPage();
  await secondTab.goto('/');
  await secondTab.getByRole('button', { name: 'Show chat sidebar' }).click();
  await expect(hide).toBeVisible();
  await secondTab.close();
  await page.reload();
  await expect(hide).toBeVisible();
  await expect(draft).toHaveValue('I wait at the dock.');
});
