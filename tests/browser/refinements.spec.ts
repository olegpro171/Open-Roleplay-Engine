import { navigateWorkspace } from './workspace-navigation';
import { openChatTool, revealRequestJson, openSidebarPromptPeek } from './chat-tools';
import { expect, devices } from '@playwright/test';
import { test } from './appearance-test';
import type { ChatSnapshot, MemorySnapshot } from '../../src/shared/contracts';
import type { LibrarySnapshot } from '../../src/shared/library';
import { defaultContextPreset } from '../../src/shared/context';
import { assembleRequest } from '../../src/core/prompt';
import type { SummaryNode } from '../../src/shared/context';
import { createCompactPrompt } from './compact-prompt';

test('live input inspection, budget recovery, provider usage and clearing every memory layer', async ({ page, browser, request, setAppearance }, testInfo) => {
  const password = 'browser-synthetic-password';
  const session = await request.get('/api/session').then(response => response.json());
  const { endpoint } = await request.get('/__test/endpoint').then(response => response.json());
  await request.post('/__test/mode', { data: { mode: 'normal' } });
  await page.goto('/');
  await page.getByLabel('Owner password').fill(password);
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  await setAppearance({ theme: 'dark', showTurnTokenUsage: true });
  const libraries = () => page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const command = async (url: string, data: unknown, method = 'POST') => {
    const response = await page.request.fetch(url, { method, headers: { Origin: 'http://127.0.0.1:4173' }, data });
    expect(response.ok(), await response.text()).toBe(true); return response.json();
  };
  const connection = { name: 'Refinement model', endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} };
  const { id: connectionId } = await command('/api/library', { revision: (await libraries()).revision, kind: 'connections', data: connection });
  const preset = { ...defaultContextPreset, name: 'Refinement memory', connectionId, minTail: 2, batchSize: 2, promotionGroup: 2, retainedPerLevel: 1 };
  const { id: contextId } = await command('/api/library', { revision: (await libraries()).revision, kind: 'contexts', data: preset });
  const promptId = await createCompactPrompt(page);
  const { id: chatId } = await command('/api/chats', { title: 'Refinement proof', targetInputTokens: 35_000, memoryMode: 'target', connectionId, promptId, characterId: null, personaId: null, contextPresetId: contextId });
  const state = () => page.request.get(`/api/chats/${chatId}`).then(response => response.json() as Promise<ChatSnapshot>);
  await command(`/api/__test/transcripts/${chatId}`, { revision: (await state()).revision, turns: Array.from({ length: 8 }, (_, i) => ({ user: `Turn ${i + 1}. ${'Mira offers Leon her brass key. '.repeat(7)}`, assistant: 'Leon promises to stay out of the cellar. '.repeat(7), complete: true })) }, 'PUT');
  await navigateWorkspace(page, 'Libraries');
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Refinement proof', exact: true }) }).click();
  const meta = page.locator('.story-meta');
  await expect(meta.getByText('8 total, 8 active', { exact: true })).toBeVisible();
  await expect(page.getByText('Your transcript is saved on the Mac.', { exact: true })).toHaveCount(0);
  await expect(page.locator('.composer label')).toHaveCount(0);
  const estimate = meta.locator('.sidebar-request dd');
  const before = await estimate.textContent();
  await page.getByLabel('Your next turn').fill('Mira keeps the key for herself.');
  await expect(estimate).not.toHaveText(before!);
  await meta.locator('.context-dropdown > summary').click();
  await meta.getByRole('button', { name: 'Prompt peek', exact: true }).click();
  const peek = page.getByRole('dialog', { name: 'Prompt peek' });
  await expect(peek).toBeVisible();
  await expect(peek.getByRole('heading', { level: 2 })).toBeFocused();
  await expect(peek.locator('.allocation-legend')).toContainText('Unsent input');
  await expect(peek.locator('.prompt-message[open]')).toHaveCount(0);
  await peek.locator('.prompt-message').filter({ hasText: 'Unsent input' }).locator('summary').click();
  await expect(peek).toContainText('Mira keeps the key for herself.');
  expect(await peek.locator('.prompt-message').count()).toBe(18);
  await peek.evaluate(node => { node.scrollTop = 0; });
  await page.screenshot({ path: testInfo.outputPath('desktop-prompt-peek.png'), fullPage: true });
  await page.keyboard.press('Escape'); await expect(peek).toHaveCount(0);
  await expect(meta.getByRole('button', { name: 'Prompt peek', exact: true })).not.toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  const detailsToggle = page.getByRole('button', { name: /Chat details$/ });
  await detailsToggle.click();
  await meta.getByRole('button', { name: 'Prompt peek', exact: true }).click();
  await expect(peek).toBeVisible();
  await expect(peek.getByRole('heading', { level: 2 })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(peek).toHaveCount(0);
  await expect(detailsToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(meta.getByRole('button', { name: 'Prompt peek', exact: true })).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(detailsToggle).not.toBeFocused();
  await expect(detailsToggle).toHaveAttribute('aria-expanded', 'false');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Your next turn')).toBeEnabled();
  await expect(page.locator('.turn-usage').last()).toHaveText('321 in, 17 out');
  const originalRequest = (await state()).generations[0].request;
  expect(originalRequest?.budget.targetInputTokens).toBe(35_000);

  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Inspect memory');
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await page.getByLabel('Input target', { exact: true }).fill('700');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('tab', { name: 'Current memory', exact: true }).click();
  const meter = page.getByRole('region', { name: 'Memory', exact: true }).getByRole('meter', { name: 'Input budget' });
  await expect(meter).toHaveClass(/overflow/);
  await expect(meter).toHaveAttribute('aria-valuetext', /over limit/i);
  await expect(meter.locator('span')).toHaveCSS('background-color', 'rgb(212, 124, 122)');
  await page.getByRole('button', { name: 'Save next summary', exact: true }).click();
  await expect.poll(async () => (await state()).context.jobs[0]?.status).toBe('succeeded');
  const saved = await state();
  const tail = saved.turns.filter(turn => !saved.context.archivedTurnIds.includes(turn.id));
  const required = assembleRequest(saved.connection!, saved.settings, tail, saved.sources, undefined, { validateLimits: false }).budget.inputTokens;
  await command(`/api/library/${contextId}`, { revision: (await libraries()).revision, kind: 'contexts', data: { ...preset, minTail: tail.length } }, 'PUT');
  const settings = { title: saved.settings.title, targetInputTokens: required + 1, connectionId, promptId, characterId: null, personaId: null, contextPresetId: contextId };
  await command(`/api/chats/${chatId}/selections`, { revision: (await state()).revision, settings }, 'PUT');
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  await command(`/api/chats/${chatId}/context/prepare`, { revision: (await state()).revision, requestId: crypto.randomUUID(), mode: 'prepare' });
  await expect.poll(async () => (await state()).context.jobs[0]?.status).toBe('failed');
  const targetWarning = 'Memory can’t make this chat fit. Raise the input target to continue.';
  const storyWarning = page.getByRole('status').filter({ hasText: targetWarning });
  await storyWarning.getByRole('button', { name: 'Inspect memory', exact: true }).click();
  const stopped = page.getByRole('status').filter({ hasText: 'Memory preparation stopped' });
  await expect(stopped).toContainText(targetWarning);
  await expect(page.getByRole('dialog', { name: 'Warning' })).toHaveCount(0);
  await stopped.getByRole('button', { name: 'Dismiss' }).press('Enter');
  await expect(stopped).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Inspect memory', exact: true })).toBeFocused();
  const memoryStatus = page.getByTestId('memory-status');
  await expect(memoryStatus).toHaveText(targetWarning);
  await page.getByRole('button', { name: 'Return to chat', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Your next turn' })).toBeVisible();
  await expect(storyWarning).toHaveCount(0);
  await openChatTool(page, 'Inspect memory');
  await expect(memoryStatus).toHaveText(targetWarning);
  await expect(stopped).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Prepare chat', exact: true })).toBeEnabled();

  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await page.getByLabel('Input target', { exact: true }).fill('9999999');
  const saveTarget = page.waitForResponse(response => new URL(response.url()).pathname === `/api/chats/${chatId}/selections`
    && response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saveTarget).status()).toBe(200);
  await expect.poll(async () => (await state()).settings.targetInputTokens).toBe(9_999_999);
  await page.getByRole('tab', { name: 'Current memory', exact: true }).click();
  await expect(memoryStatus).toHaveText('Current input fits.');

  const capped = { ...connection, contextWindow: required + 1 + connection.maxOutputTokens };
  await command(`/api/library/${connectionId}`, { revision: (await libraries()).revision, kind: 'connections', data: capped }, 'PUT');
  await expect(memoryStatus).toHaveText('This chat exceeds the Connection’s input limit. Check the model’s context window in Connection settings.');
  await command(`/api/library/${connectionId}`, { revision: (await libraries()).revision, kind: 'connections', data: connection }, 'PUT');
  await expect(memoryStatus).toHaveText('Current input fits.');

  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Chat settings');
  await page.getByLabel('Target input tokens').fill('45000');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(meta.getByText(/^\d+ total, 7 active$/)).toBeVisible();
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Request inspector');
  await expect(page.getByRole('region', { name: 'Request inspector' }).getByRole('meter')).toHaveAttribute('aria-valuemax', '45000');
  await page.getByRole('button', { name: 'Inspect request', exact: true }).click();
  await page.getByRole('dialog', { name: 'Choose a request' }).getByRole('button', { name: /^Turn 9, Reply.*succeeded$/ }).click();
  await expect(page.getByRole('region', { name: 'Request inspector' }).getByRole('meter')).toHaveAttribute('aria-valuemax', '35000');
  await page.getByRole('tab', { name: 'Request', exact: true }).click();
  expect(JSON.parse(await (await revealRequestJson(page)).inputValue())).toEqual(originalRequest!.body);
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Inspect memory');
  await expect(page.getByTestId('memory-status')).toContainText('Current input fits.');
  await expect(page.getByRole('dialog', { name: 'Warning' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Memory', exact: true }).getByRole('meter', { name: 'Input budget' })).toHaveClass(/fits/);
  // The next plan request starts after Memory receives the updated chat revision.
  const updatedPlan = page.waitForResponse(response => response.ok() && response.url().endsWith(`/api/chats/${chatId}/context/plan`));
  await command(`/api/library/${contextId}`, { revision: (await libraries()).revision, kind: 'contexts', data: preset }, 'PUT');
  await updatedPlan;
  await page.getByRole('tab', { name: 'Preparation settings', exact: true }).click();
  await page.getByLabel('Input target', { exact: true }).fill('700');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('tab', { name: 'Current memory', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Prepare chat', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Save next summary', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Prepare chat', exact: true }).click();
  await expect(page.getByTestId('memory-status')).toContainText('Current input fits.');
  expect((await state()).context.summaries.length).toBeGreaterThan(0);

  const phoneContext = await browser.newContext({ ...devices['iPhone 13'] });
  const phone = await phoneContext.newPage();
  await phone.goto('http://127.0.0.1:4173/'); await phone.getByLabel('Owner password').fill(password);
  await phone.getByRole('button', { name: 'Sign in', exact: true }).click();
  await navigateWorkspace(phone, 'Libraries');
  await phone.getByRole('article').filter({ has: phone.getByRole('heading', { name: 'Refinement proof', exact: true }) }).click();
  await navigateWorkspace(phone, 'Story');
  await openChatTool(phone, 'Request inspector');
  await expect(phone.getByRole('region', { name: 'Request inspector', exact: true })).toBeVisible();
  await openSidebarPromptPeek(phone);
  await expect(phone.getByRole('dialog', { name: 'Prompt peek' })).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await phone.screenshot({ path: testInfo.outputPath('phone-prompt-peek.png'), fullPage: true });
  await phone.getByRole('button', { name: 'Close peek' }).click();
  await phoneContext.close();

  await page.locator('.restore-memory > summary').click();
  await page.getByRole('button', { name: 'Clear memory', exact: true }).click();
  await page.locator('.confirmation-dialog').getByRole('button', { name: 'Clear memory', exact: true }).click();
  await expect(page.locator('.summary-span:not(.preparing)')).toHaveCount(0);
  const cleared = await state();
  expect(cleared.context.jobs).toEqual([]); expect(cleared.context.summaries).toEqual([]);
  expect(cleared.context.archivedTurnIds).toEqual([]); expect(cleared.turns).toHaveLength(9);
  expect(cleared.generations[0].request).toEqual(originalRequest);
});

test('keeps the reading turn during resize, jumps to latest, and makes dense memory readable', async ({ page, request, setAppearance }, testInfo) => {
  await page.setViewportSize({ width: 1380, height: 900 });
  const session = await request.get('/api/session').then(response => response.json());
  const { endpoint } = await request.get('/__test/endpoint').then(response => response.json());
  await page.goto('/');
  await expect(page).toHaveTitle('ORE');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const command = async (url: string, data: unknown, method = 'POST') => {
    const response = await page.request.fetch(url, { method, headers: { Origin: 'http://127.0.0.1:4173' }, data });
    expect(response.ok(), await response.text()).toBe(true); return response.json();
  };
  const library = await page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const { id: connectionId } = await command('/api/library', { revision: library.revision, kind: 'connections', data: { name: 'Resize fixture', endpoint, model: 'synthetic-roleplay', contextWindow: 2_000_000, maxOutputTokens: 1_000, customParameters: {} } });
  const title = `Resize and timeline proof ${testInfo.testId}`;
  const { id: chatId } = await command('/api/chats', { title, targetInputTokens: 1_000_000, connectionId, promptId: 'default', characterId: null, personaId: null, contextPresetId: null });
  await command(`/api/__test/transcripts/${chatId}`, { revision: 0, turns: Array.from({ length: 220 }, (_, i) => ({ user: `Turn ${i + 1}. ${'Mira holds the brass key and listens for footsteps. '.repeat(12)}`, assistant: 'Leon watches the lantern cast shadows across the cellar door. '.repeat(18), complete: true })) }, 'PUT');
  await navigateWorkspace(page, 'Libraries');
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).click();
  const transcript = page.locator('.transcript');
  const composer = page.getByLabel('Your next turn');
  await expect(composer).toBeVisible();
  await expect(page.getByRole('button', { name: 'Latest turn', exact: false })).toHaveCount(0);
  const composerPositions = () => page.locator('.composer').evaluate(node => {
    const input = node.querySelector('textarea')!.getBoundingClientRect(), send = node.querySelector('.send-turn')!.getBoundingClientRect();
    return { right: send.left >= input.right, centered: Math.abs(send.y + send.height / 2 - input.y - input.height / 2) < 1 };
  });
  expect((await composerPositions()).right).toBe(true);
  const bottomGap = () => transcript.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight);
  const lastTurn = page.getByRole('article', { name: 'Turn 220', exact: true });
  const editResponse = lastTurn.getByRole('button', { name: 'Edit response', exact: true });
  const editTop = () => editResponse.evaluate(button => button.getBoundingClientRect().top);
  for (const width of [1380, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(bottomGap).toBeLessThan(2);
    const settledTop = await editTop();
    await composer.fill('\n\n\n\n\n');
    await expect.poll(bottomGap).toBeLessThan(2);
    await expect.poll(editTop).toBeLessThan(settledTop);
    await composer.pressSequentially('Mira waits.');
    await expect.poll(bottomGap).toBeLessThan(2);
    await composer.fill('');
    await expect.poll(bottomGap).toBeLessThan(2);
    await expect.poll(editTop).toBe(settledTop);
    // Playwright can scroll a moving button into alignment on a click retry.
    // The reader must be able to click it without leaving the bottom.
    await editResponse.click({ scroll: 'none' });
    const editor = page.getByLabel('Edit assistant text');
    await expect(editor).toBeFocused();
    await expect(editor).toBeInViewport({ ratio: 1 });
    await expect.poll(bottomGap).toBeLessThan(2);
    await editor.fill(`${await editor.inputValue()} The lantern stays lit.`);
    await expect(editor).toHaveValue(/The lantern stays lit\.$/);
    await expect.poll(bottomGap).toBeLessThan(2);
    await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
    await expect.poll(bottomGap).toBeLessThan(2);
  }
  await page.setViewportSize({ width: 1380, height: 900 });
  // Story now mounts a bounded window; read backward to the turn under test.
  while (await page.getByRole('article', { name: 'Turn 100', exact: true }).count() === 0) {
    const first = await transcript.locator('.turn').first().getAttribute('aria-label');
    // Activate the paging control without scrolling to it. Scrolling the
    // button into view also requests a page and can skip the target window.
    const older = page.getByRole('button', { name: 'Load older turns', exact: true });
    await expect(older).toBeEnabled();
    await older.evaluate(button => (button as HTMLButtonElement).click());
    await expect.poll(() => transcript.locator('.turn').first().getAttribute('aria-label')).not.toBe(first);
  }
  await transcript.evaluate(node => {
    const turn = node.querySelector<HTMLElement>('[aria-label="Turn 100"]');
    if (!turn) throw new Error('Turn 100 was not loaded.');
    node.scrollTop += turn.getBoundingClientRect().top - node.getBoundingClientRect().top + turn.clientHeight * .35;
  });
  await expect(page.getByRole('button', { name: 'Latest turn', exact: false })).toBeVisible();
  const readingPosition = () => transcript.evaluate(node => {
    const top = node.getBoundingClientRect().top;
    const turn = Array.from(node.querySelectorAll<HTMLElement>('.turn')).find(turn => turn.getBoundingClientRect().bottom > top)!;
    const rect = turn.getBoundingClientRect();
    return { turn: turn.getAttribute('aria-label'), progress: (top - rect.top) / rect.height };
  });
  const before = await readingPosition();
  expect(before.turn).toBe('Turn 100');
  await page.getByRole('article', { name: 'Turn 100', exact: true }).getByRole('button', { name: 'Edit response', exact: true }).evaluate(button => (button as HTMLButtonElement).click());
  await expect.poll(async () => (await readingPosition()).turn).toBe(before.turn);
  await expect(page.getByRole('button', { name: 'Latest turn', exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel edit', exact: true }).evaluate(button => (button as HTMLButtonElement).click());
  await composer.fill('\n\n\n\n\n');
  await composer.pressSequentially('Leon listens.');
  await expect.poll(async () => (await readingPosition()).turn).toBe(before.turn);
  await expect.poll(async () => Math.abs((await readingPosition()).progress - before.progress)).toBeLessThan(.02);
  await composer.fill('');
  await expect.poll(async () => Math.abs((await readingPosition()).progress - before.progress)).toBeLessThan(.02);
  for (const viewport of [{ width: 1100, height: 760 }, { width: 900, height: 680 }, { width: 760, height: 610 }, { width: 390, height: 650 }, { width: 1000, height: 820 }, { width: 1380, height: 900 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(async () => (await readingPosition()).turn).toBe(before.turn);
    await expect.poll(async () => Math.abs((await readingPosition()).progress - before.progress)).toBeLessThan(.02);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const positions = await composerPositions();
    expect(positions.right).toBe(true);
    expect(positions.centered).toBe(true);
  }
  const latest = page.getByRole('button', { name: 'Latest turn', exact: true });
  await composer.fill('I wait for the lantern.\n'.repeat(20));
  for (const theme of ['dark', 'light', 'midnight-black', 'porcelain'] as const) {
    await setAppearance({ theme });
    for (const width of [1380, 801, 800, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(async () => (await readingPosition()).turn).toBe(before.turn);
      const field = (await page.locator('.composer-field').boundingBox())!;
      const jump = (await latest.boundingBox())!;
      const scroller = (await transcript.boundingBox())!;
      expect(scroller.y + scroller.height).toBeGreaterThan(field.y);
      expect(jump.y + jump.height).toBeLessThan(field.y);
      if (width <= 800) {
        const send = (await page.locator('.composer .send-turn').boundingBox())!;
        expect(jump.x).toBe(send.x);
        expect(jump.width).toBe(send.width);
        expect(jump.height).toBe(send.height);
        expect(jump.width).toBeGreaterThanOrEqual(44);
        const arrow = (await latest.locator('svg').boundingBox())!;
        expect(arrow.x + arrow.width / 2).toBeCloseTo(jump.x + jump.width / 2, 0);
        expect(arrow.y + arrow.height / 2 - (jump.y + jump.height / 2)).toBeCloseTo(1, 1);
      } else {
        await expect(latest.getByText('Latest turn')).toBeVisible();
      }
      await page.screenshot({ path: testInfo.outputPath(`reading-${theme}-${width}.png`) });
    }
  }
  await latest.click();
  await expect(latest).toHaveCount(0);
  await composer.clear();
  await expect.poll(() => transcript.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);
  await page.setViewportSize({ width: 760, height: 620 });
  await expect.poll(() => transcript.evaluate(node => node.getBoundingClientRect().bottom)).toBe(620);
  await expect.poll(() => transcript.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)).toBeLessThan(2);

  // A synthetic read-only snapshot exercises small summary boxes without paid model calls.
  await page.route(`**/api/chats/${chatId}/tools?detail=memory`, async route => {
    const response = await route.fetch(), snapshot = await response.json() as MemorySnapshot;
    const summary = (id: string, level: number, start: number, end: number): SummaryNode => ({ id, revision: 0, level, text: 'Mira keeps the brass key.', approved: true, manual: false, createdAt: new Date().toISOString(), children: [], prior: [], turns: snapshot.turnSources.slice(start, end) });
    const nodes = [summary('older-memory', 2, 0, 198), summary('short-memory', 1, 198, 199), summary('recent-memory', 1, 199, 203), summary('retained-l1', 1, 0, 1), summary('retained-l2', 2, 0, 9)];
    snapshot.context = { ...snapshot.context, archivedTurnIds: snapshot.turnSources.slice(0, 203).map(turn => turn.turnId), selected: nodes.slice(0, 3).map(node => ({ id: node.id, revision: node.revision })), summaries: nodes };
    await route.fulfill({ response, json: snapshot });
  });
  await page.reload();
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Inspect memory');
  const recent = page.getByRole('button', { name: 'Level 1 summary, turns 200 to 203, active, fresh, revision 0', exact: true });
  await expect(recent).toHaveText('');
  await recent.hover();
  await expect(page.getByRole('tooltip')).toHaveText('L1, turns 200–203, active, fresh, revision 0', { timeout: 300 });
  await expect(page.locator('.turn-band')).toHaveCount(2);
  const widths = await page.locator('.turn-band').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
  expect(widths[0] / widths[1]).toBeCloseTo(203 / 17, 1);
  await page.getByLabel('Zoom timeline', { exact: true }).check();
  await expect(recent).toHaveText('200–203');
  await recent.scrollIntoViewIfNeeded();
  const fits = await recent.evaluate(node => node.scrollWidth <= node.clientWidth);
  expect(fits).toBe(true);
  await expect(page.locator('.timeline-labels')).toHaveText('L1L2Turns');
  await page.screenshot({ path: testInfo.outputPath('memory-timeline-zoom.png'), fullPage: true });
  await page.getByLabel('Zoom timeline', { exact: true }).uncheck();
  await page.setViewportSize({ width: 390, height: 760 });
  await expect(page.locator('.turn-band')).toHaveCount(2);
  await expect(recent).toHaveText('');
  await page.screenshot({ path: testInfo.outputPath('memory-timeline-dense-phone.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  const timeline = page.getByLabel('Layered memory timeline', { exact: true });
  const zoom = page.getByLabel('Zoom timeline', { exact: true });
  for (const theme of ['dark', 'light', 'midnight-black'] as const) {
    await setAppearance({ theme });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const pairs = [
        { band: timeline.locator('.summary-band.active').first(), block: timeline.locator('[data-summary-id="short-memory"]') },
        { band: timeline.locator('.summary-band.retained').first(), block: timeline.locator('[data-summary-id="retained-l1"]') },
        { band: timeline.locator('.turn-band.active'), block: timeline.getByRole('img', { name: 'Turn 204, verbatim', exact: true }) },
        { band: timeline.locator('.turn-band.retained'), block: timeline.getByRole('img', { name: 'Turn 1, archived', exact: true }) },
      ];
      const colors = await Promise.all(pairs.map(({ band }) => band.evaluate(element => {
        const style = getComputedStyle(element);
        return { fill: style.backgroundColor, border: style.borderTopColor, width: style.borderTopWidth };
      })));
      await timeline.screenshot({ path: testInfo.outputPath(`timeline-bands-${theme}-${width}.png`) });
      await zoom.check();
      for (const [index, { block }] of pairs.entries()) {
        await expect(block).toHaveCSS('background-color', colors[index].fill);
        await expect(block).toHaveCSS('border-top-color', colors[index].border);
        await expect(block).toHaveCSS('border-top-width', colors[index].width);
      }
      await zoom.uncheck();
    }
  }
});
