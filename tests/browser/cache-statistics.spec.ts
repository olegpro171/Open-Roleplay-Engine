import { expect, type Page } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { cacheStatisticsSchema } from '../../src/shared/cache-statistics';
import { defaultContextPreset } from '../../src/shared/context';
import type { ChatSnapshot } from '../../src/shared/contracts';
import type { LibrarySnapshot } from '../../src/shared/library';
import { createCompactPrompt } from './compact-prompt';
import { test } from './isolated-app';
import { selectLibraryCategory } from './library-card-helpers';
import { navigateWorkspace } from './workspace-navigation';

async function setup(page: Page, url: string) {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const headers = { Origin: url };
  const read = async <T>(path: string): Promise<T> => {
    const response = await page.request.get(path);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const post = async <T>(path: string, data: unknown): Promise<T> => {
    const response = await page.request.post(path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const library = () => read<LibrarySnapshot>('/api/library');
  const promptId = await createCompactPrompt(page);
  const { endpoint } = await read<{ endpoint: string }>('/__test/endpoint');
  const model = 'synthetic-roleplay';
  const { id: connectionId } = await post<{ id: string }>('/api/library', {
    revision: (await library()).revision, kind: 'connections',
    data: { name: 'Lantern', endpoint, model, contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {},
      pricing: { endpoint, model, input: 2, cached: 0.2, output: 8 } },
  });
  const { id: contextPresetId } = await post<{ id: string }>('/api/library', {
    revision: (await library()).revision, kind: 'contexts', data: { ...defaultContextPreset, name: 'Lantern preset' },
  });
  const { id } = await post<{ id: string }>('/api/chats', { title: 'The lantern', targetInputTokens: 20_000, memoryMode: 'cache',
    connectionId, contextPresetId, promptId, characterId: null, personaId: null });
  const path = `/api/library/connections/${connectionId}/cache-statistics`;
  const state = () => read<ChatSnapshot>(`/api/chats/${id}`);
  async function send(text: string) {
    const { revision, generations } = await state();
    await post(`/api/chats/${id}/turns`, { revision, requestId: crypto.randomUUID(), text });
    await expect.poll(async () => (await state()).generations.map(item => item.status))
      .toEqual(Array(generations.length + 1).fill('succeeded'));
  }
  return { send, state, library, path, stats: async () => cacheStatisticsSchema.parse(await read(path)) };
}

test('reviews cache accuracy and resets only the confirmed Connection history, preserving drafts and requests', async ({ page, browserApp }, testInfo) => {
  const { send, state, library, path, stats } = await setup(page, browserApp.url);
  browserApp.setUsageDetails({ prompt_tokens_details: { cached_tokens: 0 } });
  await send('Mira lights the lantern.');
  await send('She steps through the gate.');
  const initial = await stats();
  expect(initial).toMatchObject({ attempts: 2, observations: 1, canReset: true });
  expect(initial.accuracy?.meanAbsoluteError).toBeGreaterThan(0);
  let statisticsReads = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === path) statisticsReads++; });
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Connections');
  const edit = page.getByRole('article').getByRole('heading').getByRole('button');
  await edit.click();
  await page.getByText('Pricing', { exact: true }).click();
  const price = page.getByLabel('Regular input', { exact: true });
  await price.fill('3.75');
  await page.getByLabel('Name', { exact: true }).fill('Lantern draft');
  const panel = page.locator('details').filter({ has: page.getByText('Cache statistics', { exact: true }) });
  const value = (name: string) => panel.getByText(name, { exact: true }).locator('..').getByRole('definition');
  const reset = panel.getByRole('button', { name: 'Reset statistics' });
  expect(statisticsReads).toBe(0);
  await panel.locator(':scope > summary').press('Enter');
  await expect(value('Recent requests')).toHaveText('2');
  await expect(value('Cache reports used')).toHaveText('1');
  await expect(value('Forecasts checked')).toHaveText(String(initial.accuracy?.count));
  await expect(panel).toContainText(`${initial.accuracy?.bias} more cached tokens`);
  const measurements = panel.getByText('Technical details', { exact: true });
  await expect(value('Mean absolute error (tokens)')).toBeHidden();
  await measurements.press('Enter');
  await expect(value('Mean absolute error (tokens)')).toHaveText(String(initial.accuracy?.meanAbsoluteError));
  await expect(value('Average bias (tokens)')).toHaveText(`+${initial.accuracy?.meanAbsoluteError}`);
  const dialog = page.getByRole('dialog', { name: 'Reset cache statistics?' });
  const accept = dialog.getByRole('button', { name: 'Reset statistics' });
  for (const theme of themeSchema.options) {
    const settingsPath = '/api/application/appearance';
    const current = appearanceStatusSchema.parse(await page.request.get(settingsPath).then(response => response.json()));
    const saved = await page.request.put(settingsPath, { headers: { Origin: browserApp.url },
      data: { revision: current.revision, settings: { ...current.settings, theme } } });
    expect(saved.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await measurements.press('Space');
      await expect(value('Average bias (tokens)')).toBeHidden();
      await panel.screenshot({ path: testInfo.outputPath(`overview-${theme}-${width}.png`), animations: 'disabled' });
      await measurements.press('Enter');
      await expect(value('Average bias (tokens)')).toBeVisible();
      await panel.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await expect(reset).toBeInViewport();
      expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await panel.screenshot({ path: testInfo.outputPath(`statistics-${theme}-${width}.png`), animations: 'disabled' });
      await reset.press('Enter');
      await expect(dialog).toContainText('“Lantern” (synthetic-roleplay)');
      await expect(dialog.getByRole('heading')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await expect(accept).toBeInViewport();
      await dialog.screenshot({ path: testInfo.outputPath(`confirm-${theme}-${width}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await expect(reset).toBeFocused();
    }
  }
  expect(statisticsReads).toBe(1);
  expect(await stats()).toEqual(initial);
  // A second client generates a new report while the confirmation is open.
  await reset.click();
  await send('A storm approaches.');
  await accept.click();
  await expect(panel.getByRole('alert')).toContainText('Cache statistics changed');
  expect((await stats()).attempts).toBe(3);
  await panel.getByRole('button', { name: 'Retry loading' }).click();
  await expect(value('Recent requests')).toHaveText('3');
  const before = await state();
  const connection = (await library()).connections[0];
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${path}/reset`, async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  await reset.click();
  await accept.click();
  await expect(panel.getByRole('button', { name: 'Resetting…' })).toBeDisabled();
  await expect(panel.getByText('Cache statistics reset.')).toHaveCount(0);
  release();
  await expect(panel.getByRole('status')).toHaveText('Cache statistics reset.');
  await expect(reset).toBeDisabled();
  expect(await stats()).toMatchObject({ attempts: 0, observations: 0, canReset: false });
  expect((await state()).generations).toEqual(before.generations);
  expect((await library()).connections[0]).toEqual(connection);
  await expect(price).toHaveValue('3.75');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toBeVisible();
  expect((await library()).connections[0]).toMatchObject({ name: 'Lantern draft', pricing: { input: 3.75, cached: 0.2 } });
  expect(await page.request.get('/__test/requests').then(response => response.json())).toHaveLength(3);
});

test('recovers an unacknowledged reset by reading again without repeating the command in Russian', async ({ page, browserApp }, testInfo) => {
  const { send, path, stats } = await setup(page, browserApp.url);
  await send('The tower strikes midnight.');
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  await navigateWorkspace(page, 'Библиотека');
  await selectLibraryCategory(page, 'Подключения', 'Разделы библиотеки');
  await page.getByRole('article').getByRole('heading').getByRole('button').click();
  const panel = page.locator('details').filter({ has: page.getByText('Статистика кэша', { exact: true }) });
  const reset = panel.getByRole('button', { name: 'Сбросить статистику' });
  await page.route(`**${path}`, route => route.abort(), { times: 1 });
  await panel.locator(':scope > summary').click();
  const retry = panel.getByRole('button', { name: 'Повторить загрузку' });
  await retry.click();
  await expect(reset).toBeEnabled();
  const attempts = panel.getByText('Недавние запросы').locator('..').getByRole('definition');
  await expect(attempts).toHaveText('1');
  await expect(panel.getByText('Проверено прогнозов').locator('..').getByRole('definition')).toHaveText('0');
  await expect(panel.getByText('Технические подробности')).toHaveCount(0);
  await panel.screenshot({ path: testInfo.outputPath('statistics-ru.png'), animations: 'disabled' });
  browserApp.setUsageDetails({ prompt_tokens_details: { cached_tokens: 128 } });
  await send('A second bell rings.');
  const updated = await stats();
  expect(updated.accuracy?.bias).toBeLessThan(0);
  const refresh = panel.getByRole('button', { name: 'Обновить', exact: true });
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${path}`, async route => { await gate; await route.continue(); }, { times: 1 });
  await refresh.press('Enter');
  await expect(panel.getByRole('status')).toBeVisible();
  await expect(reset).toBeDisabled();
  await expect(attempts).toHaveText('1');
  release();
  await expect(attempts).toHaveText('2');
  await expect(refresh).toBeFocused();
  await expect(panel).toContainText(new RegExp(`на ${Math.abs(updated.accuracy?.bias ?? 0)} токен(а|ов)? больше`));
  await panel.getByText('Технические подробности').press('Enter');
  await expect(panel.getByText('Среднее отклонение (токены)').locator('..').getByRole('definition'))
    .toHaveText(String(updated.accuracy?.bias));
  await panel.screenshot({ path: testInfo.outputPath('statistics-ru-updated.png'), animations: 'disabled' });
  let commands = 0;
  await page.route(`**${path}/reset`, async route => {
    commands++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort();
  });
  await reset.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Сбросить статистику' }).click();
  await expect(panel.getByRole('alert')).toContainText('Не удалось подтвердить сброс');
  await retry.click();
  await expect(reset).toBeDisabled();
  await expect(panel.getByRole('definition')).toHaveCount(0);
  expect(commands).toBe(1);
  expect((await stats()).attempts).toBe(0);
});
