import { navigateWorkspace } from './workspace-navigation';
import { expect, type Locator } from '@playwright/test';
import { z } from 'zod';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { message } from '../../src/shared/localization';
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
    await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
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
    await post('/__test/mode', { mode: 'http-json-error' });
    await turn.getByRole('button', { name: 'Next response', exact: true }).click();
    await expect(diagnostic).toContainText(/insufficient quota for this request \(HTTP 429\)/);

    await navigateWorkspace(page, 'Settings');
    await page.getByRole('button', { name: 'Interface', exact: true }).click();
    await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
    await page.getByRole('option', { name: 'Русский', exact: true }).click();
    await navigateWorkspace(page, 'История');
    const russianQuota = /недостаточно квоты.*HTTP 429/;
    await expect(diagnostic).toContainText(russianQuota);
    const composer = page.getByRole('textbox', { name: 'Ваш следующий ход' });
    const send = page.getByRole('button', { name: 'Отправить', exact: true });
    const regenerate = turn.getByRole('button', { name: 'Повтор', exact: true });
    const variants = turn.getByRole('group', { name: 'Варианты ответа', exact: true });
    const version = variants.getByRole('textbox', { name: 'Номер варианта ответа', exact: true });
    const next = variants.getByRole('button', { name: 'Следующий вариант ответа', exact: true });
    const total = variants.getByLabel('Вариантов ответа: 0', { exact: true });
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

    await post('/__test/mode', { mode: 429 });
    await next.click();
    await expect(diagnostic).toContainText(/Достигнут лимит провайдера.*HTTP 429.*баланс аккаунта/);
    await post('/__test/mode', { mode: 'normal' });
    await next.click();
    await expect(turn.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
    await expect(version).toHaveValue('1');
    await expect(variants.getByLabel('Вариантов ответа: 1', { exact: true })).toBeVisible();
    await expect(page.getByText(input, { exact: true })).toHaveCount(1);
    await expect(diagnostic).toHaveCount(0);
    await expect(send).toBeEnabled();
    await expect(composer).toHaveValue('My next message stays in the composer.');
    await expect(composer).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('composer-after-retry.png') });

    async function checkNoticeLayout(notice: Locator, filename: string) {
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(notice).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.screenshot({ path: testInfo.outputPath(`${filename}-${width}.png`) });
      }
    }

    await post('/__test/mode', { mode: 302 });
    await next.click();
    const regeneration = page.getByRole('status').filter({ hasText: 'Не удалось создать вариант ответа' });
    await expect(regeneration).toContainText('Сбой связи с провайдером.');
    await expect(version).toHaveValue('1');
    await expect(turn.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
    await checkNoticeLayout(regeneration, 'failed-regeneration');

    await page.getByRole('button', { name: 'Действия с черновиком', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Написать за меня', exact: true }).click();
    const suggestion = page.getByRole('region', { name: 'Предложенный ход', exact: true });
    const suggestionFailure = suggestion.getByRole('status').filter({ hasText: 'Не удалось создать вариант хода' });
    await expect(suggestionFailure).toContainText('Сбой связи с провайдером.');
    await expect(suggestion.getByRole('button', { name: 'Отправить', exact: true })).toBeDisabled();
    await expect(composer).toHaveValue('My next message stays in the composer.');
    await checkNoticeLayout(suggestionFailure, 'failed-suggestion');
    await suggestion.getByRole('button', { name: 'Закрыть', exact: true }).click();

    await navigateWorkspace(page, 'Библиотека');
    await selectLibraryCategory(page, 'Подключения', 'Разделы библиотеки');
    await page.getByRole('heading', { name: 'Mock provider', exact: true }).click();
    const sendTest = page.getByRole('button', { name: 'Отправить тестовое сообщение', exact: true });
    const failure = page.locator('.connection-tools').getByRole('alert');
    await post('/__test/mode', { mode: 'broken' });
    await sendTest.click();
    await expect(failure).toHaveText('Поток ответа прервался до получения маркера завершения [DONE].');
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await failure.screenshot({ path: testInfo.outputPath(`connection-test-${width}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await post('/__test/mode', { mode: 'stream-error' });
    await sendTest.click();
    await expect(failure).toHaveText('Провайдер сообщил о перегрузке сервиса.');
    await expect(failure).not.toContainText('upstream-secret');
    await page.route('**/api/models', route => route.fulfill({
      status: 502, json: { localized: message('provider.models_missing', { status: 404 }) },
    }));
    const model = page.getByRole('button', { name: 'Идентификатор модели', exact: true });
    await model.click();
    const dialog = page.getByRole('dialog');
    const warning = dialog.getByRole('alert');
    await expect(warning).toContainText(/список моделей не найден.*HTTP 404/);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(warning).toBeInViewport({ ratio: 1 });
      await warning.screenshot({ path: testInfo.outputPath(`model-list-${width}.png`) });
    }
    await dialog.getByRole('button', { name: 'Ввести ID вручную' }).click();
    await dialog.getByRole('textbox').fill('manual-model');
    await dialog.getByRole('textbox').press('Enter');
    await expect(model).toHaveText('manual-model');
  });
}
