import { expect } from '@playwright/test';
import { test } from './isolated-app';
import { openChatTool, openSidebarPromptPeek } from './chat-tools';
import { setupScene } from './scene-fixture';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import type { RequestEstimate } from '../../src/shared/contracts';
import { defaultContextPreset } from '../../src/shared/context';
import { defaultPrompt, type LibrarySnapshot } from '../../src/shared/library';
import type { StorySnapshot } from '../../src/shared/transcript';

for (const width of [1280, 390]) test(`keeps pinned turn controls steady while the list loads at ${width}px`, async ({ page }) => {
  const { chatId, write, state } = await setupScene(page, 'The ferry returns.');
  const before = await state();
  await write(`/api/chats/${chatId}/turns/${before.turns[0].id}/pin`, { revision: before.revision, pinned: true }, 'PUT');
  await page.reload();
  await page.setViewportSize({ width, height: 740 });
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/chats/${chatId}/pins`, async route => { await gate; await route.continue(); });
  const dialog = page.getByRole('dialog', { name: 'Pinned turns' });
  const positions = () => Promise.all([dialog.boundingBox(), dialog.getByRole('searchbox').boundingBox(),
    dialog.getByRole('button', { name: 'Close Pinned turns' }).boundingBox()]);
  let initial;
  try {
    await openChatTool(page, 'Pinned turns');
    await expect(dialog.getByRole('status').filter({ hasText: 'Loading pinned turns' })).toBeVisible();
    initial = await positions();
  } finally { release(); }
  await expect(dialog.getByRole('article')).toContainText('The ferry returns.');
  await expect(dialog.getByRole('meter')).toBeVisible();
  expect(await positions()).toEqual(initial);
});

test('bounds pinned previews with repeated breaks and long wrapped text while keeping full replies searchable', async ({ page }, testInfo) => {
  const { chatId, write, state } = await setupScene(page);
  const breaks = '1' + '\n'.repeat(60) + '1';
  const wrapped = 'The boat crosses the river. '.repeat(20);
  await write(`/api/__test/transcripts/${chatId}`, { revision: (await state()).revision, turns: [
    { user: 'Across the water', assistant: breaks, complete: true },
    { user: wrapped, assistant: wrapped + 'Far shore', complete: true },
    { user: breaks, assistant: 'The lantern is lit.', complete: true },
  ] }, 'PUT');
  for (const turn of (await state()).turns) {
    await write(`/api/chats/${chatId}/turns/${turn.id}/pin`, { revision: (await state()).revision, pinned: true }, 'PUT');
  }
  await page.reload();
  await openChatTool(page, 'Pinned turns');
  const dialog = page.getByRole('dialog', { name: 'Pinned turns' });
  const rows = dialog.getByRole('article');
  await expect(rows).toHaveCount(3);
  await dialog.locator('summary').click();
  for (const width of [1584, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1584 ? 1168 : 844 });
    const heights = await rows.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    expect(Math.max(...heights), `Row heights at ${width}px: ${heights}`).toBeLessThan(190);
    await expect(rows.first()).toBeInViewport({ ratio: 1 });
    if (width === 1584) {
      await expect(rows.last()).toBeInViewport({ ratio: 1 });
      await expect(dialog.locator('.allocation-legend')).toBeInViewport({ ratio: 1 });
    }
    await dialog.screenshot({ path: testInfo.outputPath(`pin-previews-${width}.png`) });
  }
  await dialog.getByRole('searchbox').fill('Far shore');
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole('button', { name: 'Turn 2', exact: true })).toBeVisible();
});

test('manages and jumps to off-page pins with stable estimates and prompt warnings', async ({ page, browserApp }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const headers = { Origin: browserApp.url };
  const command = async (method: string, url: string, data: unknown) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const library = () => page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const connection = await command('POST', '/api/library', { revision: (await library()).revision, kind: 'connections',
    data: { name: 'Pin proof', endpoint, model: 'synthetic-roleplay', contextWindow: 20_000, maxOutputTokens: 100, customParameters: {} },
  });
  const savePrompt = async (name: string, state: 'enabled' | 'missing' | 'disabled') => command('POST', '/api/library', {
    revision: (await library()).revision, kind: 'prompts', data: { name, blocks: defaultPrompt.blocks
      .filter(block => block.kind === 'marker' && (block.marker === 'messages' || block.marker === 'pinned_messages' && state !== 'missing'))
      .map(block => ({ ...block, enabled: block.id === 'messages' || state === 'enabled' })) },
  });
  const enabled = await savePrompt('With Pinned messages', 'enabled');
  const missing = await savePrompt('Without Pinned messages', 'missing');
  await savePrompt('Disabled Pinned messages', 'disabled');
  const { id } = await command('POST', '/api/chats', { title: 'Pin proof story', targetInputTokens: 6000, connectionId: connection.id,
    promptId: enabled.id, characterId: null, personaId: null, contextPresetId: null,
  });
  const story = () => page.request.get(`/api/chats/${id}/story`).then(response => response.json() as Promise<StorySnapshot>);
  const archivedPhrase = 'A silver key lies under the stairs.';
  await command('PUT', `/api/__test/transcripts/${id}`, { revision: (await story()).revision, turns: Array.from({ length: 42 }, (_, index) => ({
    user: `Visit ${index + 1}`, assistant: index === 2 ? archivedPhrase : `Answer ${index + 1}`, complete: true,
  })) });
  const oldPage = await page.request.get(`/api/chats/${id}/story?limit=42`).then(response => response.json() as Promise<StorySnapshot>);
  const oldTurnId = oldPage.page.turns[2].id;
  const oldPinPath = `/api/chats/${id}/turns/${oldTurnId}/pin`;
  await command('PUT', oldPinPath, { revision: oldPage.revision, pinned: true });
  const fork = await command('POST', `/api/chats/${id}/branches`, { revision: (await story()).revision,
    through: oldPage.page.turns[1].id, name: 'Before the key', requestId: crypto.randomUUID() });
  await page.evaluate(chat => localStorage.setItem('roleplay-chat', chat), id);
  await page.reload();
  const turn = (ordinal: number) => page.getByRole('article', { name: `Turn ${ordinal}`, exact: true });
  await expect(turn(3)).toHaveCount(0);
  await turn(42).getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(turn(42).getByRole('button', { name: 'Unpin', exact: true })).toBeVisible();

  const manager = page.getByRole('dialog', { name: 'Pinned turns', exact: true });
  const open = () => openChatTool(page, 'Pinned turns');
  const search = manager.getByRole('searchbox', { name: 'Search pinned turns' });
  const older = manager.getByRole('article').filter({ hasText: archivedPhrase });
  const pinsButton = page.getByRole('button', { name: 'Pinned turns', exact: true });
  let listReads = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === `/api/chats/${id}/pins`) listReads++; });
  await pinsButton.press('Enter');
  await expect(manager.getByRole('heading', { name: 'Pinned turns' })).toBeFocused();
  await expect(manager.getByRole('article')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await pinsButton.press('Enter');
  await expect(manager.getByRole('article')).toHaveCount(2);
  expect(listReads).toBe(1);
  const current = await story();
  const estimate = await command('POST', `/api/chats/${id}/preview`, {
    revision: current.revision, detail: 'estimate', inspection: true, continuationTurnId: current.latestTurn?.id,
  }) as RequestEstimate;
  expect(estimate.allocations.pinned).toBeGreaterThan(0);
  await expect(manager.getByRole('meter')).toHaveAttribute('aria-valuenow', String(estimate.budget.inputTokens));
  const summary = manager.locator('summary');
  const legend = manager.locator('.allocation-legend');
  const total = manager.locator('header').getByText('2', { exact: true });
  await expect(summary).toContainText(`Pinned ${estimate.allocations.pinned}`);
  await expect(legend).toBeHidden();
  await summary.press('Enter');
  await expect(legend).toBeVisible();
  await expect(legend).toContainText('Pinned turns');
  await summary.press('Enter');
  await expect(legend).toBeHidden();
  await search.fill('SILVER KEY');
  await expect(manager.getByRole('article')).toHaveCount(1);
  await expect(total).toBeVisible();

  async function keepEstimateDuring(change: () => Promise<void>, pinned: boolean) {
    const meter = manager.getByRole('meter');
    const budget = manager.locator('.pinned-budget');
    const oldValue = await meter.getAttribute('aria-valuenow');
    const oldHeight = await budget.evaluate(node => node.getBoundingClientRect().height);
    let release = () => {};
    let requested = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(`**/api/chats/${id}/preview`, async route => {
      const response = await route.fetch();
      requested = true;
      await gate;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await change();
      await expect(older.getByRole('button', { name: pinned ? 'Unpin' : 'Pin', exact: true })).toBeVisible();
      await expect.poll(() => requested).toBe(true);
      await expect(meter).toHaveAttribute('aria-valuenow', oldValue ?? '', { timeout: 1000 });
      expect(await budget.evaluate(node => node.getBoundingClientRect().height)).toBe(oldHeight);
    } finally { release(); }
  }

  // Simulate the first mutation losing its revision race. Keep confirmed state
  // and retry the same desired change after the read reconciles.
  await page.route('**' + oldPinPath, async route => {
    await route.fulfill({ status: 409, json: { code: 'revision_conflict', message: 'This branch changed. Try the pin again.' } });
  }, { times: 1 });
  await older.getByRole('button', { name: 'Unpin', exact: true }).click();
  const failure = manager.getByRole('alert').filter({ hasText: 'This branch changed.' });
  await expect(failure).toBeVisible();
  await expect(older.getByRole('button', { name: 'Unpin', exact: true })).toBeVisible();
  await keepEstimateDuring(() => failure.getByRole('button', { name: 'Retry', exact: true }).click(), false);
  await expect(older.getByText('Unpinned', { exact: true })).toBeVisible();
  await expect(manager.locator('header').getByText('1', { exact: true })).toBeVisible();
  await expect.poll(async () => Number(await manager.getByRole('meter').getAttribute('aria-valuenow'))).toBeLessThan(estimate.budget.inputTokens);
  await expect(summary).not.toContainText(`Pinned ${estimate.allocations.pinned}`);
  await keepEstimateDuring(() => older.getByRole('button', { name: 'Pin', exact: true }).press('Enter'), true);
  await expect(manager.getByRole('meter')).toHaveAttribute('aria-valuenow', String(estimate.budget.inputTokens));
  await expect(summary).toContainText(`Pinned ${estimate.allocations.pinned}`);
  await expect(total).toBeVisible();
  await older.getByRole('button', { name: 'Turn 3', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(manager).toHaveCount(0);
  await expect(pinsButton).toBeFocused();
  // The jump lands near the older-page sentinel. Paging can prepend turns
  // without moving the pinned turn away from the top of the transcript.
  await expect(turn(1)).toBeAttached();
  await expect.poll(() => turn(3).evaluate(node => {
    const transcript = node.closest('.transcript');
    if (!transcript) throw new Error('Missing transcript');
    return Math.abs(node.getBoundingClientRect().top - transcript.getBoundingClientRect().top);
  })).toBeLessThanOrEqual(1);

  const warning = page.getByRole('dialog', { name: 'Prompt configuration warnings' });
  async function checkPinWarning() {
    await page.getByRole('button', { name: '1 warning', exact: true }).click();
    await expect(warning).toContainText('This branch has pinned turns, but the selected prompt has no enabled Pinned messages marker.');
    await page.keyboard.press('Escape');
  }
  await openChatTool(page, 'Chat settings');
  const prompt = page.getByRole('combobox', { name: 'Prompt preset' });
  async function choose(name: string) {
    await prompt.click();
    await page.getByRole('option', { name, exact: true }).click();
  }
  await choose('Disabled Pinned messages');
  await checkPinWarning();
  expect((await story()).settings.promptId).toBe(enabled.id);
  await choose('Without Pinned messages');
  await checkPinWarning();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await story()).settings.promptId).toBe(missing.id);
  await expect(page.getByRole('button', { name: 'Chat settings', exact: true })).toContainText('(1)');
  await page.getByRole('textbox', { name: 'Your next turn' }).fill('I return to the stairs.');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await page.getByRole('textbox', { name: 'Your next turn' }).clear();
  await open();
  await expect(older).toContainText('Omitted because the marker is unavailable');
  await expect(summary).toContainText('Pinned 0');
  await manager.getByRole('button', { name: 'Close Pinned turns' }).click();
  await openChatTool(page, 'Chat settings');
  await checkPinWarning();
  await choose('With Pinned messages');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(async () => (await story()).settings.promptId).toBe(enabled.id);

  for (const theme of themeSchema.options) {
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    await command('PUT', '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 801, 800, 593, 592, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await open();
      await expect(manager.getByRole('heading', { name: 'Pinned turns' })).toBeFocused();
      await expect(manager.getByRole('meter')).toBeVisible();
      await expect(older.getByText('Included in the pinned block', { exact: true })).toHaveCount(0);
      const title = older.getByRole('button', { name: 'Turn 3', exact: true });
      const action = older.getByRole('button', { name: 'Unpin', exact: true });
      await expect(action).toBeVisible();
      await expect(action.locator('svg')).toBeVisible();
      const [headingBox, actionBox] = await Promise.all([title.boundingBox(), action.boundingBox()]);
      if (!headingBox || !actionBox) throw new Error('Missing pin row controls');
      expect(Math.abs(headingBox.y + headingBox.height / 2 - actionBox.y - actionBox.height / 2)).toBeLessThan(1);
      expect(actionBox.x).toBeGreaterThan(headingBox.x);
      expect(await manager.evaluate(node => node.getBoundingClientRect().width <= innerWidth
        && node.querySelector('.branch-manager-results')!.scrollWidth <= node.querySelector('.branch-manager-results')!.clientWidth)).toBe(true);
      await expect(summary).toBeInViewport();
      await expect(older).toBeInViewport();
      if (width === 1280 || width === 390 || width === 320 || width === 592 || width === 593) {
        await manager.screenshot({ path: testInfo.outputPath(`pins-${theme}-${width}.png`) });
        await summary.click();
        await expect(legend).toBeVisible();
        await expect(search).toBeInViewport();
        await expect(older).toBeInViewport();
        expect(await manager.locator('footer').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (width === 1280 || width === 390) await manager.screenshot({ path: testInfo.outputPath(`budget-${theme}-${width}.png`) });
      }
      await page.keyboard.press('Escape');
      await expect(manager).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Pinned turns', exact: true })).not.toBeFocused();
    }
  }
  await open();
  await older.getByRole('button', { name: 'Unpin', exact: true }).click();
  await expect(older.getByText('Unpinned', { exact: true })).toBeVisible();
  await command('DELETE', `/api/chats/${id}/turns/${oldTurnId}`, { revision: (await story()).revision });
  await expect(older).toHaveCount(0);
  await expect(manager.getByRole('article')).toHaveCount(1);
  await manager.getByRole('button', { name: 'Close Pinned turns' }).click();
  await open();
  await expect(older).toHaveCount(0);
  await expect(manager.getByRole('article')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await openChatTool(page, 'Chat branches');
  await page.getByRole('button', { name: 'Before the key', exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('roleplay-chat'))).toBe(fork.id);
  await open();
  await expect(manager.getByText('No pinned turns in this branch.')).toBeVisible();
  const calls = await page.request.get('/__test/requests').then(response => response.json());
  expect(calls).toEqual([]);
});

for (const mode of ['target', 'cache'] as const) test(`an over-limit ${mode} request with pins prepares on Send without a Story panel`, async ({ page, browserApp }) => {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const headers = { Origin: browserApp.url };
  const command = async (method: string, url: string, data: unknown) => {
    const response = await page.request.fetch(url, { method, headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const libraryRevision = async () => (await page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>)).revision;
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  const connection = { name: 'Story model', endpoint, model: 'synthetic-roleplay', contextWindow: 20_000, maxOutputTokens: 100, customParameters: {} };
  const storyModel = await command('POST', '/api/library', { revision: await libraryRevision(), kind: 'connections', data: connection });
  const summaryModel = await command('POST', '/api/library', { revision: await libraryRevision(), kind: 'connections',
    data: { ...connection, name: 'Memory model', model: 'synthetic-summary' },
  });
  const context = await command('POST', '/api/library', { revision: await libraryRevision(), kind: 'contexts',
    data: { ...defaultContextPreset, name: 'Pinned context', batchSize: 2, minTail: 1, connectionId: summaryModel.id },
  });
  const prompt = await command('POST', '/api/library', { revision: await libraryRevision(), kind: 'prompts',
    data: { name: 'Managed pins', blocks: defaultPrompt.blocks.filter(block => block.kind === 'marker' && ['summary', 'pinned_messages', 'messages'].includes(block.marker)) },
  });
  const { id } = await command('POST', '/api/chats', { title: 'Managed pinned story', targetInputTokens: 400, memoryMode: mode,
    ...(mode === 'cache' && { cacheInputLimit: 400 }), connectionId: storyModel.id,
    promptId: prompt.id, contextPresetId: context.id, characterId: null, personaId: null,
  });
  const story = () => page.request.get(`/api/chats/${id}/story`).then(response => response.json() as Promise<StorySnapshot>);
  await command('PUT', `/api/__test/transcripts/${id}`, { revision: (await story()).revision, turns: [
    { user: 'The keeper searches the cellar. '.repeat(100), assistant: 'The door is still locked.', complete: true },
    { user: 'I look for the missing key. '.repeat(100), assistant: 'The stairs are lit.', complete: true },
    { user: 'I hand you a brass key.', assistant: 'I promise to return it.', complete: true },
  ] });
  const before = await story();
  await command('PUT', `/api/chats/${id}/turns/${before.page.turns[2].id}/pin`, { revision: before.revision, pinned: true });
  await page.evaluate(branch => localStorage.setItem('roleplay-chat', branch), id);
  await page.reload();
  await page.getByRole('textbox', { name: 'Your next turn' }).fill('I open the door.');
  await expect(page.locator('.story-meta dd.over-limit')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Conversation' }).getByRole('status')).toHaveCount(0);
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector' });
  await expect(inspector.getByRole('meter')).toHaveClass(/overflow/);
  if (mode === 'cache') {
    await expect(inspector.getByRole('meter')).toHaveAttribute('aria-valuetext', /Input limit/);
    await expect(inspector.getByRole('status').filter({ hasText: 'exceeds the Cache-first limit' })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Inspect memory', exact: true })).toBeVisible();
  } else {
    await expect(inspector.getByRole('button', { name: 'Pinned turns', exact: true })).toHaveCount(0);
  }
  await openSidebarPromptPeek(page);
  const peek = page.getByRole('dialog', { name: 'Prompt peek', exact: true });
  await expect(peek.locator('.allocation-legend')).toContainText('Pinned turns');
  await expect(peek.getByText('Pinned turns shows the dedicated block.', { exact: false })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();

  const calls = () => page.request.get('/__test/requests').then(response => response.json() as Promise<{ body: { model: string } }[]>);
  expect(await calls()).toEqual([]);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await story()).latestGeneration?.status).toBe('succeeded');
  expect((await calls()).map(call => call.body.model)).toEqual(['synthetic-summary', 'synthetic-roleplay']);
  expect((await story()).memory.archivedCount).toBe(2);
});
