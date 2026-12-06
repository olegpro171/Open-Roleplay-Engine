import { navigateWorkspace, workspaceChoices } from './workspace-navigation';
import { expect, test } from '@playwright/test';
import type { ChatSnapshot } from '../../src/shared/contracts';
import { openChatTool, openNewChatSettings, openBlankChatFixture } from './chat-tools';

for (const width of [320, 390, 800]) {
  test(`mobile header details overlay preserves chat space and keyboard access at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 650 });
    const session = await page.request.get('/api/session').then(response => response.json());
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
    await navigateWorkspace(page, 'Libraries');
    await openBlankChatFixture(page);
    await openNewChatSettings(page);
    await page.getByRole('button', { name: 'Return without saving', exact: true }).click();
    const toggle = page.locator('header').getByRole('button', { name: /Chat details$/, includeHidden: true });
    const sidebar = page.getByRole('complementary', { name: 'Current chat' });
    const content = page.getByLabel('Conversation');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(sidebar.getByRole('button', { name: 'Chat settings', exact: true })).toBeHidden();
    await expect(sidebar.getByRole('button', { name: 'Inspect memory', exact: true })).toBeHidden();
    await expect(sidebar.getByRole('button', { name: 'Request inspector', exact: true })).toBeHidden();
    const before = await content.boundingBox();
    const header = await page.locator('header').boundingBox();
    if (!before || !header) throw new Error('Missing workspace');
    expect(before.y).toBe(header.y + header.height);
    await page.screenshot({ path: testInfo.outputPath(`collapsed-${width}.png`) });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(await content.boundingBox()).toEqual(before);
    await toggle.press('Tab');
    await expect(sidebar.locator('.context-dropdown summary')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(toggle).toBeFocused();
    await toggle.press('Tab');
    await page.keyboard.press('Escape');
    await expect(toggle).not.toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await toggle.press('Tab');
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
    await toggle.click();
    await sidebar.locator('.context-dropdown summary').click();
    await sidebar.getByRole('button', { name: 'Request inspector', exact: true }).scrollIntoViewIfNeeded();
    await expect(sidebar.getByRole('button', { name: 'Request inspector', exact: true })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`expanded-${width}.png`) });
    await toggle.click();
    const composer = page.getByLabel('Your next turn');
    await composer.fill('Draft preserved by dropdown dismissal.');
    await toggle.click();
    const composerBounds = await composer.boundingBox();
    if (!composerBounds) throw new Error('Missing composer');
    await page.mouse.click(composerBounds.x + composerBounds.width / 2, composerBounds.y + composerBounds.height / 2);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
    await expect(composer).toHaveValue('Draft preserved by dropdown dismissal.');
    await toggle.click();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(toggle).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(sidebar.getByRole('button', { name: 'Request inspector', exact: true })).toBeVisible();
    await page.setViewportSize({ width, height: 650 });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const width of [1280, 820, 801, 800, 390, 320]) {
  test(`chat tools share the workspace and return safely at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const session = await page.request.get('/api/session').then(response => response.json());
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
    await navigateWorkspace(page, 'Libraries');
    await openBlankChatFixture(page);
    await openNewChatSettings(page);
    await expect(page.getByLabel('Chat title')).toHaveValue('A new story');
    for (const name of ['Save and return', 'Return without saving']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    const chatId = await page.evaluate(() => localStorage.getItem('roleplay-chat'));
    const state = () => page.request.get(`/api/chats/${chatId}`).then(response => response.json() as Promise<ChatSnapshot>);
    const initial = await state();
    const sidebar = page.getByRole('complementary', { name: 'Current chat' });
    await expect(await workspaceChoices(page)).toHaveText(['Story', 'Libraries', 'Settings']);
    if (await page.getByRole('menu', { name: 'Workspace' }).isVisible()) await page.keyboard.press('Escape');
    await page.getByLabel('Chat title').fill('Discard this title');
    await sidebar.getByRole('button', { name: 'Return without saving', exact: true }).click();
    await page.getByRole('dialog', { name: 'Leave editor?', exact: true }).getByRole('button', { name: 'Leave editor', exact: true }).click();
    await expect(page.getByLabel('Conversation')).toBeVisible();
    expect(await state()).toEqual(initial);
    await page.getByLabel('Your next turn').fill('A composer draft survives the tools.');
    await openChatTool(page, 'Chat settings');
    await expect(page.getByLabel('Chat title')).toHaveValue(initial.settings.title);
    await page.getByLabel('Chat title').fill(`Saved workspace ${width}`);
    await page.route(`**/api/chats/${chatId}/selections`, route => route.fulfill({
      status: 422, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic setup failure' }),
    }), { times: 1 });
    await sidebar.getByRole('button', { name: 'Save and return', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Synthetic setup failure');
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.getByLabel('Chat title')).toHaveValue(`Saved workspace ${width}`);
    expect(await state()).toEqual(initial);
    await sidebar.getByRole('button', { name: 'Save and return', exact: true }).click();
    await expect(page.getByLabel('Your next turn')).toHaveValue('A composer draft survives the tools.');
    expect((await state()).settings.title).toBe(`Saved workspace ${width}`);
    for (const [button, region] of [['Chat settings', 'Chat settings'], ['Inspect memory', 'Memory'], ['Request inspector', 'Request inspector']] as const) {
      await openChatTool(page, button);
      const content = page.getByRole('region', { name: region, exact: true });
      await expect(content).toBeVisible();
      await expect(sidebar.getByRole('button', { name: 'Chat settings', exact: true })).toHaveCount(0);
      const actions = sidebar.locator('.chat-page-actions');
      const close = actions.getByRole('button', { name: region === 'Chat settings' ? 'Return without saving' : 'Return to chat', exact: true });
      await expect(actions.getByRole('button')).toHaveCount(region === 'Chat settings' ? 2 : 1);
      await expect(close).toHaveAttribute('title', region === 'Chat settings' ? 'Return without saving' : 'Return to chat');
      if (width <= 800) {
        const header = await page.locator('header').boundingBox();
        const bounds = await close.boundingBox();
        const heading = await content.getByRole('heading', { level: 1 }).boundingBox();
        if (!header || !bounds || !heading) throw new Error('Missing compact tool controls');
        expect(bounds.width).toBe(44);
        expect(bounds.height).toBe(44);
        expect(bounds.y).toBeGreaterThanOrEqual(header.y + header.height);
        if (region === 'Memory') expect(heading.y + heading.height).toBeGreaterThanOrEqual(bounds.y + bounds.height);
        else {
          const group = await actions.boundingBox();
          if (!group) throw new Error(`Missing compact actions for ${region}`);
          const textRight = await content.getByRole('heading', { level: 1 }).evaluate(node => {
            const text = document.createRange();
            text.selectNodeContents(node);
            return text.getBoundingClientRect().right;
          });
          expect(textRight).toBeLessThanOrEqual(group.x);
        }
        expect(bounds.x + bounds.width).toBeGreaterThan(width - 40);
        await expect(close.locator('svg')).toBeVisible();
        await expect(close.locator('span')).toBeHidden();
        if (region === 'Chat settings') {
          const save = actions.getByRole('button', { name: 'Save and return', exact: true });
          const saveBounds = await save.boundingBox();
          if (!saveBounds) throw new Error('Missing compact Save control');
          expect(saveBounds.width).toBe(44);
          expect(saveBounds.height).toBe(44);
          expect(saveBounds.y).toBe(bounds.y);
          expect(saveBounds.x + saveBounds.width).toBeLessThan(bounds.x);
          await expect(save.locator('svg')).toBeVisible();
          await expect(save.locator('span')).toBeHidden();
        }
      } else {
        await expect(close.locator('svg')).toBeHidden();
        await expect(close.locator('span')).toBeVisible();
      }
      const actionBounds = await close.boundingBox();
      await page.screenshot({ path: testInfo.outputPath(`${region}-controls-${width}.png`), animations: 'disabled' });
      if (width <= 800) await page.getByRole('button', { name: /Chat details$/ }).click();
      await expect(sidebar.getByRole('heading', { name: `Saved workspace ${width}`, exact: true })).toBeVisible();
      const left = await sidebar.boundingBox(), right = await content.boundingBox();
      if (!left || !right) throw new Error('Missing chat workspace');
      if (width > 800) expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
      else {
        expect(right.y).toBeGreaterThanOrEqual(left.y + left.height);
        const panel = await sidebar.locator('.chat-details').boundingBox();
        if (!panel) throw new Error('Missing details overlay');
        expect(panel.y).toBeLessThanOrEqual(right.y + 1);
        expect(panel.height).toBeGreaterThan(250);
        expect(panel.width).toBe(width);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await content.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${region}-${width}.png`), animations: 'disabled' });
      if (width <= 800) await page.getByRole('button', { name: /Chat details$/ }).click();
      await content.evaluate(node => { node.scrollTop = node.scrollHeight; });
      expect(await close.boundingBox()).toEqual(actionBounds);
      await expect(sidebar.getByRole('button', { name: region === 'Chat settings' ? 'Return without saving' : 'Return to chat', exact: true })).toBeInViewport();
      await sidebar.getByRole('button', { name: region === 'Chat settings' ? 'Return without saving' : 'Return to chat', exact: true }).click();
      await expect(page.getByLabel('Your next turn')).toHaveValue('A composer draft survives the tools.');
      expect(await page.evaluate(() => localStorage.getItem('roleplay-chat'))).toBe(chatId);
    }
  });
}

for (const width of [1280, 390]) {
  test(`Context keeps its expanded and collapsed state across chat tools at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const session = await page.request.get('/api/session').then(response => response.json());
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
    await navigateWorkspace(page, 'Libraries');
    await openBlankChatFixture(page);
    await openNewChatSettings(page);
    await page.getByRole('button', { name: 'Return without saving', exact: true }).click();
    const sidebar = page.getByRole('complementary', { name: 'Current chat' });
    const context = sidebar.locator('.context-dropdown');
    for (const expanded of [true, false]) {
      if (width < 800) await page.getByRole('button', { name: /Chat details$/ }).click();
      await context.locator('summary').click();
      await expect(context).toHaveJSProperty('open', expanded);
      for (const [button, back] of [
        ['Chat settings', 'Save and return'],
        ['Chat settings', 'Return without saving'],
        ['Inspect memory', 'Return to chat'],
        ['Request inspector', 'Return to chat'],
      ] as const) {
        await openChatTool(page, button);
        await expect(context).toHaveJSProperty('open', expanded);
        await sidebar.getByRole('button', { name: back, exact: true }).click();
        await expect(page.getByLabel('Conversation')).toBeVisible();
        await expect(context).toHaveJSProperty('open', expanded);
      }
      await navigateWorkspace(page, 'Libraries');
      await navigateWorkspace(page, 'Story');
      await expect(context).toHaveJSProperty('open', expanded);
    }
  });
}
