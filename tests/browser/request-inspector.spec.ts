import { expect } from '@playwright/test';
import { defaultPrompt } from '../../src/shared/library';
import { themeSchema } from '../../src/shared/appearance';
import type { GenerationPage, RequestPreview } from '../../src/shared/contracts';
import { openChatTool } from './chat-tools';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';

test('updates the live request when another browser replaces or clears the draft', async ({ page, browser, browserApp }) => {
  const { calls } = await setupScene(page);
  const original = 'I raise the lantern.';
  const replacement = 'I ring the ferry bell.';
  await page.getByLabel('Your next turn').fill(original);
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector' });
  await inspector.getByRole('tab', { name: 'Request JSON' }).click();
  const body = inspector.getByTestId('request-body');
  await expect(body).toContainText(original);

  const editor = await browser.newContext({ baseURL: browserApp.url, storageState: await page.context().storageState() });
  try {
    const second = await editor.newPage();
    await second.goto('/');
    const composer = second.getByLabel('Your next turn');
    await expect(composer).toHaveValue(original);
    for (const text of [replacement, '']) {
      const save = second.waitForResponse(response => response.url().endsWith('/draft') && response.request().method() === 'PUT');
      await composer.fill(text);
      expect((await save).ok()).toBe(true);
      const expected = text || defaultPrompt.openingInstruction?.replaceAll('{{user}}', 'You');
      await expect.poll(async () => {
        if (!await body.isVisible()) return [];
        const request: RequestPreview['body'] = JSON.parse(await body.innerText());
        return request.messages.filter(message => message.role === 'user');
      }).toEqual([{ role: 'user', content: expected }]);
      await expect(body).not.toContainText(original);
    }
    await expect(body).not.toContainText(replacement);
    expect(await calls()).toHaveLength(0);
  } finally { await editor.close(); }
});

test('finds and copies messages in model order and compares the retained body with an unsent draft', async ({ page, context, browserApp }) => {
  const { chatId, write, state, calls } = await setupScene(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: browserApp.url });
  const scene = 'The ferry keeper raises the signal lantern.';
  const turns = Array.from({ length: 23 }, (_, index) => ({
    user: `Crossing ${index + 1}`, assistant: index === 13 ? scene : `The ferry passes buoy ${index + 1}.`, complete: true,
  }));
  await write(`/api/__test/transcripts/${chatId}`, { revision: (await state()).revision, turns }, 'PUT');
  await write(`/api/chats/${chatId}/turns`, { revision: (await state()).revision, requestId: crypto.randomUUID(), text: 'I lower the lantern.' });
  await expect.poll(async () => (await state()).generations[0]?.status).toBe('succeeded');
  const sent = (await calls())[0].body;
  const draft = 'We sail for the northern bank.';
  await page.getByLabel('Your next turn').fill(draft);
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector', exact: true });
  const tab = (name: string) => inspector.getByRole('tab', { name, exact: true });
  const source = inspector.getByRole('button', { name: 'Inspect request' });
  await source.click();
  await page.getByRole('dialog').getByRole('button', { name: /^Turn 24, Reply .* succeeded$/ }).click();
  const search = inspector.getByRole('searchbox');
  const pageNumber = inspector.getByRole('textbox', { name: 'Message page' });
  const nextPage = inspector.getByRole('button', { name: 'Next page' });
  const previousPage = inspector.getByRole('button', { name: 'Previous page' });
  const rows = inspector.locator('.prompt-message');
  await expect(previousPage).toBeDisabled();
  await pageNumber.fill('3');
  await pageNumber.press('Enter');
  await expect(rows.first().locator('.message-order')).toHaveText('41');
  await expect(nextPage).toBeDisabled();
  await tab('Context').click();
  await tab('Messages').click();
  await expect(pageNumber).toHaveValue('3');
  await previousPage.click();
  await expect(rows.first().locator('.message-order')).toHaveText('21');
  await search.fill('Crossing');
  await expect(pageNumber).toHaveValue('1');
  await nextPage.click();
  await expect(rows).toHaveCount(3);
  await expect(rows.first().locator('.message-order')).toHaveText(String(sent.messages.findIndex(part => part.content === 'Crossing 21') + 1));
  await search.fill('LaNtErN');
  await inspector.getByRole('combobox', { name: 'Role', exact: true }).click();
  await page.getByRole('option', { name: 'assistant', exact: true }).click();
  await expect(pageNumber).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  await expect(rows.locator('.message-order')).toHaveText(String(sent.messages.findIndex(part => part.content === scene) + 1));
  await rows.locator('summary').press('Enter');
  await expect(rows.locator('.prose')).toHaveText(scene);
  await inspector.getByRole('button', { name: 'Copy prompt', exact: true }).click();
  await expect.poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n')).toBe(
    sent.messages.map(part => `[${part.role}]\n${part.content}`).join('\n\n'));
  await search.fill('no matching text');
  await expect(inspector.getByText('No messages match these filters.')).toBeVisible();
  await inspector.getByRole('button', { name: 'Clear filters' }).click();
  await search.fill('Turn 14');
  await expect(rows).toHaveCount(2);
  await tab('Request JSON').click();
  await inspector.getByRole('button', { name: 'Copy JSON' }).click();
  expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual(sent);

  await tab('Compare').click();
  const next = inspector.getByLabel('Next request', { exact: true });
  const original = inspector.getByLabel('Saved request', { exact: true });
  await expect(inspector.getByRole('checkbox', { name: 'Collapse unchanged' })).toBeChecked();
  await inspector.getByRole('button', { name: 'Next difference' }).click();
  await expect(next).toContainText(draft);
  await expect(original).not.toContainText(draft);
  await expect(original).not.toContainText('The lantern flickers.');
  await inspector.getByRole('checkbox', { name: 'Collapse unchanged' }).uncheck();
  await tab('Request JSON').click();
  await inspector.getByText('Effective request parameters', { exact: true }).click();
  const parameters = JSON.parse(await inspector.locator('details[open] pre').innerText());
  expect(parameters).not.toHaveProperty('messages');
  expect(parameters.model).toBe(sent.model);
  expect(JSON.parse(await inspector.getByTestId('request-body').innerText())).toEqual(sent);
  await tab('Messages').click();
  await expect(search).toHaveValue('Turn 14');
  await expect(rows).toHaveCount(2);
  expect((await calls()).length).toBe(1);
});

for (const engine of ['webkit', 'chromium'] as const) test(`keeps the tab row in place when switching inspector views in ${engine}`, async ({ playwright, browserApp }) => {
  const browser = await playwright[engine].launch();
  try {
    const page = await browser.newPage({ baseURL: browserApp.url, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const { chatId, write, state } = await setupScene(page);
    const turns = Array.from({ length: 10 }, (_, index) => ({
      user: `Crossing ${index + 1}`, assistant: 'The ferry drifts.', complete: true,
    }));
    await write(`/api/__test/transcripts/${chatId}`, { revision: (await state()).revision, turns }, 'PUT');
    await openChatTool(page, 'Request inspector');
    const inspector = page.getByRole('region', { name: 'Request inspector' });
    const tabs = inspector.getByRole('tablist');
    await expect(tabs).toBeVisible();
    const before = await inspector.evaluate(node => {
      const row = node.querySelector('[role=tablist]')!;
      node.scrollTop += row.getBoundingClientRect().top - node.getBoundingClientRect().top - 8;
      return node.scrollTop;
    });
    expect(before).toBeGreaterThan(50);
    for (const name of ['Request JSON', 'Context', 'Messages']) {
      const tab = tabs.getByRole('tab', { name, exact: true });
      await expect(tab).toBeInViewport({ ratio: 1 });
      await tab.tap();
      await expect(inspector.getByRole('tabpanel', { name, exact: true })).toBeVisible();
      const after = await inspector.evaluate(node => new Promise<number>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(node.scrollTop)))));
      expect(Math.abs(after - before), `scroll after switching to ${name}`).toBeLessThanOrEqual(1);
    }
  } finally { await browser.close(); }
});

test('keeps the message footer at the bottom when paging from the bottom', async ({ page }) => {
  const { chatId, write, state } = await setupScene(page);
  const turns = Array.from({ length: 27 }, (_, index) => ({
    user: `Crossing ${index + 1}`, assistant: 'The ferry drifts.', complete: true,
  }));
  await write(`/api/__test/transcripts/${chatId}`, { revision: (await state()).revision, turns }, 'PUT');
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector' });
  await inspector.getByRole('searchbox').fill('Crossing');
  const number = inspector.getByRole('textbox', { name: 'Message page' });
  const gap = () => inspector.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
  const bottom = () => inspector.evaluate(node => { node.scrollTop = node.scrollHeight; });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 640 });
    await expect(inspector.getByText('Messages 1–20 of 27')).toBeVisible();
    await bottom();
    await inspector.getByRole('button', { name: 'Next page' }).click();
    await expect(inspector.getByText('Messages 21–27 of 27')).toBeVisible();
    await inspector.evaluate(node => { node.scrollTop = 0; });
    expect(await gap()).toBeGreaterThan(20);
    await bottom();
    await inspector.getByRole('button', { name: 'Previous page' }).click();
    await expect(number).toHaveValue('1');
    await expect.poll(gap).toBeLessThanOrEqual(1);

    await number.fill('2');
    await number.press('Enter');
    await expect(number).toHaveValue('2');
    // Keep the focused selector visible while leaving the bottom before the page jump.
    await bottom();
    await inspector.evaluate(node => { node.scrollTop -= 20; });
    await number.fill('1');
    await number.press('Enter');
    await expect(inspector.getByText('Messages 1–20 of 27')).toBeVisible();
    expect(await gap()).toBeGreaterThan(1);
  }
});

test('rejects a late historical body and reads older requests without layout metadata', async ({ page }) => {
  const { chatId, state, write } = await setupScene(page);
  for (const text of ['First crossing.', 'Second crossing.']) {
    await write(`/api/chats/${chatId}/turns`, { revision: (await state()).revision, requestId: crypto.randomUUID(), text });
    await expect.poll(async () => (await state()).generations.every(attempt => attempt.status === 'succeeded')).toBe(true);
  }
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector' });
  const attempts: GenerationPage = await page.request.get(`/api/chats/${chatId}/generations`).then(response => response.json());
  const path = (index: number) => `**/generations/${attempts.items[index].id}/request`;
  const pending = page.waitForRequest(request => request.url().endsWith('/generations/' + attempts.items[0].id + '/request'));
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(path(0), async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  await page.route(path(1), async route => {
    const response = await route.fetch();
    const legacy: RequestPreview = await response.json();
    delete legacy.layout;
    delete legacy.lore;
    await route.fulfill({ json: legacy });
  });
  const source = inspector.getByRole('button', { name: 'Inspect request' });
  try {
    await source.click();
    await page.getByRole('dialog').getByRole('button', { name: /succeeded/ }).first().click();
    await pending;
    await expect(inspector.getByRole('status')).toContainText('Loading saved request');
    await source.click();
    await page.getByRole('dialog').getByRole('button', { name: /succeeded/ }).last().click();
    await inspector.getByRole('searchbox').fill('First crossing.');
    await expect(inspector.locator('.prompt-message')).toHaveCount(1);
  } finally { release(); }
  await inspector.getByRole('tab', { name: 'Context', exact: true }).click();
  await expect(inspector).toContainText('This request has no token breakdown by source.');
  await expect(inspector).toContainText('Lore metadata is unavailable');
  await inspector.getByRole('tab', { name: 'Request JSON' }).click();
  await expect(inspector.getByTestId('request-body')).toContainText('First crossing.');
  await expect(inspector.getByTestId('request-body')).not.toContainText('Second crossing.');
});

test('reads saved requests in Russian when the chat no longer has a Connection', async ({ page }) => {
  const { chatId, state, write, calls } = await setupScene(page);
  const input = 'Show me the way across.';
  await write(`/api/chats/${chatId}/turns`, { revision: (await state()).revision, requestId: crypto.randomUUID(), text: input });
  await expect.poll(async () => (await state()).generations[0]?.status).toBe('succeeded');
  const { revision, settings } = await state();
  await write(`/api/chats/${chatId}/selections`, { revision, settings: {
    title: settings.title, targetInputTokens: settings.targetInputTokens, characterId: settings.characterId,
    personaId: settings.personaId, promptId: settings.promptId, contextPresetId: settings.contextPresetId, connectionId: null,
  } }, 'PUT');
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await page.getByRole('button', { name: /О чате$/ }).click();
  await page.getByRole('button', { name: 'Инспектор запросов', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Инспектор запросов' });
  await expect(inspector.getByRole('status')).toContainText('Выберите подключение для просмотра входа.');
  await inspector.getByRole('button', { name: 'Просмотр запроса' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Ход 1, Ответ .* успешно$/ }).click();
  await inspector.getByRole('searchbox', { name: 'Найти текст или источник' }).fill(input);
  await expect(inspector.locator('.prompt-message')).toHaveCount(1);
  await inspector.getByRole('tab', { name: 'JSON запроса' }).click();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
    document.execCommand = () => false;
  });
  await inspector.getByRole('button', { name: 'Копировать JSON' }).click();
  const manual = inspector.getByRole('textbox', { name: 'Скопируйте выделенный JSON вручную.' });
  await expect(manual).toBeFocused();
  expect(JSON.parse(await manual.inputValue())).toEqual((await calls())[0].body);
  await inspector.getByRole('tab', { name: 'Сравнение' }).click();
  await expect(inspector.getByRole('meter')).toBeVisible();
  await inspector.getByRole('button', { name: 'Настройки чата' }).click();
  await expect(page.getByRole('region', { name: 'Настройки чата' })).toBeVisible();
  expect(await calls()).toHaveLength(1);
});

test('keeps the inspector readable across themes and available panel widths', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { setTheme, chatId, state, write } = await setupScene(page);
  const longTitle = 'Writing guidelines for conversations with the keeper of the northern crossing';
  const library = await page.request.get('/api/library').then(response => response.json());
  const prompt = await write('/api/library', { revision: library.revision, kind: 'prompts', data: {
    name: 'Ferry scene', blocks: [
      { id: 'style', kind: 'text', role: 'system', enabled: true, name: 'Prose', text: 'Write in present tense.' },
      { id: 'guide', kind: 'text', role: 'system', enabled: true, name: longTitle, text: 'Keep the ferry in sight.' },
      { id: 'history', kind: 'marker', role: 'user', enabled: true, name: 'History', marker: 'messages' },
    ],
  } });
  const { revision, settings } = await state();
  await write(`/api/chats/${chatId}/selections`, { revision, settings: {
    title: settings.title, targetInputTokens: settings.targetInputTokens, characterId: settings.characterId,
    personaId: settings.personaId, promptId: prompt.id, contextPresetId: settings.contextPresetId, connectionId: settings.connectionId,
  } }, 'PUT');
  for (let index = 0; index < 21; index++) {
    await write(`/api/chats/${chatId}/turns`, { revision: (await state()).revision, requestId: crypto.randomUUID(), text: `Can we cross the river before dusk? ${index + 1}` });
    await expect.poll(async () => (await state()).generations[0]?.status).toBe('succeeded');
  }
  for (const theme of themeSchema.options) {
    await setTheme(theme);
    await openChatTool(page, 'Request inspector');
    const inspector = page.getByRole('region', { name: 'Request inspector' });
    await inspector.getByRole('button', { name: 'Inspect request' }).click();
    await page.getByRole('dialog').getByRole('button', { name: /succeeded/ }).first().click();
    for (const width of [1440, 801, 800, 557, 556, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const source = inspector.getByRole('button', { name: 'Inspect request' });
      await expect(inspector.getByRole('meter')).toBeVisible();
      const overview = await inspector.locator('.inspector-overview').boundingBox();
      const dropdown = await source.boundingBox();
      expect(dropdown!.width).toBeCloseTo(overview!.width / 2, 0);
      if (overview!.width > 520) {
        const budget = await inspector.locator('.inspector-budget').boundingBox();
        expect(dropdown!.x + dropdown!.width).toBeCloseTo(budget!.x, 0);
      }
      await source.click();
      const picker = page.getByRole('dialog', { name: 'Choose a request' });
      await expect(picker.locator('button[aria-current=true]')).toContainText('Turn 21');
      await picker.getByRole('button', { name: 'Next page' }).click({ trial: true });
      expect(await picker.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
      if (width === 1440 || width === 390) await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-picker.png`) });
      await picker.getByRole('button', { name: 'Close', exact: true }).click();
      for (const name of ['Messages', 'Context', 'Request JSON', 'Compare']) {
        await inspector.getByRole('tab', { name, exact: true }).click();
        const panel = inspector.getByRole('tabpanel', { name, exact: true });
        await expect(panel).toBeVisible();
        if (name === 'Messages') {
          for (const label of ['Prose', longTitle]) {
            const title = panel.getByText(label, { exact: true });
            const role = panel.locator('summary').filter({ hasText: label }).getByText('system', { exact: true });
            const heading = await title.boundingBox();
            const tag = await role.boundingBox();
            expect(tag!.y).toBeLessThan(heading!.y + heading!.height);
            expect(tag!.x - heading!.x - heading!.width).toBeCloseTo(8, 0);
            if (width <= 390) {
              const faded = await title.evaluate(node => getComputedStyle(node).maskImage !== 'none');
              expect(faded).toBe(label === longTitle);
            }
          }
          const selector = panel.getByRole('textbox', { name: 'Message page' });
          await selector.click({ trial: true });
          const lastMessage = await panel.locator('.prompt-message').last().boundingBox();
          const range = panel.getByRole('status').filter({ hasText: /^Messages 1–20 of / });
          for (const control of [range, selector]) {
            expect((await control.boundingBox())!.y).toBeGreaterThanOrEqual(lastMessage!.y + lastMessage!.height);
          }
          if (width === 1440 || width === 390) await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-message-footer.png`) });
        }
        if (name === 'Compare') await expect(panel.getByText('+ Added text', { exact: true })).toBeVisible();
        expect(await inspector.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (width === 1440 || width === 390) {
          await inspector.evaluate(node => { node.scrollTop = 0; });
          await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-${name}.png`) });
        }
      }
    }
  }
});
