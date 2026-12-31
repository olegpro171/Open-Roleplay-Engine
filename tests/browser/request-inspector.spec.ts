import { expect } from '@playwright/test';
import { defaultPrompt } from '../../src/shared/library';
import { themeSchema } from '../../src/shared/appearance';
import type { GenerationPage, RequestPreview } from '../../src/shared/contracts';
import { syntheticFailedReasoning } from '../support/mock-provider';
import { openChatTool, revealRequestJson } from './chat-tools';
import { test } from './isolated-app';
import { createCompactPrompt } from './compact-prompt';
import { setupScene } from './scene-fixture';

for (const theme of themeSchema.options) {
  test(`inspects failed and completed responses in the ${theme} theme`, async ({ page, context, browserApp }, testInfo) => {
    const { chatId, state, calls, setMode, setTheme, write } = await setupScene(page);
    await setTheme(theme);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: browserApp.url });
    const start = async (mode: string, retry = false) => {
      await setMode(mode);
      const { revision, generations } = await state();
      await write(`/api/chats/${chatId}/${retry ? 'retry' : 'turns'}`, {
        revision, requestId: crypto.randomUUID(), ...(!retry && { text: 'I lift the lantern.' }),
      });
      await expect.poll(async () => (await state()).generations).toMatchObject([
        { status: mode === 'normal' ? 'succeeded' : 'failed' }, ...generations,
      ]);
    };
    await start('http-json-error');
    await start('stream-error', true);
    await start('normal', true);
    await openChatTool(page, 'Request inspector');
    const inspector = page.getByRole('region', { name: 'Request inspector', exact: true });
    const source = inspector.getByRole('button', { name: 'Inspect request' });
    const choose = async (status: RegExp, index = 0) => {
      await source.click();
      await page.getByRole('dialog', { name: 'Choose a request' }).getByRole('button', { name: status }).nth(index).click();
    };
    const responseTab = inspector.getByRole('tab', { name: 'Response', exact: true });
    const response = inspector.getByRole('tabpanel', { name: 'Response', exact: true });
    const reasoningToggle = response.locator('summary').filter({ hasText: /^Reasoning$/ });
    const reasoning = response.locator('details > pre');
    const output = response.locator(':scope > pre');
    const outputTokens = response.locator('dl > div').filter({ has: page.getByText('Output tokens', { exact: true }) }).locator('dd');
    const reasoningReads: string[] = [];
    page.on('request', request => { if (request.url().endsWith('/reasoning')) reasoningReads.push(request.url()); });
    const streamAttempt = (await state()).generations[1].id;
    const reasoningPath = `**/requests/generation/${streamAttempt}/reasoning`;
    if (theme === 'dark') await page.route(reasoningPath, route => route.fulfill({ status: 503,
      json: { message: 'Synthetic reasoning read failure.' } }), { times: 1 });
    await expect(responseTab).toHaveCount(0);
    await choose(/failed$/);
    await expect(responseTab).toHaveAttribute('aria-selected', 'true');
    await expect(response.getByText('overloaded_error', { exact: true })).toBeVisible();
    await expect(response.getByText('Missing', { exact: true })).toBeVisible();
    await expect(response.getByRole('heading', { name: 'Partial model output' })).toBeVisible();
    await expect(output).toHaveText('The lantern');
    await expect(reasoningToggle).toBeVisible();
    await expect(reasoning).toBeHidden();
    await expect(outputTokens).toHaveText('17');
    expect(reasoningReads).toEqual([]);
    await reasoningToggle.press('Enter');
    if (theme === 'dark') {
      await expect(response.getByRole('alert')).toContainText('Synthetic reasoning read failure.');
      await expect(output).toHaveText('The lantern');
      await response.getByRole('button', { name: 'Retry', exact: true }).click();
    }
    await expect(reasoning).toBeVisible();
    expect(await reasoning.textContent()).toBe(syntheticFailedReasoning);
    expect(reasoningReads).toHaveLength(theme === 'dark' ? 2 : 1);
    await response.getByRole('button', { name: 'Copy debug details', exact: true }).click();
    const streamDebug = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
    expect(streamDebug).toMatchObject({ httpStatus: 200, providerCode: 'overloaded_error', streamDone: false, usage: { outputTokens: 17 } });
    expect(streamDebug).not.toHaveProperty('text');
    expect(streamDebug).not.toHaveProperty('reasoning');
    await response.getByRole('button', { name: 'Copy output', exact: true }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('The lantern ');
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await inspector.evaluate(node => { node.scrollTop = 0; });
      await expect(responseTab).toBeInViewport({ ratio: 1 });
      expect(await inspector.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      if (width !== 320) await page.screenshot({ path: testInfo.outputPath(`partial-response-${width}.png`) });
      await reasoning.locator('..').screenshot({ path: testInfo.outputPath(`reasoning-${width}.png`) });
    }
    await response.locator('dl').screenshot({ path: testInfo.outputPath('debug-details-320.png') });

    await choose(/failed$/, 1);
    await expect(response.getByText('429', { exact: true })).toBeVisible();
    await expect(response.getByText('insufficient_quota', { exact: true })).toBeVisible();
    await expect(response.getByText('No model output was saved for this attempt.')).toBeVisible();
    await expect(output).toHaveCount(0);
    await expect(reasoningToggle).toHaveCount(0);
    await response.getByRole('button', { name: 'Copy debug details', exact: true }).click();
    const debug = await page.evaluate(() => navigator.clipboard.readText());
    expect(JSON.parse(debug)).toMatchObject({ httpStatus: 429, providerCode: 'insufficient_quota' });
    expect(debug).not.toContain('upstream-secret');
    await inspector.getByRole('tab', { name: 'Request' }).click();
    await inspector.getByRole('button', { name: 'Copy request JSON', exact: true }).click();
    expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual((await calls())[0].body);
    await choose(/succeeded$/);
    await responseTab.click();
    await expect(output).toHaveText('The lantern flickers. 🕯');
    await expect(response.getByRole('heading', { name: 'Debug details' })).toHaveCount(0);
    await expect(response.getByRole('heading', { name: 'Response details' })).toBeVisible();
    await expect(outputTokens).toHaveText('17');
    await expect(response.getByText('200', { exact: true })).toBeVisible();
    await expect(response.getByText('stop', { exact: true })).toBeVisible();
    await expect(reasoningToggle).toHaveCount(0);
    expect(reasoningReads).toHaveLength(theme === 'dark' ? 2 : 1);
    expect(await calls()).toHaveLength(3);
  });
}

test('compares a saved guidance request with a story request and reads guidance reasoning on demand', async ({ page }) => {
  const { chatId, state, write, calls, setMode } = await setupScene(page);
  const chat = `/api/chats/${chatId}`;
  const { revision, settings } = await state();
  const promptId = await createCompactPrompt(page);
  await write(`${chat}/selections`, { revision, settings: {
    title: settings.title, targetInputTokens: settings.targetInputTokens, characterId: settings.characterId,
    personaId: settings.personaId, promptId, contextPresetId: settings.contextPresetId, connectionId: settings.connectionId,
  } }, 'PUT');
  await write(`${chat}/turns`, { revision: (await state()).revision, requestId: crypto.randomUUID(), text: 'I board the ferry.' });
  await expect.poll(async () => (await state()).generations[0]?.status).toBe('succeeded');
  const note = await page.request.get(`${chat}/author-note`).then(response => response.json());
  await write(`${chat}/author-note`, { revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true } }, 'PUT');
  await setMode('guidance-change');
  const saved = await state();
  await write(`${chat}/turns/${saved.turns[0].id}/guidance`, { revision: saved.revision, requestId: crypto.randomUUID(), text: 'The lantern dims.' });
  await expect.poll(async () => (await page.request.get(`${chat}/requests?page=1`)).json().then(history => history.items[0].resultStatus)).toBe('updated');
  const reads: string[] = [];
  page.on('request', request => { if (request.url().endsWith('/reasoning')) reads.push(request.url()); });
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector' });
  await inspector.getByRole('button', { name: 'Inspect request' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Automatic guidance.*Guide updated/ }).click();
  await inspector.getByRole('tab', { name: 'Response', exact: true }).click();
  const panel = inspector.getByRole('tabpanel', { name: 'Response', exact: true });
  await expect(panel.getByText('Guide updated', { exact: true })).toBeVisible();
  expect(reads).toEqual([]);
  await panel.getByText('Reasoning', { exact: true }).click();
  await expect(panel.locator('details > pre')).toHaveText('Reviewing the edit.');
  expect(reads).toHaveLength(1);
  await inspector.getByRole('tab', { name: 'Compare' }).click();
  await inspector.getByRole('button', { name: 'Compare with' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Reply.*succeeded/ }).click();
  await inspector.getByRole('checkbox', { name: 'Collapse unchanged' }).uncheck();
  await expect(inspector.getByLabel('Saved request', { exact: true })).toContainText('Infer a reusable writing preference');
  await expect(inspector.locator('.cm-merge-b .cm-content')).toContainText('I board the ferry.');
  expect(await calls()).toHaveLength(2);
});

test('updates the live request when another browser replaces or clears the draft', async ({ page, browser, browserApp }) => {
  const { calls } = await setupScene(page);
  const original = 'I raise the lantern.';
  const replacement = 'I ring the ferry bell.';
  await page.getByLabel('Your next turn').fill(original);
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector' });
  await inspector.getByRole('tab', { name: 'Request' }).click();
  const body = await revealRequestJson(page);
  await expect(body).toHaveValue(new RegExp(original));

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
        const request: RequestPreview['body'] = JSON.parse(await (await revealRequestJson(page)).inputValue());
        return request.messages.filter(message => message.role === 'user');
      }).toEqual([{ role: 'user', content: expected }]);
      await expect(body).not.toHaveValue(new RegExp(original));
    }
    await expect(body).not.toHaveValue(new RegExp(replacement));
    expect(await calls()).toHaveLength(0);
  } finally { await editor.close(); }
});

test('finds and copies messages in model order and compares the retained body with an unsent draft', async ({ page, context, browserApp }) => {
  const { chatId, write, state, calls } = await setupScene(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: browserApp.url });
  const library = await page.request.get('/api/library').then(response => response.json());
  const { settings, connection } = await state();
  await write(`/api/library/${settings.connectionId}`, {
    revision: library.revision, kind: 'connections',
    data: { ...connection, customParameters: { temperature: 0.7, chat_template_kwargs: { enable_thinking: false, tags: ['ferry', 'lantern'] } } },
  }, 'PUT');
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
  await tab('Request').click();
  await inspector.getByRole('button', { name: 'Copy request JSON' }).click();
  expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual(sent);

  await tab('Compare').click();
  const next = inspector.getByLabel('Next story request', { exact: true });
  const original = inspector.getByLabel('Saved request', { exact: true });
  await expect(inspector.getByRole('checkbox', { name: 'Collapse unchanged' })).toBeChecked();
  await inspector.getByRole('button', { name: 'Next difference' }).click();
  await expect(next).toContainText(draft);
  await expect(original).not.toContainText(draft);
  await expect(original).not.toContainText('The lantern flickers.');
  await inspector.getByRole('checkbox', { name: 'Collapse unchanged' }).uncheck();
  await tab('Request').click();
  const parameters = inspector.locator('dl[aria-labelledby="inspector-parameters-heading"]');
  await expect(parameters).toBeVisible();
  const { messages, ...effective } = sent;
  expect(await parameters.locator('dt').allTextContents()).toEqual(Object.keys(effective));
  expect((await parameters.locator('dd').allTextContents()).map(value => JSON.parse(value))).toEqual(Object.values(effective));
  expect(await inspector.locator('.inspector-endpoint').textContent()).toContain('/chat/completions');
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
    for (const name of ['Request', 'Context', 'Messages']) {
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
  const path = (index: number) => `**/requests/generation/${attempts.items[index].id}`;
  const pending = page.waitForRequest(request => request.url().endsWith('/requests/generation/' + attempts.items[0].id));
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(path(0), async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  await page.route(path(1), async route => {
    const response = await route.fetch();
    const { request: legacy }: { request: RequestPreview } = await response.json();
    delete legacy.layout;
    delete legacy.lore;
    await route.fulfill({ json: { request: legacy } });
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
  await inspector.getByRole('tab', { name: 'Request' }).click();
  const body = await revealRequestJson(page);
  await expect(body).toHaveValue(/First crossing\./);
  await expect(body).not.toHaveValue(/Second crossing\./);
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
  await inspector.getByRole('tab', { name: 'Запрос' }).click();
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
    document.execCommand = () => false;
  });
  await inspector.getByRole('button', { name: 'Копировать JSON запроса' }).click();
  const manual = inspector.getByRole('textbox', { name: 'Скопируйте выделенный JSON вручную.' });
  await expect(manual).toBeFocused();
  expect(JSON.parse(await manual.inputValue())).toEqual((await calls())[0].body);
  await inspector.getByRole('tab', { name: 'Ответ', exact: true }).click();
  const response = inspector.getByRole('tabpanel', { name: 'Ответ', exact: true });
  await expect(response.getByRole('heading', { name: 'Вывод модели' })).toBeVisible();
  await expect(response.locator('.inspector-response-text')).toHaveText('The lantern flickers. 🕯');
  await expect(response.getByRole('heading', { name: 'Данные ответа', exact: true })).toBeVisible();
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
      const narrow = overview!.width <= 520;
      expect(dropdown!.width).toBeCloseTo(narrow ? overview!.width : overview!.width / 2, 0);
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
      for (const name of ['Messages', 'Context', 'Request', 'Compare']) {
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
        if (name === 'Compare') {
          await expect(panel.getByText('+ Added text', { exact: true })).toBeVisible();
          const second = panel.getByRole('button', { name: 'Compare with', exact: true });
          expect((await second.boundingBox())!.width).toBeCloseTo(dropdown!.width, 0);
          const caption = second.locator('.select-label');
          expect(await caption.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        }
        expect(await inspector.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (width === 1440 || width === 390) {
          await inspector.evaluate(node => { node.scrollTop = 0; });
          await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-${name}.png`) });
        }
      }
    }
  }
});

test('shows the ChatGPT wire roles and parameters without contacting a model or requiring sign-in for previews', async ({ page }) => {
  const { chatId, state, write, calls } = await setupScene(page, 'The lantern is lit.');
  const library = await page.request.get('/api/library').then(result => result.json());
  const saved = await write('/api/library', { revision: library.revision, kind: 'connections', data: {
    name: 'Plan', chatgptAccountId: crypto.randomUUID(), endpoint: 'https://api.openai.com/v1', model: 'writer',
    contextWindow: 64_000, customParameters: { reasoning_effort: 'low' },
  } });
  const { revision, settings } = await state();
  await write(`/api/chats/${chatId}/selections`, { revision, settings: {
    title: settings.title, targetInputTokens: settings.targetInputTokens, characterId: settings.characterId,
    personaId: settings.personaId, promptId: settings.promptId, contextPresetId: settings.contextPresetId, connectionId: saved.id,
  } }, 'PUT');
  await page.reload();
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector', exact: true });
  await expect(inspector.getByText('Developer', { exact: true }).first()).toBeVisible();
  await inspector.getByRole('tab', { name: 'Request', exact: true }).click();
  await expect(inspector.getByText('https://api.openai.com/v1/responses', { exact: true })).toBeVisible();
  const body = JSON.parse(await (await revealRequestJson(page)).inputValue());
  expect(body).toEqual({ model: 'writer', stream: true, store: false, reasoning: { effort: 'low' },
    input: expect.arrayContaining([expect.objectContaining({ role: 'developer' }), { role: 'assistant', content: 'The lantern is lit.' }]) });
  expect(await calls()).toEqual([]);
});
