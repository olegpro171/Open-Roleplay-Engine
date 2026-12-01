import { expect } from '@playwright/test';
import { z } from 'zod';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';
import { selectLibraryCategory } from './library-card-helpers';

for (const theme of themeSchema.options) {
  test(`renders provider failures in the active language in the ${theme} theme`, async ({ page, browserApp }, testInfo) => {
    const headers = { Origin: browserApp.url };
    const post = async (url: string, data: unknown) => {
      const response = await page.request.post(url, { headers, data });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const saved = await page.request.put('/api/application/appearance', {
      headers, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    const { endpoint } = z.object({ endpoint: z.string() }).parse(await page.request.get('/__test/endpoint').then(response => response.json()));
    const { revision } = z.object({ revision: z.number() }).parse(await page.request.get('/api/library').then(response => response.json()));
    const { id: connectionId } = z.object({ id: z.string() }).parse(await post('/api/library', {
      kind: 'connections', revision,
      data: { name: 'Mock provider', endpoint, model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} },
    }));
    const { id: chatId } = z.object({ id: z.string() }).parse(await post('/api/chats', {
      title: 'Provider errors', connectionId, promptId: 'default', contextPresetId: null,
      characterId: null, personaId: null, targetInputTokens: 10_000,
    }));
    await post('/__test/mode', { mode: 429 });
    await page.evaluate(id => localStorage.setItem('roleplay-chat', id), chatId);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const input = 'I look for the missing key.';
    await page.getByLabel('Your next turn').fill(input);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const pendingInput = page.getByText(input, { exact: true });
    const turn = page.getByRole('article').filter({ has: pendingInput });
    const diagnostic = turn.getByRole('status').filter({ hasText: 'HTTP 429' });
    await expect(diagnostic).toContainText(/usage limit was reached \(HTTP 429\)/);
    await expect(turn.getByRole('button', { name: 'Regenerate', exact: true })).toBeEnabled();
    await expect(turn.getByRole('textbox', { name: 'Response version', exact: true })).toHaveValue('0');
    await expect(turn.getByRole('button', { name: 'Previous response', exact: true })).toBeDisabled();
    await expect(turn.getByRole('button', { name: 'Next response', exact: true })).toBeEnabled();

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Language', exact: true }).click();
    await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
    await page.getByRole('option', { name: 'Русский', exact: true }).click();
    await page.getByRole('button', { name: 'История', exact: true }).click();
    const russianRateLimit = /Достигнут лимит провайдера.*HTTP 429.*баланс аккаунта/;
    await expect(diagnostic).toContainText(russianRateLimit);
    const composer = page.getByRole('textbox', { name: 'Ваш следующий ход' });
    const send = page.getByRole('button', { name: 'Отправить', exact: true });
    const regenerate = turn.getByRole('button', { name: 'Повтор', exact: true });
    const variants = turn.getByRole('group', { name: 'Версии ответа', exact: true });
    const version = variants.getByRole('textbox', { name: 'Версия ответа', exact: true });
    const next = variants.getByRole('button', { name: 'Следующий ответ', exact: true });
    const total = variants.getByLabel('Версий ответа: 0', { exact: true });
    await composer.fill('My next message stays in the composer.');
    await expect(send).toBeDisabled();
    await expect(page.locator('.composer-notices')).toBeHidden();
    await expect(version).toBeDisabled();
    await expect(next).toHaveAccessibleDescription('Повтор');
    for (const width of [1768, 801, 800, 320, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(regenerate).toBeInViewport({ ratio: 1 });
      await expect(next).toBeInViewport({ ratio: 1 });
      await expect(total).toBeInViewport({ ratio: 1 });
      await expect(diagnostic).toBeInViewport({ ratio: 1 });
      await expect(composer).toBeInViewport();
      await expect(send).toBeInViewport();
      await expect(pendingInput).toBeInViewport();
      const [actionBounds, inputBounds] = await Promise.all([
        regenerate.boundingBox(), composer.boundingBox(),
      ]);
      if (!actionBounds || !inputBounds) throw new Error('Regenerate and the composer must be visible');
      expect(actionBounds.y + actionBounds.height).toBeLessThan(inputBounds.y);
      await expect(page.locator('.composer')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(page.locator('.composer')).toHaveCSS('border-top-width', '0px');
      await page.screenshot({ path: testInfo.outputPath(`pending-response-${width}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }

    await post('/__test/mode', { mode: 'normal' });
    await next.click();
    await expect(turn.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
    await expect(version).toHaveValue('1');
    await expect(variants.getByLabel('Версий ответа: 1', { exact: true })).toBeVisible();
    await expect(page.getByText(input, { exact: true })).toHaveCount(1);
    await expect(diagnostic).toHaveCount(0);
    await expect(send).toBeEnabled();
    await expect(composer).toHaveValue('My next message stays in the composer.');
    await expect(composer).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('composer-after-retry.png') });

    await page.getByRole('button', { name: 'Библиотека', exact: true }).click();
    await selectLibraryCategory(page, 'Подключения', 'Разделы библиотеки');
    await page.getByRole('heading', { name: 'Mock provider', exact: true }).click();
    const sendTest = page.getByRole('button', { name: 'Отправить тестовое сообщение', exact: true });
    const failure = page.getByRole('alert').filter({ hasText: 'Ничего не сохранено.' });
    await post('/__test/mode', { mode: 'broken' });
    await sendTest.click();
    await expect(failure).toHaveText('Поток тестового ответа прервался до завершения. Ничего не сохранено. Нажмите «Отправить тестовое сообщение», чтобы повторить попытку.');
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await failure.screenshot({ path: testInfo.outputPath(`connection-test-${width}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });
}
