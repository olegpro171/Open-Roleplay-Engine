import { expect, type Locator, type Page } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';
import { selectLibraryCategory } from './library-card-helpers';
import { navigateWorkspace } from './workspace-navigation';

const endpoint = 'https://openrouter.ai/api/v1';
const model = 'synthetic/story';
const rates = { input: 2, cached: 0.2, output: 8, write: 2.5 };

async function revealHeading(label: Locator, save: Locator) {
  const summary = label.locator('xpath=ancestor::summary[1]');
  await summary.evaluate(node => node.scrollIntoView({ block: 'start' }));
  const [heading, action] = await Promise.all([summary.boundingBox(), save.boundingBox()]);
  if (!heading || !action) throw new Error('Expected visible pricing heading and Save action');
  if (heading.x + heading.width > action.x && heading.x < action.x + action.width) {
    expect(heading.y).toBeGreaterThanOrEqual(action.y + action.height);
  }
}

async function editor(page: Page) {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Connections');
  await page.getByRole('button', { name: 'New Connection', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Pricing fixture');
  await page.getByLabel('API base URL', { exact: true }).fill(endpoint);
  await page.getByRole('button', { name: 'Model identifier' }).click();
  await page.getByRole('dialog').getByRole('button', { name: model, exact: true }).click();
  await page.getByText('Pricing', { exact: true }).click();
}

test('fetches prices, validates a manual override and saves only scoped rates', async ({ page, browserApp }, testInfo) => {
  await page.route('**/api/models', route => route.fulfill({ json: { models: [
    { id: model, pricing: rates }, { id: 'synthetic/second' },
  ] } }));
  await editor(page);
  const read = page.getByLabel('Cached input', { exact: true });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const edit = page.getByRole('article').getByRole('heading').getByRole('button');
  const records = async () => (await (await page.request.get('/api/library')).json()).connections;
  const cache = page.getByText('Cache writes and limits', { exact: true });
  const tiers = page.getByText('Long context tiers', { exact: true });
  const block = page.getByLabel('Cache block size (tokens)');
  const add = page.getByRole('button', { name: 'Add long context tier' });
  await expect(read).toHaveValue('');
  await expect(block).toBeHidden();
  await expect(add).toBeHidden();
  await page.getByRole('button', { name: 'Fetch pricing' }).click();
  await expect(read).toHaveValue('0.2');
  await cache.click();
  await expect(page.getByLabel('Cache write', { exact: true })).toHaveValue('2.5');
  await page.getByLabel('Minimum prefix (tokens)').fill('1024');
  await save.click();
  await edit.click();
  expect(await records()).toMatchObject([{ pricing: { ...rates, endpoint, model, minimum: 1024, fetchedAt: expect.any(String) } }]);

  const heading = page.getByText('Pricing', { exact: true });
  await heading.click();
  await read.fill('-1');
  await heading.click();
  await page.getByRole('tab', { name: 'Request parameters' }).click();
  await save.click();
  await expect(read).toBeFocused();
  await expect(read).toHaveValue('-1');
  await expect(read).toHaveAccessibleDescription(/Enter a price/);
  await expect(block).toBeHidden();
  expect(await records()).toMatchObject([{ pricing: rates }]);
  for (const theme of themeSchema.options) {
    const path = '/api/application/appearance';
    const current = appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
    const saved = await page.request.put(path, { headers: { Origin: browserApp.url }, data: { revision: current.revision, settings: { ...current.settings, theme } } });
    expect(saved.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await revealHeading(heading, save);
      await expect(read).toBeInViewport();
      await expect(page.getByRole('alert').filter({ hasText: 'Enter a price' })).toBeInViewport();
      expect(await read.evaluate(node => node.getBoundingClientRect().right <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`pricing-${theme}-${width}.png`), animations: 'disabled' });
      await cache.click();
      await tiers.click();
      for (const [name, label] of [['cache', cache], ['tiers', tiers]] as const) {
        const disclosure = label.locator('xpath=ancestor::details[1]');
        await revealHeading(label, save);
        expect(await disclosure.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        await disclosure.screenshot({ path: testInfo.outputPath(`pricing-${name}-${theme}-${width}.png`), animations: 'disabled' });
        await label.click();
      }
    }
  }
  await read.fill('0,12');
  await tiers.click();
  await add.press('Enter');
  const threshold = page.getByLabel('Applies above this many input tokens');
  await expect(threshold).toBeFocused();
  await threshold.fill('24000');
  await page.getByLabel('Regular input', { exact: true }).last().fill('4.5');
  await cache.click();
  await block.fill('0');
  await cache.click();
  await heading.click();
  await page.getByRole('tab', { name: 'Request parameters' }).click();
  await save.click();
  await expect(block).toBeFocused();
  await expect(block).toHaveValue('0');
  await expect(block).toHaveAccessibleDescription(/Enter a whole number/);
  await expect(threshold).toHaveValue('24000');
  expect((await records())[0].pricing).not.toHaveProperty('tiers');
  await block.fill('128');
  await save.click();
  await edit.click();
  const regular = { ...rates, cached: 0.12 };
  expect((await records())[0].pricing).toEqual({ endpoint, model, ...regular, minimum: 1024, block: 128, tiers: [
    { ...regular, above: 24000, input: 4.5 },
  ] });
  await heading.click();
  await page.getByRole('button', { name: 'Model identifier' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'synthetic/second', exact: true }).click();
  await expect(read).toHaveValue('');
  await save.click();
  await expect(edit).toBeVisible();
  expect((await records())[0]).not.toHaveProperty('pricing');
});

test('a missing or late catalog result preserves manual rates, changing the endpoint clears them', async ({ page }) => {
  let release = () => {}, settled = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const finished = new Promise<void>(resolve => { settled = resolve; });
  let calls = 0;
  await page.route('**/api/models', async route => {
    if (++calls < 3) return route.fulfill({ json: { models: [{ id: model }] } });
    await gate;
    try { await route.fulfill({ json: { models: [{ id: model, pricing: rates }] } }); }
    finally { settled(); }
  });
  await editor(page);
  const read = page.getByLabel('Cached input', { exact: true });
  await read.fill('0');
  const fetch = page.getByRole('button', { name: 'Fetch pricing' });
  await fetch.click();
  await expect(page.getByRole('alert')).toContainText('No compatible prices');
  await expect(read).toHaveValue('0');
  await fetch.click();
  await expect.poll(() => calls).toBe(3);
  await read.fill('0.7');
  release();
  await finished;
  await expect(read).toHaveValue('0.7');
  await page.getByLabel('API base URL', { exact: true }).fill('https://example.invalid/v1');
  await expect(fetch).toHaveCount(0);
  await expect(read).toHaveValue('');
});

test('recovers incomplete pricing after reload in Russian and preserves the rest of the draft', async ({ page }, testInfo) => {
  await page.route('**/api/models', route => route.fulfill({ json: { models: [{ id: model }] } }));
  await editor(page);
  await page.getByLabel('Regular input', { exact: true }).fill('2,5');
  await page.getByLabel('Cached input', { exact: true }).fill('0');
  await page.getByLabel('Output', { exact: true }).fill('1e');
  await page.getByText('Cache writes and limits', { exact: true }).click();
  await page.getByLabel('Cache lifetime (minutes)').fill('30');
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await navigateWorkspace(page, 'Библиотека');
  const save = page.getByRole('button', { name: 'Сохранить', exact: true });
  const output = page.getByLabel('Выходные токены', { exact: true });
  await save.click();
  await expect(output).toBeFocused();
  await expect(output).toHaveValue('1e');
  await expect(output).toHaveAccessibleDescription(/Укажите цену/);
  await expect(page.getByLabel('Чтение из кэша', { exact: true })).toHaveValue('0');
  await page.getByText('Запись в кэш и ограничения', { exact: true }).click();
  await expect(page.getByLabel('Срок хранения кэша (минуты)')).toHaveValue('30');
  await page.setViewportSize({ width: 390, height: 844 });
  await revealHeading(page.getByText('Цены', { exact: true }), save);
  await expect(page.getByRole('alert').filter({ hasText: 'Укажите цену' })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('pricing-ru.png'), animations: 'disabled' });
  await output.fill('8');
  await save.click();
  await expect(page.getByRole('article')).toContainText(model);
  expect((await (await page.request.get('/api/library')).json()).connections[0].pricing).toEqual({
    endpoint, model, input: 2.5, cached: 0, output: 8, ttlMinutes: 30,
  });
});
