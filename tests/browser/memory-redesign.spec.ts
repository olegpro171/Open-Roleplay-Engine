import { navigateWorkspace } from './workspace-navigation';
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import type { ChatSnapshot, RequestEstimate } from '../../src/shared/contracts';
import { defaultContextPreset, type ContextJobDetails, type ContextPlan } from '../../src/shared/context';
import type { LibrarySnapshot } from '../../src/shared/library';
import type { StorySnapshot } from '../../src/shared/transcript';
import { createCompactPrompt } from './compact-prompt';
import { openChatTool, openNewChatSettings, openSidebarPromptPeek } from './chat-tools';
import { test } from './isolated-app';

async function inspectReview(page: Page, review: Locator, testInfo: TestInfo, url: string, cancelName = 'Cancel', screenshot = 'impact') {
  for (const theme of themeSchema.options) {
    const current = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const response = await page.request.put('/api/application/appearance', {
      headers: { Origin: url }, data: { revision: current.revision, settings: { ...current.settings, theme } },
    });
    expect(response.ok(), await response.text()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const cancel = review.getByRole('button', { name: cancelName, exact: true });
      await cancel.scrollIntoViewIfNeeded();
      await expect(cancel).toBeInViewport();
      expect(await review.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await review.screenshot({ path: testInfo.outputPath(`${screenshot}-${theme}-${width}.png`) });
    }
  }
}

async function memoryStory(page: Page, url: string, title: string, length: number) {
  const headers = { Origin: url };
  const read = async <T>(path: string): Promise<T> => {
    const response = await page.request.get(path);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const write = async <T>(method: string, path: string, data: unknown): Promise<T> => {
    const response = await page.request.fetch(path, { method, headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const promptId = await createCompactPrompt(page);
  const { endpoint } = await read<{ endpoint: string }>('/__test/endpoint');
  const library = () => read<LibrarySnapshot>('/api/library');
  const connection = await write<{ id: string }>('POST', '/api/library', {
    revision: (await library()).revision, kind: 'connections',
    data: { name: title, endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} },
  });
  const preset = await write<{ id: string }>('POST', '/api/library', {
    revision: (await library()).revision, kind: 'contexts',
    data: { ...defaultContextPreset, name: `${title} preset`, minTail: 2, batchSize: 2, promotionGroup: 2 },
  });
  const { id } = await write<{ id: string }>('POST', '/api/chats', {
    title, targetInputTokens: 200, memoryMode: 'target', connectionId: connection.id, contextPresetId: preset.id, promptId,
    characterId: null, personaId: null,
  });
  const path = `/api/chats/${id}`;
  const state = () => read<ChatSnapshot>(path);
  await write('PUT', `/api/__test/transcripts/${id}`, {
    revision: (await state()).revision,
    turns: Array.from({ length }, (_, index) => ({
      user: `Turn ${index + 1}. ${'Mira carries the silver key. '.repeat(8)}`,
      assistant: 'Leon waits beside the tower. '.repeat(12).trim(),
      complete: true,
    })),
  });
  await page.evaluate(chatId => localStorage.setItem('roleplay-chat', chatId), id);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  return { path, state, read, write, library, presetId: preset.id };
}

test('shows progress in Memory and hides the sidebar estimate during manual preparation', async ({ page, browserApp }, testInfo) => {
  const { path, state, read, write } = await memoryStory(page, browserApp.url, 'Live memory selection', 12);
  const plan = () => read<ContextPlan>(`${path}/context/plan`);
  const calls = () => read<unknown[]>('/__test/requests');
  const initial = await plan();
  await openChatTool(page, 'Inspect memory');
  const nextRequest = page.locator('.chat-details .sidebar-request');
  const sidebarEstimate = nextRequest.locator('dd');
  const memoryEstimate = page.getByText(/^Estimated input: [\d,]+ \/ 200$/);
  const format = (input: number) => input.toLocaleString('en');
  await expect(page.locator('.chat-details .sidebar-limit')).toHaveText('Input target200');
  await expect(sidebarEstimate).toHaveText(`≈ ${format(initial.inputTokens)} tokens`);
  await expect(memoryEstimate).toHaveText(`Estimated input: ${format(initial.inputTokens)} / 200`);

  await page.request.post('/__test/mode', { data: { mode: 'hold' } });
  await page.getByRole('button', { name: 'Prepare chat', exact: true }).click();
  await expect.poll(async () => (await calls()).length).toBe(1);
  await page.request.post('/__test/finish');
  await expect.poll(async () => (await calls()).length).toBe(2);
  const active = await state();
  const progress = await plan();
  expect(active.context.jobs[0].status).toBe('running');
  expect(active.context.archivedTurnIds).toEqual(active.turns.slice(0, 2).map(turn => turn.id));
  expect(progress.inputTokens).toBeLessThan(initial.inputTokens);
  expect(progress.inputTokens).toBeGreaterThan(progress.targetInputTokens);

  const toggle = page.getByRole('button', { name: /Chat details$/ });
  for (const theme of themeSchema.options) {
    const appearance = appearanceStatusSchema.parse(await read<unknown>('/api/application/appearance'));
    await write('PUT', '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(memoryEstimate).toBeVisible();
      await expect(memoryEstimate).toHaveText(`Estimated input: ${format(progress.inputTokens)} / 200`);
      if (width === 390) await toggle.click();
      await expect(sidebarEstimate).toBeVisible();
      await expect(sidebarEstimate).toHaveText('—');
      await expect(nextRequest.getByRole('meter')).toHaveCount(0);
      await nextRequest.screenshot({ path: testInfo.outputPath(`preparing-${theme}-${width}.png`) });
      if (width === 390) await toggle.click();
    }
  }

  await page.getByRole('button', { name: 'Stop preparation', exact: true }).click();
  await expect.poll(async () => (await state()).context.jobs[0].status).toBe('cancelled');
  expect((await state()).context.selected).toEqual(active.context.selected);
  await expect(memoryEstimate).toHaveText(`Estimated input: ${format(progress.inputTokens)} / 200`);
  await toggle.click();
  await expect(sidebarEstimate).toHaveText(`≈ ${format(progress.inputTokens)} tokens`);
  await expect(nextRequest.getByRole('meter')).toBeVisible();
  expect(await calls()).toHaveLength(2);
});

async function preparationStory(page: Page, url: string, trigger: 'manual' | 'post-reply') {
  // Exactly one batch is eligible when preparation starts in either workflow.
  const story = await memoryStory(page, url, 'Preparation budget', trigger === 'manual' ? 4 : 3);
  const { path, state, write } = story;
  const initial = await state();
  const { budget } = await write<RequestEstimate>('POST', `${path}/preview`, { revision: initial.revision, detail: 'estimate', inspection: true });
  const { title, connectionId, promptId, characterId, personaId, contextPresetId } = initial.settings;
  await write('PUT', `${path}/selections`, {
    revision: initial.revision,
    settings: { title, connectionId, promptId, characterId, personaId, contextPresetId,
      targetInputTokens: trigger === 'manual' ? budget.inputTokens - 1 : budget.inputTokens },
  });
  return { ...story, budget };
}

for (const trigger of ['manual', 'post-reply'] as const) for (const width of [1280, 390]) test(`sends a draft during ${trigger} preparation at ${width}px`, async ({ page, browserApp }, testInfo) => {
  await page.setViewportSize({ width, height: 844 });
  const { state, read, write } = await preparationStory(page, browserApp.url, trigger);
  const calls = () => read<unknown[]>('/__test/requests');
  const composer = page.getByLabel('Your next turn');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const preparation = page.locator('.memory-preparation-status');
  const reply = page.locator('.part.assistant').last();
  const caret = reply.getByLabel('Generating', { exact: true });
  await write('POST', '/__test/mode', { mode: 'hold' });
  if (trigger === 'manual') {
    await openChatTool(page, 'Inspect memory');
    await page.getByRole('button', { name: 'Prepare chat', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Stop preparation', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
    await expect(preparation).toContainText('Preparing memory…');
  } else {
    await composer.fill('Mira keeps watch.');
    await send.click();
    await expect(caret).toHaveCSS('animation-iteration-count', 'infinite');
    await expect(caret).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => (await calls()).length).toBe(1);
    await write('POST', '/__test/finish', {});
    await expect(preparation).toContainText('Preparing memory for the next turn…');
  }
  const callsBeforeSend = trigger === 'manual' ? 1 : 2;
  await expect.poll(async () => (await calls()).length).toBe(callsBeforeSend);
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
  const job = (await state()).context.jobs[0];
  const text = 'Mira raises the lantern.';
  await composer.fill(text);
  const inspect = async (stage: string) => {
    for (const theme of themeSchema.options) {
      const appearance = appearanceStatusSchema.parse(await read<unknown>('/api/application/appearance'));
      await write('PUT', '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(preparation).toBeInViewport({ ratio: 1 });
      await expect(composer).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ animations: 'disabled', path: testInfo.outputPath(`${stage}-${theme}-${width}.png`) });
    }
  };
  await expect(send).toBeEnabled();
  await inspect('draft');
  await openSidebarPromptPeek(page);
  const peek = page.getByRole('dialog', { name: 'Prompt peek' });
  const unsent = peek.locator('.prompt-message').filter({ hasText: 'Unsent input' });
  await expect(unsent).toBeVisible();
  await unsent.locator('summary').click();
  await expect(unsent.locator('.prose')).toHaveText(text);
  await page.keyboard.press('Escape');
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector', exact: true });
  await expect(inspector.locator('.prompt-message.draft .message-excerpt')).toHaveText(text);
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  if (width === 390) await send.click();
  else await composer.press('ControlOrMeta+Enter');
  await expect(preparation).toContainText('Preparing memory for the reply…');
  await expect(reply).toContainText('Preparing memory…');
  await expect(caret).toHaveCount(0);
  await expect(composer).toHaveValue('');
  await page.reload();
  await expect(preparation.getByRole('button', { name: 'Cancel reply' })).toBeEnabled();
  await expect(composer).toHaveValue('');
  await composer.fill('My following draft.');
  await expect(send).toBeDisabled();
  await inspect('pending');
  await openChatTool(page, 'Request inspector');
  await expect(inspector.locator('.prompt-message.history .message-excerpt').last()).toHaveText(text);
  await expect(inspector.locator('.prompt-message.draft')).toHaveCount(0);
  await expect(inspector).not.toContainText('My following draft.');
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  const pending = await state();
  expect(pending.context.jobs[0]).toMatchObject({ id: job.id, generationId: pending.generations[0].id, status: 'running' });
  expect(pending.turns.at(-1)).toMatchObject({ complete: false, user: { text } });
  expect(await calls()).toHaveLength(callsBeforeSend);
  if (width === 390) {
    await preparation.getByRole('button', { name: 'Cancel reply' }).click();
    await expect(preparation).toHaveCount(0);
    expect((await state()).generations[0].status).toBe('cancelled');
    expect(await calls()).toHaveLength(callsBeforeSend);
  } else {
    await write('POST', '/__test/mode', { mode: 'normal' });
    await write('POST', '/__test/finish', {});
    await expect(send).toBeEnabled();
    expect((await state()).turns.at(-1)).toMatchObject({ complete: true, user: { text } });
    expect(await calls()).toHaveLength(callsBeforeSend + 1);
  }
  await expect(composer).toHaveValue('My following draft.');
});

test('hides the next request estimate until post-reply preparation and counting finish', async ({ page, browserApp }) => {
  const { path, state, read, write, budget } = await preparationStory(page, browserApp.url, 'post-reply');
  const nextRequest = page.locator('.chat-details .sidebar-request');
  const estimate = nextRequest.locator('dd');
  const meter = nextRequest.getByRole('meter');
  await expect(meter).toHaveAttribute('aria-valuemax', String(budget.inputTokens));

  await write('POST', '/__test/mode', { mode: 'hold' });
  await page.getByLabel('Your next turn').fill('Mira keeps watch.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const calls = () => read<unknown[]>('/__test/requests');
  await expect.poll(async () => (await calls()).length).toBe(1);
  await write('POST', '/__test/finish', {});
  await expect.poll(async () => (await calls()).length).toBe(2);
  const preparation = page.locator('.memory-preparation-status');
  await expect(preparation).toContainText('Preparing memory for the next turn…');
  const active = await state();
  expect(active.generations[0].status).toBe('succeeded');
  expect(active.context.jobs[0]).toMatchObject({ automatic: true, status: 'running' });
  await expect(estimate).toHaveText('—');
  await expect(meter).toHaveCount(0);

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${path}/preview`, async route => {
    if (route.request().postDataJSON().continuationTurnId) await gate;
    await route.continue();
  });
  const refreshed = page.waitForResponse(response => response.url().endsWith(`${path}/preview`)
    && response.ok() && response.request().postDataJSON().continuationTurnId);
  try {
    await write('POST', '/__test/finish', {});
    await expect(preparation).toHaveCount(0);
    const finished = await state();
    expect(finished.context.jobs[0].status).toBe('succeeded');
    expect(finished.context.archivedTurnIds).toHaveLength(2);
    await expect(estimate).toHaveText('—');
    await expect(meter).toHaveCount(0);
  } finally { release(); }
  const { budget: final } = await (await refreshed).json() as RequestEstimate;
  await expect(estimate).toHaveText(`≈ ${final.inputTokens.toLocaleString('en')} tokens`);
  await expect(meter).toBeVisible();
  expect(await calls()).toHaveLength(2);
});

test('shows memory preparation in the pending response version and restores the saved reply on cancellation', async ({ page, browserApp }, testInfo) => {
  const { state, read, write } = await memoryStory(page, browserApp.url, 'Regeneration status', 8);
  const before = (await state()).turns[7];
  const turn = page.getByRole('article', { name: 'Turn 8', exact: true });
  const reply = turn.locator('.part.assistant');
  const version = turn.getByRole('textbox', { name: 'Response version', exact: true });
  const status = reply.getByRole('status');
  const cursor = reply.locator('[aria-label="Generating"]');
  const spinner = page.locator('.memory-preparation-status .preparation-spinner');
  await expect(reply).toContainText(before.assistant.text);
  await expect(version).toHaveValue('1');

  await write('POST', '/__test/mode', { mode: 'hold-first-token' });
  await turn.getByRole('button', { name: 'Next response', exact: true }).click();
  await expect(page.locator('.memory-preparation-status')).toContainText('Processing…');
  await expect(version).toHaveValue('2');
  await expect(status).toHaveText('Preparing memory…');
  await expect(reply).not.toContainText(before.assistant.text);
  expect((await state()).turns[7]).toEqual(before);

  for (const theme of themeSchema.options) {
    const appearance = appearanceStatusSchema.parse(await read<unknown>('/api/application/appearance'));
    await write('PUT', '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(status).toBeInViewport({ ratio: 1 });
      await expect(cursor).toHaveCount(0);
      await expect(spinner).toHaveCSS('animation-iteration-count', 'infinite');
      await expect(spinner).toBeInViewport({ ratio: 1 });
      await expect(turn.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`regeneration-${theme}-${width}.png`) });
    }
  }

  await turn.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(status).toHaveCount(0);
  await expect(spinner).toHaveCount(0);
  await expect(cursor).toHaveCount(0);
  await expect(reply).toContainText(before.assistant.text);
  await expect(version).toHaveValue('1');
  const after = await state();
  expect(after.turns[7]).toEqual(before);
  expect(after.generations[0]).toMatchObject({ kind: 'regeneration', status: 'cancelled', request: null });
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(1);
});

test('keeps suggestion preparation cancellable across retry and reload in Russian', async ({ page, browserApp }, testInfo) => {
  const { read, write, state } = await memoryStory(page, browserApp.url, 'Suggestion retry', 8);
  const before = await state();
  await page.setViewportSize({ width: 390, height: 844 });
  await write('POST', '/__test/mode', { mode: 429 });
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const progress = page.locator('.memory-preparation-status');
  await expect(progress.getByRole('status')).toHaveText(/^Preparing memory for a suggested turn…\s*Waiting to retry this step…$/);
  await expect(progress.getByRole('button', { name: 'Cancel suggestion' })).toBeInViewport({ ratio: 1 });
  await write('POST', '/__test/mode', { mode: 'hold-first-token' });
  await expect(progress).toContainText('Processing…');
  const attempts = await read<unknown[]>('/__test/requests');
  expect(attempts.length).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(progress.getByRole('status')).toHaveText(/^Подготовка памяти для варианта хода…\s*Обработка…$/);
  expect(await progress.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  const cancel = progress.getByRole('button', { name: 'Отменить генерацию' });
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await cancel.focus();
  await page.screenshot({ path: testInfo.outputPath('suggestion-preparation-ru.png') });
  await cancel.press('Enter');
  await expect(progress).toHaveCount(0);
  await expect(page.locator('#turn-input')).toBeFocused();
  const stopped = await state();
  expect(stopped.turns).toEqual(before.turns);
  expect(stopped.context.jobs[0].status).toBe('cancelled');
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(attempts.length);
});

test('Story tracks and stops regeneration outside the transcript window and reviews a preset change', async ({ page, browserApp }, testInfo) => {
  const title = 'Regeneration memory';
  const { path, state, read, write, library, presetId } = await memoryStory(page, browserApp.url, title, 170);
  const transcript = page.locator('.transcript');
  const latestTurn = page.getByRole('article', { name: 'Turn 170', exact: true });
  await expect(latestTurn).toBeAttached();
  for (const ordinal of [116, 76, 36]) {
    await transcript.evaluate(node => { node.scrollTop = 0; });
    await expect(transcript.locator('.turn').first()).toHaveAttribute('aria-label', `Turn ${ordinal}`);
  }
  await expect(latestTurn).toHaveCount(0);
  const before = await state();
  const latest = before.turns.at(-1)!;
  await page.request.post('/__test/mode', { data: { mode: 'hold-first-token' } });
  const { generationId } = await write<{ generationId: string }>('POST', `${path}/turns/${latest.id}/regenerate`, {
    revision: before.revision, requestId: crypto.randomUUID(),
  });
  const progress = page.locator('.memory-preparation-status');
  const calls = () => read<unknown[]>('/__test/requests');
  await expect(progress.getByRole('status')).toHaveText(/^Preparing memory for the reply…\s*Processing…$/);
  const composerGap = async () => {
    const notice = await progress.boundingBox(), input = await page.getByLabel('Your next turn').boundingBox();
    if (!notice || !input) throw new Error('Missing preparation strip or composer');
    return input.y - (notice.y + notice.height);
  };
  const gap = await composerGap();
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(48);
  await expect.poll(async () => (await calls()).length).toBe(1);
  const first = (await read<StorySnapshot>(`${path}/story`)).preparation;
  if (!first?.working) throw new Error('Missing regeneration preparation estimate');
  expect(first).toMatchObject({ generationId, status: 'running', completedSteps: 0 });
  const details = () => read<ContextJobDetails>(`/api/context/jobs/${first.id}`);
  const { steps: [firstStep] } = await details();
  expect(first.working.inputTokens).toBe(firstStep.inputBefore);
  expect(firstStep.inputBefore).toBeGreaterThan(200);

  await page.request.post('/__test/finish');
  await expect(progress).toContainText('Generating…');
  await page.request.post('/__test/finish');
  await expect.poll(async () => (await calls()).length).toBe(2);
  const second = (await read<StorySnapshot>(`${path}/story`)).preparation?.working;
  const { steps: [savedStep, nextStep] } = await details();
  expect(savedStep.status).toBe('saved');
  expect(second?.inputTokens).toBe(savedStep.inputAfter);
  expect(second?.inputTokens).toBe(nextStep.inputBefore);
  expect(second?.inputTokens).toBeLessThan(firstStep.inputBefore);
  expect(second?.targetInputTokens).toBe(200);
  await expect(progress).not.toContainText('Estimated input');
  await expect(latestTurn).toHaveCount(0);
  const cancel = progress.getByRole('button', { name: 'Cancel reply', exact: true });
  await expect(cancel).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('regeneration-preparation.png') });
  const storyRoute = '**/api/chats/*/story?*';
  await page.route(storyRoute, route => new URL(route.request().url()).searchParams.get('shift') === '-40'
    ? route.fulfill({ status: 503, json: { message: 'Synthetic history loading failure' } }) : route.continue());
  await transcript.evaluate(node => { node.scrollTop = 0; });
  await expect(page.getByRole('alert')).toContainText('Synthetic history loading failure');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  const loadOlder = transcript.getByRole('button', { name: 'Load older turns', exact: true });
  await loadOlder.click({ trial: true });
  await transcript.evaluate(node => { node.scrollTop = 300; });
  await expect.poll(composerGap).toBe(gap);
  const readingPosition = await transcript.evaluate(node => node.scrollTop);
  await page.unroute(storyRoute);
  await cancel.click();
  await expect(progress).toHaveCount(0);
  await expect.poll(() => transcript.evaluate(node => node.scrollTop)).toBe(readingPosition);
  await expect(page.getByRole('status').filter({ hasText: 'The selected response was kept' })).toHaveCount(0);
  await page.request.post('/__test/finish');
  const stopped = await state();
  expect(stopped.generations.find(generation => generation.id === generationId)?.status).toBe('cancelled');
  expect(stopped.turns.at(-1)?.assistant).toEqual(latest.assistant);
  expect(stopped.context.selected).toEqual(before.context.selected);
  expect(stopped.context.summaries).toHaveLength(1);
  expect(await calls()).toHaveLength(2);

  const summary = stopped.context.summaries[0];
  await openChatTool(page, 'Inspect memory');
  await expect(page.getByRole('button', { name: 'Save next summary', exact: true })).toBeEnabled();
  await expect(page.getByTestId('memory-status')).toContainText('Next batch available (turns 1–2)');
  const retained = page.locator(`[data-summary-id="${summary.id}"]`);
  const proposed = page.locator('.summary-span.preparing');
  await expect(retained).toHaveClass(/retained/);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const savedBox = await retained.boundingBox();
    const nextBox = await proposed.boundingBox();
    if (!savedBox || !nextBox) throw new Error('Missing the exact saved replacement and its next-step outline');
    expect(nextBox.x).toBeCloseTo(savedBox.x, 0);
    expect(nextBox.width).toBeCloseTo(savedBox.width, 0);
    expect(nextBox.y + nextBox.height / 2).toBeCloseTo(savedBox.y + savedBox.height / 2, 0);
  }
  const correction = 'The key was always copper, even before Leon arrived.';
  await write('PATCH', `${path}/context/summaries/${summary.id}`, {
    revision: stopped.revision, summaryRevision: summary.revision, text: correction,
  });
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await page.getByRole('button', { name: 'Edit memory preset', exact: true }).click();
  const batch = page.getByLabel('Turns per batch', { exact: true });
  await batch.fill('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Review memory changes', exact: true });
  await expect(review).toContainText(title);
  await expect(review).toContainText('1 summary will be discarded.');
  await expect(review).toContainText(correction);
  await inspectReview(page, review, testInfo, browserApp.url);
  await review.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(batch).toHaveValue('3');
  expect((await library()).contexts.find(item => item.id === presetId)?.batchSize).toBe(2);
  expect((await state()).context.summaries).toHaveLength(2);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await review.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect.poll(async () => (await library()).contexts.find(item => item.id === presetId)?.batchSize).toBe(3);
  expect((await state()).context.summaries).toEqual([]);
  expect(await calls()).toHaveLength(2);
});

test('keeps inactive summaries when Story deletes an unrelated latest turn', async ({ page, browserApp }) => {
  const { path, state, read, write } = await memoryStory(page, browserApp.url, 'Keep saved memory', 7);
  const prepare = async (mode: 'step' | 'prepare') => {
    const { jobId } = await write<{ jobId: string }>('POST', `${path}/context/prepare`, {
      revision: (await state()).revision, requestId: crypto.randomUUID(), mode,
    });
    await expect.poll(async () => (await state()).context.jobs.find(job => job.id === jobId)?.status).toBe('succeeded');
  };
  await prepare('step');
  await prepare('step');
  const prepared = await state();
  expect(prepared.context.selected).toHaveLength(2);
  const { title, connectionId, promptId, characterId, personaId, contextPresetId, lorebookId } = prepared.settings;
  await write('PUT', `${path}/selections`, {
    revision: prepared.revision,
    settings: { title, connectionId, promptId, characterId, personaId, contextPresetId, lorebookId, targetInputTokens: 20_000 },
  });
  await prepare('prepare');
  const before = await state();
  expect(before.context.selected).toEqual([]);
  expect(before.context.summaries).toEqual(prepared.context.summaries);
  await page.reload();

  const last = page.getByRole('article', { name: 'Turn 7', exact: true });
  await last.getByRole('button', { name: 'More turn actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete turn', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete turn 7?', exact: true }).getByRole('button', { name: 'Delete turn', exact: true }).click();
  await expect(last).toHaveCount(0);
  const after = await state();
  expect(after.turns).toEqual(before.turns.slice(0, -1));
  expect(after.context.summaries).toEqual(before.context.summaries);
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(2);
});

test('latest-turn deletion restores older turns and keeps the edited summary', async ({ page, browserApp }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { path, state, read, write } = await memoryStory(page, browserApp.url, 'Review turn deletion', 4);
  await write('POST', `${path}/context/prepare`, { revision: (await state()).revision, requestId: crypto.randomUUID(), mode: 'step' });
  await expect.poll(async () => (await state()).context.jobs[0]?.status).toBe('succeeded');
  const before = await state();
  const summary = before.context.summaries[0];
  const correction = 'Mira carried the brass lantern through the gate.';
  await write('PATCH', `${path}/context/summaries/${summary.id}`, {
    revision: before.revision, summaryRevision: summary.revision, text: correction,
  });
  const edited = await state();
  const turn = page.getByRole('article', { name: 'Turn 4', exact: true });
  const menuButton = turn.getByRole('button', { name: 'More turn actions', exact: true });
  const review = page.getByRole('dialog', { name: 'Delete turn 4?', exact: true });
  const openReview = async () => {
    await menuButton.press('Enter');
    await page.keyboard.press('End');
    await expect(page.getByRole('menuitem', { name: 'Delete turn', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(review).toHaveAccessibleDescription('The entire turn and its saved request records will be deleted.');
    await expect(review).not.toContainText('will return to verbatim history');
    await expect(review).not.toContainText('will be discarded');
    await expect(review).not.toContainText(correction);
  };
  await openReview();
  await review.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
  await expect(menuButton).toBeFocused();
  expect((await state()).turns).toHaveLength(4);
  expect((await state()).context.archivedTurnIds).toEqual(before.context.archivedTurnIds);
  await openReview();
  await inspectReview(page, review, testInfo, browserApp.url);
  await review.getByRole('button', { name: 'Delete turn', exact: true }).click();
  await expect(turn).toHaveCount(0);
  const after = await state();
  expect(after.turns).toEqual(edited.turns.slice(0, -1));
  expect(after.context.selected).toEqual([]);
  expect(after.context.archivedTurnIds).toEqual([]);
  expect(after.context.summaries).toEqual(edited.context.summaries);
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(1);

  await page.setViewportSize({ width: 1280, height: 844 });
  await openChatTool(page, 'Inspect memory');
  const retained = page.locator(`[data-summary-id="${summary.id}"]`);
  await expect(retained).toHaveAccessibleName(/retained, manually edited/i);
  await retained.click();
  await expect(page.getByRole('region', { name: 'Summary text' })).toHaveText(correction);
});

test('Send pauses for deletion review, survives reload, and resumes only after confirmation', async ({ page, browserApp }, testInfo) => {
  const { path, state, read, write } = await memoryStory(page, browserApp.url, 'Preparation deletion', 8);
  const before = await state();
  const calls = () => read<unknown[]>('/__test/requests');
  await page.request.post('/__test/mode', { data: { mode: 'hold-first-token' } });
  await write('POST', `${path}/turns/${before.turns.at(-1)?.id}/regenerate`, {
    revision: before.revision, requestId: crypto.randomUUID(),
  });
  await expect.poll(async () => (await calls()).length).toBe(1);
  await page.request.post('/__test/finish');
  await expect(page.locator('.memory-preparation-status')).toContainText('Generating…');
  await page.request.post('/__test/finish');
  await expect.poll(async () => (await calls()).length).toBe(2);
  await page.locator('.memory-preparation-status').getByRole('button', { name: 'Cancel reply', exact: true }).click();
  await expect(page.locator('.memory-preparation-status')).toHaveCount(0);
  await page.request.post('/__test/mode', { data: { mode: 'normal' } });

  const stopped = await state();
  const [summary] = stopped.context.summaries;
  const correction = 'Mira promised Ada the spare key.';
  await write('PATCH', `${path}/context/summaries/${summary.id}`, {
    revision: stopped.revision, summaryRevision: summary.revision, text: correction,
  });
  const edited = await state();
  await write('PATCH', `${path}/turns/${edited.turns[0].id}/user`, {
    revision: edited.revision, text: 'Mira kept the spare key for Ada. ' + 'Leon waits for news. '.repeat(30),
  });
  const { title, connectionId, promptId, characterId, personaId, contextPresetId, lorebookId } = edited.settings;
  await write('PUT', `${path}/selections`, { revision: (await state()).revision, settings: {
    title, connectionId, promptId, characterId, personaId, contextPresetId, lorebookId, targetInputTokens: 600,
  } });
  await page.reload();
  await page.getByLabel('Your next turn').fill('Leon asks for the key.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const progress = page.locator('.memory-preparation-status');
  const inspectMemory = progress.getByRole('button', { name: 'Inspect memory', exact: true });
  await expect(inspectMemory).toBeVisible();
  await expect(progress.getByRole('status')).toContainText('Preparation is waiting for deletion review.');
  expect(await calls()).toHaveLength(2);
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(inspectMemory).toBeInViewport({ ratio: 1 });
  await inspectReview(page, progress, testInfo, browserApp.url, 'Inspect memory', 'waiting');
  await inspectMemory.click();
  const review = page.getByRole('region', { name: 'Summary deletion preview', exact: true });
  await expect(review).toContainText(correction);
  await expect(page.locator(`[data-summary-id="${summary.id}"]`)).toHaveClass(/deleting/);
  await inspectReview(page, review, testInfo, browserApp.url, 'Decline and stop');
  await review.getByRole('button', { name: 'Decline and stop', exact: true }).click();
  const stoppedNotice = page.getByRole('status').filter({ hasText: 'Memory preparation stopped' });
  await expect(stoppedNotice).toContainText('The owning response was cancelled. Committed memory remains selected.');
  await expect(page.getByRole('dialog', { name: 'Warning' })).toHaveCount(0);
  await stoppedNotice.getByRole('button', { name: 'Dismiss' }).press('Enter');
  await expect(stoppedNotice).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Inspect memory', exact: true })).toBeFocused();
  await expect(review).toHaveCount(0);
  expect((await state()).context.summaries.map(node => node.id)).toContain(summary.id);
  expect((await state()).turns.at(-1)?.complete).toBe(false);
  expect(await calls()).toHaveLength(2);

  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  await page.getByRole('article').last().getByRole('button', { name: 'Regenerate', exact: true }).click();
  await inspectMemory.click();
  await review.getByRole('button', { name: 'Delete and continue', exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect.poll(async () => (await state()).turns.at(-1)?.complete).toBe(true);
  expect((await state()).context.summaries.some(node => node.id === summary.id)).toBe(false);
  expect((await calls()).length).toBeGreaterThan(3);
});

test('Prepare restores verbatim turns and shows the saved manual edit as retained', async ({ page, browserApp }, testInfo) => {
  const { path, state, read, write } = await memoryStory(page, browserApp.url, 'Keep the manual edit', 8);
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('button', { name: 'Save next summary', exact: true }).click();
  await expect.poll(async () => (await state()).context.selected.length).toBe(1);
  const before = await state();
  const [summary] = before.context.selected;
  const span = page.locator(`[data-summary-id="${summary.id}"]`);
  await span.click();
  await page.getByRole('button', { name: 'Edit summary', exact: true }).click();
  const correction = 'Mira promised Ada the spare key.';
  await page.getByRole('textbox', { name: 'Summary text', exact: true }).fill(correction);
  await page.getByRole('button', { name: 'Save summary edit', exact: true }).click();
  await expect(span).toHaveAccessibleName(/active, manually edited/);
  const activeFills = new Map<string, string>();
  async function inspectEditedSummary(status: 'active' | 'retained') {
    for (const theme of themeSchema.options) {
      const appearance = await read<{ revision: number; settings: Record<string, unknown> }>('/api/application/appearance');
      await write('PUT', '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(span.locator('svg')).toBeVisible();
        await expect(span).toHaveCSS('border-top-style', status === 'active' ? 'solid' : 'dashed');
        if (status === 'active') {
          activeFills.set(theme, await span.evaluate(node => getComputedStyle(node).backgroundColor));
        } else {
          expect(await span.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(activeFills.get(theme));
        }
        await page.locator('.memory-plot').screenshot({ path: testInfo.outputPath(`edited-${status}-${theme}-${width}.png`) });
        if (status === 'active') continue;
        await span.click();
        const inspection = page.locator('.summary-inspection');
        await expect(inspection.getByRole('status')).toContainText('Retained for inspection.');
        await expect(inspection.getByRole('region', { name: 'Summary text' })).toHaveText(correction);
        await expect(inspection).toContainText(/\d estimated text tokens/);
        await expect(span).toBeVisible();
        await inspection.screenshot({ path: testInfo.outputPath(`retained-summary-${theme}-${width}.png`) });
      }
    }
  }
  await inspectEditedSummary('active');
  const edited = await state();
  const { title, connectionId, promptId, characterId, personaId, contextPresetId, lorebookId } = edited.settings;
  await write('PUT', `${path}/selections`, { revision: edited.revision, settings: {
    title, connectionId, promptId, characterId, personaId, contextPresetId, lorebookId, targetInputTokens: 20_000,
  } });
  await page.reload();
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('button', { name: 'Prepare chat', exact: true }).click();
  await expect(span).toHaveAccessibleName(/retained, manually edited/i);
  expect((await state()).context.archivedTurnIds).toEqual([]);
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(1);

  await inspectEditedSummary('retained');
});

async function expectPreparationLayout(settings: Locator, labels: { preset: string; edit: string; target: string; save: string }, editPlacement?: 'beside' | 'below') {
  const [label, dropdown, edit, target, input, save] = await Promise.all([
    settings.getByText(labels.preset, { exact: true }).boundingBox(),
    settings.getByRole('combobox', { name: labels.preset, exact: true }).boundingBox(),
    settings.getByRole('button', { name: labels.edit, exact: true }).boundingBox(),
    settings.getByText(labels.target, { exact: true }).boundingBox(),
    settings.getByLabel(labels.target, { exact: true }).boundingBox(),
    settings.getByRole('button', { name: labels.save, exact: true }).boundingBox(),
  ]);
  if (!label || !dropdown || !edit || !target || !input || !save) throw new Error('Missing preparation settings controls');
  expect(label.y + label.height).toBeLessThan(dropdown.y);
  expect(Math.abs(label.x - dropdown.x)).toBeLessThan(2);
  const editBelow = edit.y >= dropdown.y + dropdown.height;
  if (editPlacement) expect(editBelow ? 'below' : 'beside').toBe(editPlacement);
  if (editBelow) {
    expect(Math.abs(edit.x - dropdown.x)).toBeLessThan(2);
  } else {
    expect(edit.x).toBeGreaterThan(dropdown.x + dropdown.width);
    expect(Math.abs(edit.y + edit.height - dropdown.y - dropdown.height)).toBeLessThan(2);
  }
  expect(input.y).toBeGreaterThan(Math.max(edit.y + edit.height, dropdown.y + dropdown.height));
  expect(Math.abs(target.x - dropdown.x)).toBeLessThan(2);
  const targetGap = input.x - (target.x + target.width);
  expect(targetGap).toBeGreaterThan(0);
  expect(targetGap).toBeLessThan(16);
  expect(Math.abs(target.y + target.height / 2 - input.y - input.height / 2)).toBeLessThan(2);
  expect(save.y).toBeGreaterThan(input.y + input.height);
  expect(Math.abs(save.x - dropdown.x)).toBeLessThan(2);
}

test('keeps the Memory view in place when switching summaries and localizes authority', async ({ page, browserApp }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 950 });
  const { state, write } = await memoryStory(page, browserApp.url, 'Memory inspection switch', 120);
  await openChatTool(page, 'Inspect memory');
  const countReads: string[] = [];
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/token-count')) countReads.push(request.url()); });
  const saveNext = page.getByRole('button', { name: 'Save next summary', exact: true });
  for (const count of [1, 2]) {
    await saveNext.click();
    await expect.poll(async () => (await state()).context.selected.length).toBe(count);
  }
  const coverage = page.getByRole('region', { name: 'Branch coverage' });
  const first = coverage.getByRole('button', { name: /^Turns 1–2/ });
  const second = coverage.getByRole('button', { name: /^Turns 3–4/ });
  await expect(first).toBeVisible();
  await expect(page.getByRole('region', { name: 'Summary layers' })).toBeVisible();
  await expect(second).toBeVisible();
  const selectedBranch = await state();
  const selectedText = selectedBranch.context.selected.map(ref => selectedBranch.context.summaries.find(node =>
    node.id === ref.id && node.revision === ref.revision)!.text);
  await expect(first).toContainText(selectedText[0].slice(0, 20));
  await expect(coverage).toContainText('5–120');
  await expect(page.getByRole('region', { name: 'Summary text', exact: true })).toHaveText(selectedText[0]);
  const authority = page.getByTestId('summary-authority');
  await expect(authority).toHaveText('Represented directly in the saved model input.');
  const tokenCount = page.getByText(/source turns?, [\d,]+ estimated text tokens/);
  await expect(tokenCount).toBeVisible();
  await page.getByRole('button', { name: 'Edit summary', exact: true }).click();
  const edit = page.getByRole('textbox', { name: 'Summary text', exact: true });
  const original = await edit.inputValue();
  await edit.fill('Unsaved edit in the first summary.');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(edit).toHaveValue('Unsaved edit in the first summary.');
  await page.getByRole('tab', { name: 'Preparation history' }).click();
  await expect(page.getByRole('button', { name: 'Save summary edit', exact: true })).toBeHidden();
  await page.getByRole('tab', { name: 'Preparation settings' }).click();
  await expect(page.getByRole('button', { name: 'Save summary edit', exact: true })).toBeHidden();
  await page.getByRole('tab', { name: 'Current memory' }).click();
  await expect(edit).toHaveValue('Unsaved edit in the first summary.');
  await page.setViewportSize({ width: 1280, height: 950 });
  await second.scrollIntoViewIfNeeded();
  const before = await page.locator('.memory-panel').evaluate(node => node.scrollTop);
  await second.click();
  const discard = page.getByRole('dialog', { name: 'Leave editor?' });
  await discard.getByRole('button', { name: 'Go back' }).click();
  await expect(edit).toHaveValue('Unsaved edit in the first summary.');
  await second.click();
  await discard.getByRole('button', { name: 'Leave editor' }).click();
  await expect(edit).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Summary text', exact: true })).toHaveText(selectedText[1]);
  expect(Math.abs(await page.locator('.memory-panel').evaluate(node => node.scrollTop) - before)).toBeLessThanOrEqual(2);
  await expect(tokenCount).toBeAttached();
  const timeline = page.getByLabel('Layered memory timeline', { exact: true });
  await timeline.getByRole('button').first().click();
  await expect(timeline.getByRole('button').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('region', { name: 'Summary text', exact: true })).toHaveText(original);
  await expect(tokenCount).toBeAttached();
  expect(new Set(countReads).size).toBe(2);
  expect(countReads).toHaveLength(2);
  let sourceReads = 0;
  await page.route('**/api/chats/*/turns/*/source?*', async route => {
    if (++sourceReads === 1) await route.fulfill({ status: 503, json: { message: 'Synthetic source read failure' } });
    else await route.continue();
  });
  await page.getByText('Source turns and dependencies', { exact: true }).click();
  expect(sourceReads).toBe(0);
  const firstSource = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^Turn 1 — current source text$/ }) });
  const source = firstSource.filter({ hasNot: page.locator('details') });
  await source.getByText('Turn 1 — current source text', { exact: true }).click();
  await expect(source.getByRole('alert')).toContainText('Synthetic source read failure');
  await source.getByRole('button', { name: 'Retry loading', exact: true }).click();
  await expect(source).toContainText('Mira carries the silver key.');
  await expect(source).toContainText('Leon waits beside the tower.');
  expect(sourceReads).toBe(2);
  await page.getByText('Source turns and dependencies', { exact: true }).click();

  for (const theme of themeSchema.options) {
    await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
    const response = await page.request.get('/api/application/appearance');
    const appearance = appearanceStatusSchema.parse(await response.json());
    await write('PUT', '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const settings = page.getByRole('group', { name: 'Preparation settings', exact: true });
    const save = settings.getByRole('button', { name: 'Save', exact: true });
    const inputTarget = settings.getByLabel('Input target', { exact: true });
    await expect(save).toBeDisabled();
    for (const width of [1280, 801, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.getByRole('tab', { name: 'Current memory', exact: true }).click();
      const close = page.getByRole('button', { name: 'Return to chat', exact: true });
      await expect(close).toBeInViewport();
      if (width <= 800) {
        const heading = page.getByRole('region', { name: 'Memory', exact: true }).getByRole('heading', { level: 1 });
        const textRight = await heading.evaluate(element => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect().right;
        });
        const bounds = await close.boundingBox();
        expect(textRight).toBeLessThanOrEqual(bounds?.x ?? 0);
      }
      const panel = page.getByRole('region', { name: 'Memory', exact: true });
      await panel.evaluate(node => { node.scrollTop = 0; });
      expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      if (width === 390) {
        const exitReader = page.getByRole('button', { name: /^Back to (coverage|timeline)$/ });
        if (await exitReader.isVisible()) await exitReader.click();
        const back = page.getByRole('button', { name: 'Back to coverage', exact: true });
        await second.click();
        await expect(page.getByRole('region', { name: 'Summary text', exact: true })).toHaveText(selectedText[1]);
        await back.click();
        await expect(second).toBeFocused();
        await expect(first).toBeVisible();
      }
      if (width === 1280 || width === 390) {
        await panel.evaluate(node => { node.scrollTop = 0; });
        await expect(panel.getByRole('heading', { level: 1 })).toBeInViewport();
        await page.screenshot({ path: testInfo.outputPath(`memory-overview-${theme}-${width}.png`) });
      }
      await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
      await settings.scrollIntoViewIfNeeded();
      await expectPreparationLayout(settings, { preset: 'Memory preset', edit: 'Edit memory preset', target: 'Input target', save: 'Save' },
        width === 1280 ? 'beside' : width === 320 ? 'below' : undefined);
      await expect(inputTarget).toBeInViewport();
      await expect(save).toBeInViewport();
      await settings.screenshot({ path: testInfo.outputPath(`memory-settings-${theme}-${width}.png`) });
      if (width === 1280 || width === 390) {
        await inputTarget.fill('201');
        await expect(save).toBeEnabled();
        await expect(settings.getByRole('button', { name: 'Edit memory preset', exact: true })).toBeDisabled();
        await settings.screenshot({ path: testInfo.outputPath(`memory-settings-unsaved-${theme}-${width}.png`) });
        await inputTarget.fill('200');
        await expect(save).toBeDisabled();
      }
    }
    await page.getByRole('tab', { name: 'Current memory', exact: true }).click();
    await page.setViewportSize({ width: 620, height: 844 });
    await expect(timeline.getByRole('img', { name: /^Turns 1–4/ })).toBeVisible();
    await expect(timeline.getByRole('button').first()).toHaveCSS('border-top-width', '1px');
    await expect(timeline.getByRole('button').last()).toHaveCSS('border-top-width', '1px');
    await timeline.screenshot({ path: testInfo.outputPath(`summary-timeline-${theme}-620.png`) });

    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      if (width === 390) {
        await expect(timeline.locator('.summary-band')).toHaveCount(1);
        await expect(timeline.getByRole('button')).toHaveCount(2);
        const zoom = page.getByRole('checkbox', { name: 'Zoom timeline', exact: true });
        await zoom.check();
        await expect(timeline.getByRole('button').first()).toHaveText('1–2');
        await zoom.uncheck();
        await expect(timeline.locator('.summary-band')).toHaveCount(1);
      } else {
        await expect(timeline.getByRole('button').first()).toHaveCSS('border-top-width', '1px');
      }
      await timeline.getByRole('button').first().click();
      await page.getByRole('button', { name: 'Edit summary', exact: true }).click();
      expect((await edit.boundingBox())?.height).toBeGreaterThanOrEqual(300);
      await page.locator('.summary-edit-form').screenshot({ path: testInfo.outputPath(`summary-editor-${theme}-${width}.png`) });
      await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
      const clear = page.locator('details.restore-memory');
      await clear.locator('summary').click();
      const deleteMemory = clear.getByRole('button', { name: 'Clear memory', exact: true });
      await page.mouse.move(0, 0);
      const background = await deleteMemory.evaluate(button => {
        const probe = document.createElement('span');
        probe.style.backgroundColor = 'var(--danger-button)';
        button.append(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      });
      await expect(deleteMemory).toHaveCSS('background-color', background);
      await deleteMemory.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('button', { name: 'Clear memory', exact: true })).toHaveCSS('background-color', background);
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
      await clear.locator('summary').click();
    }
  }
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
  await page.getByRole('option', { name: 'Русский', exact: true }).click();
  await navigateWorkspace(page, 'История');
  await page.getByRole('button', { name: /О чате$/ }).click();
  await page.getByRole('button', { name: 'Просмотр памяти', exact: true }).click();
  await page.getByRole('tab', { name: 'Настройки подготовки', exact: true }).click();
  const settings = page.getByRole('group', { name: 'Настройки подготовки', exact: true });
  const save = settings.getByRole('button', { name: 'Сохранить', exact: true });
  await page.setViewportSize({ width: 320, height: 844 });
  await expect(save).toBeDisabled();
  await expectPreparationLayout(settings, {
    preset: 'Пресет памяти', edit: 'Изменить пресет', target: 'Целевой размер входа', save: 'Сохранить',
  }, 'below');
  await settings.screenshot({ path: testInfo.outputPath('russian-memory-settings-320.png') });
  await page.getByRole('tab', { name: 'Текущая память', exact: true }).click();
  await page.locator('.memory-coverage-list').getByRole('button').first().click();
  await expect(authority).toHaveText('Входит напрямую в сохранённый вход модели.');
});

function cacheLayouts(page: Page, testInfo: TestInfo, { read, write }: Awaited<ReturnType<typeof memoryStory>>) {
  return async (panel: Locator, prefix: string, widths = [1280, 390]) => {
    for (const theme of themeSchema.options) {
      const appearance = appearanceStatusSchema.parse(await read('/api/application/appearance'));
      await write('PUT', '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        await panel.screenshot({ path: testInfo.outputPath(`${prefix}-${theme}-${width}.png`), animations: 'disabled' });
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  };
}

test('Cache-first compares preparation costs, preserves a warm selection and retains its forecast after changing limits', async ({ page, browserApp }, testInfo) => {
  test.setTimeout(60_000);
  const story = await memoryStory(page, browserApp.url, 'Cache forecast', 6);
  const { path, state, read, write, library } = story;
  const capture = cacheLayouts(page, testInfo, story);
  const mode = page.getByRole('radio', { name: 'Cache-first', exact: true });
  const toggle = page.getByRole('checkbox', { name: 'Set a lower input limit' });
  const ceiling = page.getByRole('textbox', { name: 'Input limit (tokens)' });
  await openChatTool(page, 'Chat settings');
  await mode.check();
  await toggle.check();
  const box = await toggle.boundingBox();
  expect(box?.height).toEqual(box?.width);
  await ceiling.fill('0');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(ceiling).toBeFocused();
  await expect(ceiling).toHaveValue('0');
  await ceiling.fill('100000');
  await expect(ceiling).toHaveAccessibleDescription(/already limits input to 99,000/);
  await ceiling.fill('8000');
  await expect(ceiling).toHaveAccessibleDescription(/room for 99,000/);
  await capture(page.locator('.chat-settings-panel .memory-settings-fields'), 'cache-mode');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await openChatTool(page, 'Inspect memory');
  const memory = page.getByRole('region', { name: 'Memory', exact: true });
  const panel = page.getByRole('region', { name: 'Cache-first forecast' });
  await expect(memory.getByRole('meter')).toHaveAttribute('aria-valuemax', '8000');
  await expect(memory.getByRole('meter')).toHaveAttribute('aria-valuetext', /Input limit/);
  await expect(panel).toContainText('Pricing is incomplete');
  await expect(panel.getByRole('button', { name: 'Set chat pricing for “Cache forecast”' })).toBeVisible();
  await capture(panel, 'cache-missing');
  const initial = await state();
  expect(initial.settings).toMatchObject({ memoryMode: 'cache', cacheInputLimit: 8000, targetInputTokens: 200 });
  if (!initial.connection) throw new Error('Missing story connection');
  const { model, endpoint } = initial.connection;
  // Deliberately expensive output makes even the smallest optional summary unprofitable.
  await write('PUT', `/api/library/${initial.settings.connectionId}`, { revision: (await library()).revision, kind: 'connections',
    data: { ...initial.connection, pricing: { model, endpoint, input: 2, cached: 0.2, output: 100_000, minimum: 128, block: 64 } } });
  await expect(panel).toContainText('No change to memory');
  await expect(panel.getByRole('button')).toHaveCount(0);
  await expect(memory.getByRole('button', { name: 'Save next summary' })).toHaveAccessibleDescription(/may cost extra/);
  const candidates = panel.getByRole('listitem');
  await expect(candidates).toHaveCount(0);
  await panel.getByText('Compare costs').press('Enter');
  await expect(candidates).toHaveCount(3);
  await expect(candidates.first()).toContainText('Recommended');
  await expect(candidates.first().getByText('Total with low reuse')).toBeHidden();
  await expect(candidates.first().locator('summary')).toContainText(/This request\$0\.00/);
  await expect(candidates.nth(1).locator('summary')).toContainText(/This request\$[1-9]/);
  await capture(panel, 'cache-forecast');
  await candidates.first().locator('summary').press('Enter');
  await expect(candidates.first().getByText('Total with low reuse').locator('..').getByRole('definition')).toHaveText(/^\$/);
  await expect(candidates.first().getByText('Total with high reuse').locator('..').getByRole('definition')).toHaveText(/^\$/);
  await expect(candidates.nth(1)).toContainText('1 summary');
  await expect(panel).toContainText('Preparing summaries on the story Connection');
  await expect(panel.getByText('Cache block size (tokens)').locator('..').getByRole('definition')).toHaveText('64');
  await expect(panel.getByText('Cache reports', { exact: true }).locator('..').getByRole('definition')).toHaveText('0');
  const cachedMemory = (index: number) => candidates.nth(index).getByText('Cached memory input tokens').locator('..').getByRole('definition');
  await candidates.nth(1).locator('summary').click();
  await expect(cachedMemory(1)).toHaveText('0');
  await candidates.nth(2).locator('summary').click();
  await expect(cachedMemory(2)).toHaveText(/^[1-9]/);
  const { cacheForecast } = await read<ContextPlan>(`${path}/context/plan`);
  expect(cacheForecast?.candidates[0]).toMatchObject({ paid: 0, matchingTokens: 0, cachedTokens: 0 });
  expect(cacheForecast?.candidates[0].lowReuseCost).toBeGreaterThan(cacheForecast!.candidates[0].highReuseCost!);
  expect(cacheForecast?.candidates[1].memoryCost).toBeGreaterThan(0);
  await capture(candidates.last(), 'cache-option', [1280, 537, 536, 390]);
  await expect(memory.getByRole('button', { name: 'Save next summary' })).toBeEnabled();
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(0);
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  browserApp.setUsageDetails({ prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 64 } });
  await page.getByLabel('Your next turn').fill('Mira watches the moon.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await state()).generations[0]?.status).toBe('succeeded');
  await openChatTool(page, 'Inspect memory');
  await expect(panel.getByText('Estimated cached tokens').locator('..').getByRole('definition')).toHaveText(/^[1-9]/);
  await expect(panel.getByText('Confidence in reuse')).toBeHidden();
  await capture(memory.locator('.memory-overview'), 'cache-warm');
  await panel.getByText('Compare costs').click();
  const prefix = panel.getByText('Matching prefix (tokens)').filter({ visible: true }).locator('..').getByRole('definition');
  await expect(prefix).toHaveText(/^[1-9]/);
  await expect(panel.getByText('Confidence in reuse').locator('..').getByRole('definition')).toHaveText('Low');
  await expect(panel.getByText('Expected reuse of eligible tokens').locator('..').getByRole('definition')).toHaveText('90%');
  await memory.getByRole('tab', { name: 'Preparation settings' }).click();
  await expect(mode).toBeChecked();
  await expect(ceiling).toHaveValue('8000');
  await toggle.uncheck();
  await memory.getByRole('button', { name: 'Save', exact: true }).click();
  await memory.getByRole('tab', { name: 'Current memory' }).click();
  await expect(memory.getByRole('meter')).toHaveAttribute('aria-valuemax', '99000');
  expect((await state()).settings.cacheInputLimit).toBeUndefined();
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector', exact: true });
  await inspector.getByRole('tab', { name: 'Context', exact: true }).click();
  await expect(panel).toBeVisible();
  await inspector.getByRole('button', { name: 'Inspect request' }).click();
  await page.getByRole('dialog', { name: 'Choose a request' }).getByRole('button', { name: /^Turn 7, Reply.*succeeded$/ }).click();
  await expect(inspector.getByRole('meter')).toHaveAttribute('aria-valuemax', '8000');
  await expect(inspector.getByRole('meter')).toHaveAttribute('aria-valuetext', /Input limit/);
  await expect(panel.getByText('Reported cached tokens').locator('..').getByRole('definition')).toHaveText('0');
  await expect(panel.getByText('Tokens written to cache').locator('..').getByRole('definition')).toHaveText('64');
  await capture(panel, 'cache-history');
  await panel.getByText('Compare costs').click();
  await expect(prefix).toHaveText('0');
  const after = await state();
  expect(after.context.selected).toEqual(initial.context.selected);
  expect(after.generations[0].request?.cacheForecast?.chosen).toBe(0);
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await page.getByRole('button', { name: 'Просмотр памяти', exact: true }).click();
  const localized = page.getByRole('region', { name: 'Прогноз для режима «Приоритет кэша»' });
  await localized.getByText('Сравнить затраты').click();
  await expect(localized.getByRole('listitem').nth(1).locator('summary')).toContainText(/Этот запрос.*\$/);
  await localized.getByRole('listitem').nth(2).locator('summary').click();
  await expect(localized.getByRole('listitem').nth(2)).toContainText('Итог при высокой доле из кэша');
  await page.setViewportSize({ width: 390, height: 900 });
  const last = localized.getByRole('listitem').last();
  await last.scrollIntoViewIfNeeded();
  expect(await last.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await last.screenshot({ path: testInfo.outputPath('cache-option-ru-390.png'), animations: 'disabled' });
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(1);
});

test('Cache-first identifies missing prices and returns to memory after editing each Connection', async ({ page, browserApp }, testInfo) => {
  const { state, write, read, library, presetId } = await memoryStory(page, browserApp.url, 'Night train', 6);
  const before = await state();
  const separate = await write<{ id: string }>('POST', '/api/library', { revision: (await library()).revision, kind: 'connections',
    data: { ...before.connection, name: 'Train memories', model: 'summary-model' } });
  await write('PUT', `/api/library/${presetId}`, { revision: (await library()).revision, kind: 'contexts',
    data: { ...defaultContextPreset, name: 'Train preset', connectionId: separate.id, minTail: 2, batchSize: 2, promotionGroup: 2 } });
  await page.reload();
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings' }).click();
  const mode = page.getByRole('radio', { name: 'Cache-first', exact: true });
  await mode.check();
  const preset = page.getByRole('combobox', { name: 'Memory preset' });
  await preset.click();
  await page.getByRole('option').first().click();
  await expect(mode).toHaveAccessibleDescription(/until you select a memory preset/);
  await expect(page.getByLabel('Input target', { exact: true })).toHaveValue('200');
  await preset.click();
  await page.getByRole('option', { name: 'Train preset' }).click();
  await expect(page.getByLabel('Input target', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('tabpanel', { name: 'Preparation settings' })).toContainText('“Night train” and “Train memories”');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(save).toBeDisabled();
  await page.getByRole('tab', { name: 'Current memory' }).click();
  const panel = page.getByRole('region', { name: 'Cache-first forecast' });
  const storyPrice = panel.getByRole('button', { name: /Set chat pricing.*Night train/ });
  const memoryPrice = panel.getByRole('button', { name: /Set summary pricing.*Train memories/ });
  await expect(storyPrice).toBeVisible();
  await expect(memoryPrice).toBeVisible();
  await storyPrice.click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(storyPrice).toBeVisible();
  for (const [button, name, width] of [[storyPrice, 'Night train', 1280], [memoryPrice, 'Train memories', 390]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await button.press('Enter');
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name);
    const summary = page.locator('summary').filter({ has: page.getByText('Pricing', { exact: true }) });
    await expect(summary).toBeFocused();
    await expect(summary).toBeInViewport();
    await expect(page.getByLabel('Regular input', { exact: true })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`direct-pricing-${width}.png`) });
    await page.getByLabel('Regular input', { exact: true }).fill('2');
    await page.getByLabel('Cached input', { exact: true }).fill('0');
    if (button === memoryPrice) {
      await page.reload();
      await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name);
      await expect(page.getByLabel('Regular input', { exact: true })).toBeInViewport();
      await expect(page.getByLabel('Cached input', { exact: true })).toHaveValue('0');
      expect((await library()).connections.find(item => item.name === name)?.pricing).toBeUndefined();
    }
    await page.getByLabel('Output', { exact: true }).fill('8');
    await save.click();
    await expect(panel).toBeVisible();
    await expect(button).toHaveCount(0);
    expect((await library()).connections.find(item => item.name === name)?.pricing).toMatchObject({ input: 2, cached: 0, output: 8 });
  }
  await expect(panel.getByText('Compare costs')).toBeVisible();
  expect((await state()).context.selected).toEqual(before.context.selected);
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(0);
});

test('Cache-first previews a paid batch with a cheaper memory Connection and sends the prepared story', async ({ page, browserApp }, testInfo) => {
  const fixture = await memoryStory(page, browserApp.url, 'Priced batches', 6);
  const { state, write, read, library, presetId } = fixture;
  const capture = cacheLayouts(page, testInfo, fixture);
  const initial = await state();
  const story = initial.connection!;
  const { endpoint, model } = story;
  await write('PUT', `/api/library/${initial.settings.connectionId}`, { revision: (await library()).revision, kind: 'connections',
    data: { ...story, pricing: { model, endpoint, input: 2, cached: 0.2, output: 8 } } });
  const memory = await write<{ id: string }>('POST', '/api/library', { revision: (await library()).revision, kind: 'connections',
    data: { ...story, name: 'Inexpensive memory', model: 'summarizer',
      pricing: { model: 'summarizer', endpoint, input: 0.01, cached: 0, output: 0.01 } } });
  await write('PUT', `/api/library/${presetId}`, { revision: (await library()).revision, kind: 'contexts',
    data: { ...defaultContextPreset, connectionId: memory.id, minTail: 2, batchSize: 2, promotionGroup: 2 } });
  await page.reload();
  await openChatTool(page, 'Chat settings');
  await page.getByRole('radio', { name: 'Cache-first', exact: true }).check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await openChatTool(page, 'Inspect memory');
  const panel = page.getByRole('region', { name: 'Cache-first forecast' });
  await expect(panel).toContainText('use 2 summaries');
  await expect(panel.getByText(/Preparation could pay/)).toBeHidden();
  await expect(panel).toContainText('2 model requests');
  await expect(panel.getByText('Estimated preparation cost').filter({ visible: true }).locator('..').getByRole('definition')).toHaveText(/^\$0\.0/);
  await expect(page.getByRole('button', { name: 'Prepare chat', exact: true })).toBeEnabled();
  await capture(panel, 'cache-prepare');
  await panel.getByText('Compare costs').click();
  await expect(panel.getByText(/Preparation could pay for itself on this request/)).toBeVisible();
  await expect(panel.getByRole('listitem').nth(2).locator('summary')).toContainText(/Recommended.*This request\$/);
  await panel.getByRole('listitem').nth(2).locator('summary').click();
  await expect(panel).not.toContainText('Preparing summaries on the story Connection');
  await expect(panel.getByRole('listitem').nth(2).getByText('Cached memory input tokens').locator('..').getByRole('definition')).toHaveText(/^[1-9]/);
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(0);
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  await page.getByLabel('Your next turn').fill('Mira closes the gate.');
  await openSidebarPromptPeek(page);
  const peek = page.getByRole('dialog', { name: 'Prompt peek' });
  await expect(peek.getByRole('region', { name: 'Assembled prompt' })).toContainText('Unsent');
  await expect(peek.getByRole('region', { name: 'Cache-first forecast' })).toContainText('use 2 summaries');
  await expect(panel.getByRole('listitem')).toHaveCount(0);
  await capture(panel, 'cache-peek');
  await panel.locator('summary').first().press('Enter');
  await expect(panel.getByRole('listitem').last()).toContainText('Recommended');
  await expect(peek).toContainText('Preparation may change memory');
  await peek.getByRole('button', { name: 'Close peek' }).click();
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(0);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await state()).generations[0]?.status).toBe('succeeded');
  const after = await state();
  expect(after.context.selected).toHaveLength(2);
  expect(after.generations[0].request?.cacheForecast).toMatchObject({ chosen: 2, reason: 'prepare' });
  expect(after.generations[0].request?.context?.archivedTurnIds).toEqual(initial.turns.slice(0, 4).map(turn => turn.id));
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(3);
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector', exact: true });
  await inspector.getByRole('button', { name: 'Inspect request' }).click();
  await page.getByRole('dialog', { name: 'Choose a request' }).getByRole('button', { name: /^Turn 7, Reply.*succeeded$/ }).click();
  await inspector.getByRole('tab', { name: 'Context', exact: true }).click();
  await expect(panel).toContainText('expected to use 2 summaries');
  await expect(panel.getByText('Reported cached tokens').locator('..').getByRole('definition')).toHaveText('Not reported');
});

test('saves maximum compression across both editors and gauges input against capacity', async ({ page, browserApp }, testInfo) => {
  test.setTimeout(60_000);
  const { state, read, write } = await memoryStory(page, browserApp.url, 'Maximum compression', 6);
  await openChatTool(page, 'Chat settings');
  const maximum = page.getByRole('radio', { name: 'Maximum compression' });
  const fitTarget = page.getByRole('radio', { name: 'Fit input target', exact: true });
  await fitTarget.focus();
  await fitTarget.press('ArrowDown');
  await expect(maximum).toBeFocused();
  await expect(maximum).toBeChecked();
  await expect(page.getByLabel('Target input tokens')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await state()).settings).toMatchObject({ memoryMode: 'maximum', targetInputTokens: 200 });
  await openChatTool(page, 'Inspect memory');
  const memory = page.getByRole('region', { name: 'Memory', exact: true });
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await expect(maximum).toBeChecked();
  await page.getByRole('tab', { name: 'Current memory', exact: true }).click();
  await expect(memory.getByRole('meter')).toHaveAttribute('aria-valuemax', '99000');
  await expect(memory.getByRole('meter')).toHaveAttribute('aria-valuetext', /Input capacity/);
  await expect(memory).toContainText('Next batch available (turns 1–2)');
  expect(await read<unknown[]>('/__test/requests')).toHaveLength(0);
  await memory.getByRole('button', { name: 'Prepare chat', exact: true }).click();
  await expect(memory.getByTestId('memory-status')).toHaveText('Fully compacted.');
  await expect(memory.getByText('Verbatim turns', { exact: true }).locator('..').getByRole('definition')).toHaveText('2');
  expect((await state()).context.archivedTurnIds).toHaveLength(4);

  const setTheme = async (theme: (typeof themeSchema.options)[number]) => {
    const appearance = appearanceStatusSchema.parse(await read('/api/application/appearance'));
    await write('PUT', '/api/application/appearance', { revision: appearance.revision, settings: { ...appearance.settings, theme } });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  };
  const captureLayout = async (panel: Locator, name: string, width: number) => {
    await page.setViewportSize({ width, height: 900 });
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await panel.screenshot({ path: testInfo.outputPath(`${name}-${width}.png`), animations: 'disabled' });
  };
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  for (const theme of themeSchema.options) {
    await setTheme(theme);
    for (const width of [1280, 801, 800, 390]) {
      await captureLayout(memory.locator('.memory-configuration'), `memory-en-${theme}`, width);
    }
  }

  await page.setViewportSize({ width: 1280, height: 844 });
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  const sidebar = page.getByRole('complementary', { name: 'Current chat', exact: true });
  const inputRow = sidebar.locator('.sidebar-request');
  await expect(sidebar.locator('.sidebar-limit')).toHaveText('Input capacity99,000');
  await expect(inputRow.getByRole('meter')).toHaveAttribute('aria-valuemax', '99000');
  await expect(inputRow.locator('dd')).toHaveText(/^≈ [\d,]+ tokens$/);
  const dropdown = sidebar.locator('.context-dropdown');
  await expect(dropdown.locator('summary')).toHaveAccessibleName('Context 2 summaries');
  await dropdown.locator('summary').click();
  await expect(dropdown.getByRole('heading', { name: 'Input breakdown' })).toBeVisible();
  await sidebar.getByRole('button', { name: 'Prompt peek' }).click();
  const peek = page.getByRole('dialog', { name: 'Prompt peek' });
  await expect(peek.getByRole('meter')).toHaveAttribute('aria-valuemax', '99000');
  await expect(peek.getByRole('region', { name: 'Estimated input' })).toContainText('of input capacity (99,000)');
  await peek.getByRole('button', { name: 'Close peek' }).click();
  await openChatTool(page, 'Pinned turns');
  const pins = page.getByRole('dialog', { name: 'Pinned turns' });
  await expect(pins.getByRole('meter')).toHaveAttribute('aria-valuemax', '99000');
  await pins.getByRole('button', { name: 'Close Pinned turns' }).click();
  await page.getByLabel('Your next turn').fill('Mira keeps watch.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await state()).generations[0]?.status).toBe('succeeded');
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await memory.getByRole('radio', { name: 'Fit input target' }).check();
  await expect(memory.getByLabel('Input target', { exact: true })).toHaveValue('200');
  await memory.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('tab', { name: 'Current memory', exact: true }).click();
  await expect(memory.getByRole('meter')).toHaveAttribute('aria-valuemax', '200');
  expect((await state()).settings.memoryMode).toBe('target');
  expect((await state()).context.archivedTurnIds).toHaveLength(4);
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  await openChatTool(page, 'Request inspector');
  const inspector = page.getByRole('region', { name: 'Request inspector', exact: true });
  await expect(inspector.getByRole('meter')).toHaveAttribute('aria-valuemax', '200');
  await inspector.getByRole('button', { name: 'Inspect request' }).click();
  await page.getByRole('dialog', { name: 'Choose a request' }).getByRole('button', { name: /^Turn 7, Reply.*succeeded$/ }).click();
  await expect(inspector.getByRole('meter')).toHaveAttribute('aria-valuetext', /Input capacity/);
  await expect(inspector.getByRole('meter')).toHaveAttribute('aria-valuemax', '99000');

  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  await openNewChatSettings(page, 'ru');
  const context = page.getByRole('region', { name: 'Контекст', exact: true });
  await expect(context.getByRole('radio', { name: 'По целевому размеру', exact: true })).toBeChecked();
  for (const theme of themeSchema.options) {
    await setTheme(theme);
    for (const width of [1280, 390]) {
      await captureLayout(context, `context-ru-${theme}`, width);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Просмотр памяти', exact: true }).click();
  await page.getByRole('tab', { name: 'Настройки подготовки', exact: true }).click();
  const configuration = page.locator('.memory-configuration');
  await configuration.getByRole('radio', { name: 'Максимальное сжатие', exact: true }).check();
  await expect(configuration.getByRole('group', { name: 'Повторы при подготовке', exact: true })
    .getByRole('textbox', { name: 'Максимум повторов', exact: true })).toHaveValue('10');
  for (const theme of themeSchema.options) {
    await setTheme(theme);
    for (const width of [1280, 390]) {
      await captureLayout(configuration, `memory-ru-${theme}`, width);
    }
  }
});

test('keeps an unsaved summary readable after another client clears memory', async ({ page, browserApp }) => {
  const { state, path, write } = await memoryStory(page, browserApp.url, 'Concurrent summary edit', 8);
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('button', { name: 'Save next summary', exact: true }).click();
  await page.getByRole('button', { name: 'Edit summary', exact: true }).click();
  const text = page.getByRole('textbox', { name: 'Summary text', exact: true });
  await text.fill('Mira still carries the brass key.');
  await write('POST', path + '/context/clear', { revision: (await state()).revision });
  await expect(page.getByRole('button', { name: 'Save summary edit', exact: true })).toBeDisabled();
  await expect(text).toHaveValue('Mira still carries the brass key.');
  await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
  await expect(text).toHaveCount(0);
  expect((await state()).context.summaries).toEqual([]);
});

test('pages chronological coverage and reads older or newer verbatim sources on demand', async ({ page, browserApp }) => {
  const { state, read } = await memoryStory(page, browserApp.url, 'Coverage pages', 81);
  const { store } = browserApp;
  const chat = await state();
  const turns = store.readTurnSources(chat.id);
  const summaries = Array.from({ length: 20 }, (_, index) => ({
    id: crypto.randomUUID(), revision: 0, level: 1, manual: false,
    text: `Mira reached checkpoint ${index + 1}.`, turns: turns.slice(index * 2, index * 2 + 2), children: [], prior: [],
  }));
  const file = {
    ...store.contexts.exportSummaries(chat.id, chat.revision).file,
    summaries, selected: summaries.map(({ id, revision }) => ({ id, revision })),
    archivedTurnIds: turns.slice(0, 40).map(turn => turn.turnId),
  };
  const { token } = store.contexts.importSummaries(chat.id, chat.revision, file);
  store.contexts.importSummaries(chat.id, chat.revision, file, token);
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.reload();
  await openChatTool(page, 'Inspect memory');
  const coverage = page.getByRole('region', { name: 'Branch coverage' });
  const list = coverage.locator('.memory-coverage-list');
  const rows = list.getByRole('button');
  const detail = coverage.getByRole('region', { name: 'Coverage details' });
  await expect(detail).toContainText('Mira reached checkpoint 1.');
  expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  const [indexBounds, detailBounds] = await Promise.all([list.boundingBox(), detail.boundingBox()]);
  expect(indexBounds!.y + indexBounds!.height).toBeLessThanOrEqual(detailBounds!.y + detailBounds!.height + 1);
  const layers = page.getByRole('region', { name: 'Summary layers' });
  const lastSummary = layers.getByRole('button').last();
  const panel = page.getByRole('region', { name: 'Memory', exact: true });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await lastSummary.scrollIntoViewIfNeeded();
    const before = await panel.evaluate(element => element.scrollTop);
    await lastSummary.click();
    await expect(lastSummary).toHaveAttribute('aria-pressed', 'true');
    await expect(detail).toContainText('Mira reached checkpoint 20.');
    if (width === 1280) {
      expect(await panel.evaluate(element => element.scrollTop)).toBe(before);
      expect(await list.evaluate(element => element.scrollTop > 0)).toBe(true);
      await detail.getByRole('button', { name: 'Edit summary' }).click();
      const draft = detail.getByRole('textbox', { name: 'Summary text' });
      const save = detail.getByRole('button', { name: 'Save summary edit' });
      await expect(draft).toBeFocused();
      await expect(save).toBeDisabled();
      await draft.fill('Unsaved edit to checkpoint 20.');
      await expect(save).toBeEnabled();
      await layers.locator('.memory-plot').click({ position: { x: 3, y: 3 } });
      const warning = page.getByRole('dialog', { name: 'Leave editor?' });
      await warning.getByRole('button', { name: 'Go back' }).click();
      await expect(draft).toHaveValue('Unsaved edit to checkpoint 20.');
      await detail.getByRole('button', { name: 'Cancel edit' }).click();
      await lastSummary.focus();
      await lastSummary.press('Escape');
    } else {
      // A single-column reader replaces the index and follows an explicit selection.
      await expect(detail).toBeFocused();
      await expect(detail.getByRole('button', { name: 'Back to timeline' })).toBeInViewport({ ratio: 1 });
      await expect(detail.getByRole('region', { name: 'Summary text' })).toBeInViewport({ ratio: 1 });
      await layers.locator('.memory-plot').click({ position: { x: 3, y: 3 } });
    }
    await expect(lastSummary).toHaveAttribute('aria-pressed', 'false');
    await expect(detail).toHaveCount(0);
    await expect(rows.filter({ hasText: 'checkpoint 20' })).toHaveAttribute('aria-pressed', 'false');
  }
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText('Mira reached checkpoint 1.');
  await expect(rows.last()).toContainText('Mira reached checkpoint 20.');
  await coverage.getByRole('button', { name: 'Next page' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('41–81');
  let sourceReads = 0;
  page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/source')) sourceReads++; });
  await rows.click();
  const reader = coverage.getByRole('region', { name: 'Coverage details' });
  await expect(reader.getByText('Turn 41 — current source text', { exact: true })).toBeVisible();
  await reader.getByRole('button', { name: 'Next page' }).click();
  const turn = reader.getByText('Turn 61 — current source text', { exact: true });
  await expect(turn).toBeVisible();
  expect(sourceReads).toBe(0);
  await turn.click();
  await expect(reader).toContainText('Turn 61. Mira carries the silver key.');
  expect(sourceReads).toBe(1);
  await reader.getByRole('button', { name: 'Back to coverage' }).click();
  await expect(rows).toBeFocused();
  await coverage.getByRole('button', { name: 'Previous page' }).click();
  await expect(rows).toHaveCount(20);
  expect(await read('/__test/requests')).toEqual([]);
});

test('uses the saved input target when maximum compression has no memory preset', async ({ page, browserApp }) => {
  const { state, read, write, path } = await memoryStory(page, browserApp.url, 'Unselected memory preset', 2);
  const chat = await state();
  const { title, connectionId, promptId, characterId, personaId } = chat.settings;
  await write('PUT', path + '/selections', { revision: chat.revision, settings: {
    title, connectionId, promptId, characterId, personaId, memoryMode: 'maximum', contextPresetId: null, targetInputTokens: 10_000,
  } });
  await openChatTool(page, 'Inspect memory');
  const current = page.getByRole('tabpanel', { name: 'Current memory', exact: true });
  await expect(current.getByRole('meter')).toHaveAttribute('aria-valuetext', /Input target/);
  await expect(current.getByRole('meter')).toHaveAttribute('aria-valuemax', '10000');
  await expect(page.getByTestId('memory-status')).toContainText('Current input fits.');
  await expect(current.getByRole('button', { name: 'Prepare chat', exact: true })).toBeDisabled();
  await expect(current.getByRole('region', { name: 'Branch coverage' })).toContainText('Turns 1–2');
  expect(await read('/__test/requests')).toEqual([]);
});

test('distinguishes continuation and draft estimates from saved history without calling the model', async ({ page, browserApp }) => {
  const { path, state, read, write } = await memoryStory(page, browserApp.url, 'Continuation at the limit', 4);
  const plan = await read<ContextPlan>(path + '/context/plan');
  const initial = await state();
  const { title, connectionId, promptId, characterId, personaId, contextPresetId, lorebookId } = initial.settings;
  await write('PUT', path + '/selections', {
    revision: initial.revision,
    settings: { title, connectionId, promptId, characterId, personaId, contextPresetId, lorebookId, targetInputTokens: plan.inputTokens },
  });
  await page.reload();
  for (const [draft, purpose] of [['', 'Continue reply'], ['A knock at the door. '.repeat(10), 'With draft']]) {
    const composer = page.getByLabel('Your next turn');
    await composer.fill(draft);
    await openChatTool(page, 'Request inspector');
    const inspector = page.getByRole('region', { name: 'Request inspector' });
    const jump = inspector.getByRole('button', { name: 'Inspect memory' });
    await expect(jump).toBeVisible();
    await expect(inspector.getByText(purpose, { exact: true })).toBeVisible();
    await expect(page.locator('.sidebar-request dt')).toHaveText(purpose);
    const estimate = await inspector.getByRole('meter').first().getAttribute('aria-valuetext');
    const live = Number(/([0-9,]+) of /.exec(estimate ?? '')?.[1].replaceAll(',', ''));
    expect(live).toBeGreaterThan(plan.inputTokens);
    await jump.click();
    const overview = page.locator('.memory-overview');
    await expect(overview).toContainText('Saved history');
    await expect(overview).toContainText(live.toLocaleString('en'));
    await expect(overview).toContainText('+' + (live - plan.inputTokens).toLocaleString('en'));
    await expect(overview.getByRole('meter')).toHaveAttribute('aria-valuenow', String(plan.inputTokens));
    await page.keyboard.press('Escape');
    await expect(composer).toHaveValue(draft);
  }
  expect(await read<unknown[]>('/__test/requests')).toEqual([]);
});

test('opens a timeline summary at the reading position and returns to its marker on a narrow panel', async ({ page, browserApp }) => {
  const { state } = await memoryStory(page, browserApp.url, 'Timeline focus', 12);
  await openChatTool(page, 'Inspect memory');
  for (const length of [1, 2]) {
    await page.getByRole('button', { name: 'Save next summary' }).click();
    await expect.poll(async () => (await state()).context.selected.length).toBe(length);
  }
  await page.setViewportSize({ width: 320, height: 480 });
  const marks = page.getByLabel('Layered memory timeline', { exact: true }).getByRole('button');
  const text = page.getByRole('region', { name: 'Summary text', exact: true });
  const back = page.getByRole('button', { name: 'Back to timeline', exact: true });
  await marks.first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(marks.last()).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(marks.first()).toBeFocused();
  for (const marker of [marks.first(), marks.last()]) {
    await marker.click();
    await expect(back).toBeInViewport({ ratio: 1 });
    await marker.scrollIntoViewIfNeeded();
    await marker.click();
    await expect(back).toBeInViewport({ ratio: 1 });
    await expect(text).toBeInViewport();
    await expect(marker).toHaveAttribute('aria-pressed', 'true');
    await back.click();
    await expect(marker).toBeFocused();
    await expect(marker).toBeInViewport();
  }
  const coverage = page.getByRole('region', { name: 'Branch coverage' });
  const row = coverage.getByRole('button', { name: /^Turns 1–2/ });
  await row.click();
  const backToList = coverage.getByRole('button', { name: 'Back to coverage', exact: true });
  await expect(backToList).toBeInViewport({ ratio: 1 });
  await backToList.click();
  await expect(row).toBeFocused();
  await page.getByRole('tab', { name: 'Preparation history' }).click();
  const savedMarker = page.getByRole('tabpanel', { name: 'Preparation history' })
    .getByLabel('Layered memory timeline', { exact: true }).getByRole('button').last();
  await savedMarker.click();
  await expect(back).toBeInViewport({ ratio: 1 });
  await expect(text).toBeInViewport();
  await back.click();
  await expect(savedMarker).toBeFocused();
  await expect(savedMarker).toBeInViewport();
});

test('recovers a failed memory retry setting in Memory and in the shared Chat behavior section', async ({ page, browserApp }) => {
  const { read } = await memoryStory(page, browserApp.url, 'Remember retries', 12);
  await page.setViewportSize({ width: 390, height: 520 });
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings' }).click();
  const retries = page.getByRole('group', { name: 'Preparation retries' });
  const number = retries.getByLabel('Maximum retries');
  const error = retries.getByRole('alert');
  const path = '/api/application/chat-behavior';
  const savedLimit = async () => (await read<{ settings: { memoryMaxRetries: number } }>(path)).settings.memoryMaxRetries;
  await page.route('**' + path, route => route.request().method() === 'PUT' ? route.abort('connectionreset') : route.continue());
  await number.fill('3');
  await expect(error).toBeVisible();
  await page.getByRole('tab', { name: 'Current memory' }).click();
  await page.getByRole('button', { name: 'Review settings that failed to save' }).click();
  await expect(error.getByRole('button', { name: 'Retry' })).toBeFocused();
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(number).toBeInViewport({ ratio: 1 });
  expect((await error.boundingBox())!.y).toBeGreaterThan((await number.boundingBox())!.y);
  await expect(number).toHaveValue('3');

  await navigateWorkspace(page, 'Settings');
  const category = page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets' });
  await expect(category).toHaveAccessibleDescription(/Couldn’t apply settings/);
  await category.click();
  const globalError = page.getByRole('region', { name: 'Chat behavior' }).getByRole('alert');
  await expect(globalError).toContainText('Preparation retries');
  await expect(globalError).toBeInViewport({ ratio: 1 });
  expect(await savedLimit()).toBe(10);
  await page.unroute('**' + path);
  await globalError.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(savedLimit).toBe(3);
  await expect(category).not.toHaveAttribute('aria-describedby');
  expect(await read('/__test/requests')).toEqual([]);
});
