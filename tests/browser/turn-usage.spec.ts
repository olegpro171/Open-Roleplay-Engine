import { expect, type Page } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import type { startBrowserApp } from '../support/browser-app';
import { test } from './isolated-app';
import { navigateWorkspace } from './workspace-navigation';

async function openChatAppearance(page: Page) {
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets', exact: true }).click();
  return page.getByRole('region', { name: 'Chat appearance', exact: true });
}

async function generateReply(page: Page, browserApp: Awaited<ReturnType<typeof startBrowserApp>>) {
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const { store } = browserApp;
  const initial = store.snapshot();
  store.saveSettings(initial.revision, { endpoint, name: 'Cache fixture', model: 'synthetic-roleplay',
    contextWindow: 16_000, maxOutputTokens: 1_000, customParameters: {} }, initial.settings);
  browserApp.setUsageDetails({ prompt_tokens_details: { cached_tokens: 0 } });

  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await page.getByLabel('Your next turn').fill('I light the lantern.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  await expect(turn.getByRole('button', { name: 'Next response', exact: true })).toBeEnabled();
  return turn;
}

test('shows cache reads for the selected response across reload, languages and themes', async ({ page, browserApp }, testInfo) => {
  const turn = await generateReply(page, browserApp);
  const usage = turn.locator('.turn-usage');
  const settings = await openChatAppearance(page);
  await settings.getByRole('checkbox', { name: 'Show token usage next to turn numbers', exact: true }).check();
  await navigateWorkspace(page, 'Story');
  await expect(usage).toHaveText('321 in · 0 cached · 17 out');

  browserApp.setUsageDetails({ prompt_tokens: 4_321, completion_tokens: 1_700, total_tokens: 6_021,
    prompt_tokens_details: { cached_tokens: 1_280 } });
  await turn.getByRole('button', { name: 'Next response', exact: true }).click();
  await expect(usage).toHaveText('4,321 in · 1,280 cached · 1,700 out');
  await turn.getByRole('button', { name: 'Previous response', exact: true }).click();
  await expect(usage).toHaveText('321 in · 0 cached · 17 out');
  await turn.getByRole('button', { name: 'Next response', exact: true }).click();
  await expect(usage).toHaveText('4,321 in · 1,280 cached · 1,700 out');

  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  const heading = page.getByRole('article', { name: 'Ход 1', exact: true }).locator('.turn-heading');
  const savedUsage = heading.locator('.turn-usage');
  await expect(savedUsage).toHaveText('4 321 вход · 1 280 из кэша · 1 700 выход');

  const appearancePath = '/api/application/appearance';
  for (const theme of themeSchema.options) {
    const current = appearanceStatusSchema.parse(await page.request.get(appearancePath).then(response => response.json()));
    const response = await page.request.put(appearancePath, { headers: { Origin: browserApp.url },
      data: { revision: current.revision, settings: { ...current.settings, theme } } });
    expect(response.ok(), await response.text()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1440, 800, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(savedUsage).toBeInViewport({ ratio: 1 });
      expect(await savedUsage.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(
        await savedUsage.evaluate(element => element.clientWidth),
      );
      if (width !== 800) await heading.screenshot({ path: testInfo.outputPath(`${theme}-${width}.png`) });
    }
  }
});

test('keeps turn usage hidden by default and applies visibility changes after confirmation', async ({ page, browserApp }, testInfo) => {
  const turn = await generateReply(page, browserApp);
  const usage = turn.locator('.turn-usage');
  const appearancePath = '/api/application/appearance';
  const readAppearance = async () => appearanceStatusSchema.parse(await page.request.get(appearancePath).then(response => response.json()));
  await expect(usage).toHaveCount(0);
  const settings = await openChatAppearance(page);
  const showUsage = settings.getByRole('checkbox', { name: 'Show token usage next to turn numbers', exact: true });
  await expect(showUsage).not.toBeChecked();
  await showUsage.check();
  await expect.poll(async () => (await readAppearance()).settings.showTurnTokenUsage).toBe(true);
  for (const theme of themeSchema.options) {
    const current = await readAppearance();
    const response = await page.request.put(appearancePath, { headers: { Origin: browserApp.url },
      data: { revision: current.revision, settings: { ...current.settings, theme } } });
    expect(response.ok(), await response.text()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await showUsage.scrollIntoViewIfNeeded();
      await expect(showUsage).toBeInViewport({ ratio: 1 });
      await showUsage.locator('..').screenshot({ path: testInfo.outputPath(`toggle-${theme}-${width}.png`) });
    }
  }

  await page.route(`**${appearancePath}`, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 503, json: { message: 'Synthetic appearance save failure' } }) : route.continue());
  await showUsage.press('Space');
  await expect(settings.getByRole('alert')).toContainText('Synthetic appearance save failure');
  expect((await readAppearance()).settings.showTurnTokenUsage).toBe(true);
  await navigateWorkspace(page, 'Story');
  await expect(usage).toHaveText('321 in · 0 cached · 17 out');

  await page.unroute(`**${appearancePath}`);
  await openChatAppearance(page);
  await expect(showUsage).not.toBeChecked();
  await settings.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(async () => (await readAppearance()).settings.showTurnTokenUsage).toBe(false);
  await expect(settings.getByRole('alert')).toHaveCount(0);
  await navigateWorkspace(page, 'Story');
  await expect(turn).toContainText('The lantern flickers.');
  await expect(usage).toHaveCount(0);
  await page.reload();
  await expect(turn).toContainText('The lantern flickers.');
  await expect(usage).toHaveCount(0);

  await openChatAppearance(page);
  await expect(showUsage).not.toBeChecked();
  await showUsage.locator('..').screenshot({ path: testInfo.outputPath('toggle-hidden-390.png') });
  await showUsage.check();
  await expect.poll(async () => (await readAppearance()).settings.showTurnTokenUsage).toBe(true);
  await navigateWorkspace(page, 'Story');
  await expect(usage).toHaveText('321 in · 0 cached · 17 out');
});
