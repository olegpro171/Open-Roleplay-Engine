import { expect } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';

test('shows cache reads for the selected response across reload, languages and themes', async ({ page, browserApp }, testInfo) => {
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
  const usage = turn.locator('.turn-usage');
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
