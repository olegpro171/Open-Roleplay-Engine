import { navigateWorkspace } from './workspace-navigation';
import { expect, type Page } from '@playwright/test';
import { chatBehaviorStatusSchema, type EnterKeyBehavior } from '../../src/shared/chat-behavior';
import { themeSchema } from '../../src/shared/appearance';
import { regenerationDraftSchema } from '../../src/shared/regeneration-draft';
import { defaultRegenerationInstructions } from '../../src/shared/default-prompt';
import { defaultPrompt, type LibrarySnapshot } from '../../src/shared/library';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { selectLibraryCategory } from './library-card-helpers';
import { openChatTool } from './chat-tools';

function guidanceEditor(page: Page, chatId: string) {
  const path = `/api/chats/${chatId}/regeneration-draft`;
  const dialog = page.getByRole('dialog', { name: 'Regenerate', exact: true });
  return {
    path, dialog,
    options: page.getByRole('button', { name: 'Regenerate…', exact: true }),
    field: dialog.getByRole('textbox'),
    close: dialog.getByRole('button', { name: 'Close', exact: true }),
    async read() {
      const response = await page.request.get(path);
      expect(response.ok()).toBe(true);
      return regenerationDraftSchema.parse(await response.json());
    },
  };
}

test('preserves the composer draft, sends guided regeneration and round-trips the three preset fields', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const { calls, state, setTheme } = await setupScene(page, 'The ferry arrives.');
  const bundledFraming = { ...defaultRegenerationInstructions, ...defaultPrompt.regenerationInstructions };

  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const draft = 'I will ask about the ferry.';
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const options = turn.getByRole('button', { name: 'Regenerate…', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Regenerate', exact: true });
  const field = dialog.getByRole('textbox', { name: 'What should this version keep or change?' });
  const include = dialog.getByRole('checkbox', { name: 'Include previous swipes' });
  const submit = dialog.getByRole('button', { name: 'Regenerate', exact: true });
  const close = dialog.getByRole('button', { name: 'Close', exact: true });

  async function editInstructions() {
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Prompts');
    await page.getByRole('button', { name: defaultPrompt.name, exact: true }).click();
    await page.getByRole('tab', { name: 'Action instructions', exact: true }).click();
    await page.getByRole('tabpanel', { name: 'Action instructions' }).getByText('Regenerate', { exact: true }).click();
  }
  const before = page.getByRole('textbox', { name: 'Before previous responses' });
  const after = page.getByRole('textbox', { name: 'After previous responses' });
  const guidance = page.getByRole('textbox', { name: 'With player guidance' });
  const assembly = page.getByText('How the message is assembled', { exact: true });
  const withoutReplies = page.getByText('Without previous replies', { exact: true });
  await composer.fill(draft);
  for (const [index, theme] of themeSchema.options.entries()) {
    await setTheme(theme);
    await navigateWorkspace(page, 'Story');
    const widths = index % 2 === 0 ? [1280, 390] : [390, 1280];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      if (width === widths[0]) {
        let release = () => {};
        const gate = new Promise<void>(resolve => { release = resolve; });
        await page.route('**/regeneration-draft', async route => {
          await gate;
          await route.continue();
        }, { times: 1 });
        const positions = () => Promise.all([dialog.boundingBox(), submit.boundingBox(), close.boundingBox()]);
        let loading;
        try {
          await options.press('Enter');
          await expect(dialog.getByText('Loading guidance…')).toBeVisible();
          await expect(submit).toBeDisabled();
          await expect(close).toBeEnabled();
          loading = await positions();
        } finally {
          release();
        }
        await expect(field).toBeEditable();
        await expect(submit).toBeEnabled();
        expect(await positions()).toEqual(loading);
      } else {
        await options.press('Enter');
        await expect(field).toBeEditable();
      }
      await expect(field).toBeInViewport({ ratio: 1 });
      await expect(include).toBeChecked();
      const fieldBounds = (await field.boundingBox())!;
      const includeBounds = (await include.boundingBox())!;
      const submitBounds = (await submit.boundingBox())!;
      const closeBounds = (await close.boundingBox())!;
      expect(includeBounds.y).toBeGreaterThanOrEqual(fieldBounds.y + fieldBounds.height);
      expect(submitBounds.y).toBe(closeBounds.y);
      expect(closeBounds.x + closeBounds.width).toBeLessThan(submitBounds.x);
      expect(submitBounds.x + submitBounds.width).toBeCloseTo(fieldBounds.x + fieldBounds.width, 0);
      await expect(field).toHaveAttribute('placeholder', 'What should this version keep or change?');
      await expect(include).toHaveAccessibleDescription(/shows the model earlier replies for this turn/i);
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('heading', { level: 2 })).toBeFocused();
      await field.fill('Temporary directions');
      await expect(field).toHaveAccessibleDescription('≈ 2 tok.');
      await dialog.screenshot({ path: testInfo.outputPath(`guidance-${theme}-${width}.png`) });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(options).toBeFocused();
      await expect(composer).toHaveValue(draft);
    }
    await editInstructions();
    await expect(before).toHaveValue(bundledFraming.before);
    await expect(after).toHaveValue(bundledFraming.after);
    await expect(guidance).toHaveValue(bundledFraming.guidance);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await after.scrollIntoViewIfNeeded();
      await expect(after).toBeInViewport();
      await expect(after).toHaveAccessibleDescription(/≈ [1-9][\d,]* tok\./);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`regenerate-preset-${theme}-${width}.png`) });
      await expect(withoutReplies).toBeHidden();
      await assembly.press('Enter');
      await expect(withoutReplies).toBeVisible();
      await withoutReplies.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`regeneration-reference-${theme}-${width}.png`) });
      await assembly.press('Enter');
    }
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await navigateWorkspace(page, 'Story');
  }
  await editInstructions();
  for (const [section, instruction] of [
    ['Continue', 'Continuation instruction'],
    ['Impersonate', 'Impersonation instruction'],
    ['Opening scene', 'Opening scene instruction'],
  ]) {
    const heading = page.getByRole('tabpanel', { name: 'Action instructions' }).getByText(section, { exact: true });
    await heading.click();
    const input = page.getByRole('textbox', { name: instruction, exact: true });
    await input.scrollIntoViewIfNeeded();
    await expect(input).toHaveAccessibleDescription(/≈ [1-9][\d,]* tok\./);
    await heading.click();
  }
  await before.fill('Earlier replies:');
  await after.fill('Pick another route.');
  await guidance.fill('Keep {{guidance}}');
  await expect(before).toHaveAccessibleDescription(/≈ 3 tok\./);
  await expect(after).toHaveAccessibleDescription(/≈ 4 tok\./);
  await expect(guidance).toHaveAccessibleDescription(/≈ 5 tok\./);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(before).toHaveCount(0);
  const exported = await page.request.get('/api/library/prompts/default/export').then(response => response.json());
  const custom = { before: 'Earlier replies:', after: 'Pick another route.', guidance: 'Keep {{guidance}}' };
  expect(exported.regenerationInstructions).toEqual(custom);
  const restoredName = 'Restored regeneration preset';
  await page.locator('input[type=file][accept=".json"]').setInputFiles({
    name: 'prompt.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...exported, name: restoredName })),
  });
  await expect(page.getByRole('button', { name: restoredName, exact: true })).toBeVisible();
  const saved: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  expect(saved.prompts.find(prompt => prompt.name === restoredName)?.regenerationInstructions).toEqual(custom);
  await navigateWorkspace(page, 'Story');
  await options.click();
  await expect(field).toHaveValue('Temporary directions');
  await field.fill('the bell, {{char}}.');
  await page.route('**/turns/*/regenerate', route => route.fulfill({
    status: 409, json: { message: 'Synthetic revision conflict' },
  }), { times: 1 });
  await dialog.getByRole('button', { name: 'Regenerate', exact: true }).click();
  const warning = page.getByRole('dialog', { name: 'Warning' });
  await expect(warning).toContainText('Synthetic revision conflict');
  await warning.getByText('Synthetic revision conflict').click();
  await page.keyboard.press('Control+Enter');
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(field).toHaveValue('the bell, {{char}}.');
  expect(await calls()).toEqual([]);
  await dialog.getByRole('button', { name: 'Regenerate', exact: true }).click();
  await expect(turn.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  await expect(composer).toHaveValue(draft);
  const dispatched = await calls();
  expect(dispatched).toHaveLength(1);
  expect(dispatched[0].body.messages).toContainEqual({ role: 'user',
    content: 'Earlier replies:\n\n1. The ferry arrives.\n\nPick another route.\n\nKeep the bell, {{char}}.' });
  expect((await state()).generations[0].request?.body).toEqual(dispatched[0].body);
});

test('excludes previous swipes from the right arrow and honors the dialog preference after editing player input', async ({ page }) => {
  const { chatId, calls, state, write } = await setupScene(page);
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  await write('/api/library/default', { revision: library.revision, kind: 'prompts', data: {
    name: 'Current scene', blocks: [
      { id: 'history', kind: 'marker', name: 'Messages', marker: 'messages', role: 'system', enabled: true },
      { id: 'after', kind: 'text', name: 'Style', role: 'system', text: 'Write in past tense.', enabled: true },
    ],
  } }, 'PUT');
  await write(`/api/__test/transcripts/${chatId}`, { revision: (await state()).revision,
    turns: [{ user: 'I boarded the ferry.', assistant: 'The ferry sailed.', complete: true }] }, 'PUT');
  await page.reload();
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const options = turn.getByRole('button', { name: 'Regenerate…', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Regenerate', exact: true });
  const include = dialog.getByRole('checkbox', { name: 'Include previous swipes' });
  const field = dialog.getByRole('textbox');
  const submit = dialog.getByRole('button', { name: 'Regenerate', exact: true });
  const next = turn.getByRole('button', { name: 'Next response' });
  const previous = turn.getByRole('button', { name: 'Previous response' });
  const version = turn.getByRole('textbox', { name: 'Response version' });
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const current = 'I stayed on the dock.';
  const draft = 'A draft for my next turn.';
  await composer.fill(draft);
  await turn.getByRole('button', { name: 'Edit input' }).click();
  await page.getByLabel('Edit user text').fill(current);
  await page.getByRole('button', { name: 'Save edit' }).click();
  await expect(turn).toContainText(current);
  await expect(composer).toHaveValue(draft);
  const first = 'The ferry sailed.', reply = 'The lantern flickers. 🕯';
  const swipes = [first];
  const formatSwipes = () => [
    defaultRegenerationInstructions.before,
    ...swipes.map((text, i) => `${i + 1}. ${text}`),
    defaultRegenerationInstructions.after,
  ].join('\n\n');
  const guide = (text: string) => 'Follow the player’s guidance for this version, including any parts they want to keep: ' + text;
  async function checkAttempt(action?: string) {
    await expect(version).toHaveValue(String(swipes.length + 1));
    await expect(options).toBeEnabled();
    const requests = await calls();
    expect(requests).toHaveLength(swipes.length);
    expect(requests.at(-1)?.body.messages).toEqual([
      { role: 'user', content: current },
      ...(action ? [{ role: 'user', content: action }] : []),
      { role: 'system', content: 'Write in past tense.' },
    ]);
    swipes.push(reply);
    expect((await state()).turns[0].variants?.map(variant => variant.text)).toEqual(swipes);
    await expect(composer).toHaveValue(draft);
  }
  await expect(version).toHaveValue('1');
  await expect(next).toHaveAccessibleDescription('Regenerate response');
  await next.press('Enter');
  await checkAttempt();
  await previous.click();
  await expect(version).toHaveValue('1');
  await expect(turn).toContainText(first);
  await next.click();
  await expect(version).toHaveValue('2');
  expect(await calls()).toHaveLength(1);

  await options.click();
  await expect(include).toBeChecked();
  await include.uncheck();
  await field.fill('Keep the bell.');
  await page.keyboard.press('Escape');
  await options.click();
  await expect(field).toHaveValue('Keep the bell.');
  await page.keyboard.press('Escape');
  await next.click();
  await checkAttempt();
  await page.reload();
  await options.click();
  await expect(include).not.toBeChecked();
  await expect(field).toHaveValue('Keep the bell.');
  await submit.click();
  await checkAttempt(guide('Keep the bell.'));
  await options.click();
  await expect(field).toHaveValue('Keep the bell.');
  const clear = dialog.getByRole('button', { name: 'Clear', exact: true });
  await clear.click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await expect(include).not.toBeChecked();
  await field.press('ControlOrMeta+z');
  await expect(field).toHaveValue('Keep the bell.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await next.click();
  await checkAttempt();

  await previous.click();
  await expect(version).toHaveValue(String(swipes.length - 1));
  await options.click();
  await expect(field).toHaveValue('Keep the bell.');
  await include.check();
  await field.fill('Keep the tide.');
  await submit.click();
  await checkAttempt(formatSwipes() + '\n\n' + guide('Keep the tide.'));
  await next.click();
  await checkAttempt();
  await options.click();
  await expect(include).toBeChecked();
  await expect(field).toHaveValue('Keep the tide.');
  await clear.click();
  await expect(include).toBeChecked();
  await submit.click();
  await checkAttempt(formatSwipes());
  await page.reload();
  await options.click();
  await expect(field).toBeEditable();
  await expect(field).toHaveValue('');
});

test('shares guidance across browsers until a new turn is accepted, even if the new turn is later deleted', async ({ page, browser }) => {
  const { chatId, calls } = await setupScene(page, 'The ferry arrives.');
  const { options, field, close, read } = guidanceEditor(page, chatId);
  const readText = async () => (await read()).text;
  const directions = 'Have Mira hesitate.\nDo not reveal her secret.';
  const revised = 'Have Mira hesitate before answering.';
  // Share the sign-in and selected branch only, before either browser has a draft.
  const phone = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 } });
  try {
    await options.click();
    await field.fill(directions);
    await close.click();
    await expect.poll(readText).toBe(directions);
    const other = await phone.newPage();
    await other.goto(page.url());
    const editor = guidanceEditor(other, chatId);
    await editor.options.click();
    await expect(editor.field).toHaveValue(directions);
    await editor.field.fill(revised);
    await editor.close.click();
    await expect.poll(readText).toBe(revised);
    await options.click();
    await expect(field).toHaveValue(revised);
    await close.click();
  } finally {
    await phone.close();
  }
  expect(await calls()).toHaveLength(0);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect.poll(calls).toHaveLength(1);
  await options.click();
  await expect(field).toHaveValue(revised);
  await close.click();

  await page.getByLabel('Your next turn').fill('I wait on the dock.');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const second = page.getByRole('article', { name: 'Turn 2', exact: true });
  await second.getByRole('button', { name: 'Regenerate…', exact: true }).click();
  await expect(field).toBeEditable();
  await expect(field).toHaveValue('');
  await field.fill('A different direction.');
  await close.click();
  await expect.poll(readText).toBe('A different direction.');
  await second.getByRole('button', { name: 'More turn actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete turn', exact: true }).click();
  await page.getByRole('dialog', { name: 'Delete turn 2?', exact: true }).getByRole('button', { name: 'Delete turn', exact: true }).click();
  await expect(second).toHaveCount(0);
  await options.click();
  await expect(field).toBeEditable();
  await expect(field).toHaveValue('');
  expect(await readText()).toBe('');
  const requests = await calls();
  expect(requests).toHaveLength(2);
  for (const { body } of requests) expect(body.messages.some(message => message.content.includes('Have Mira hesitate'))).toBe(false);
});

test('keeps guidance on the source branch while a fork starts with an independent draft', async ({ page }) => {
  const { chatId, calls } = await setupScene(page, 'The ferry arrives.');
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  const { options, field, close } = guidanceEditor(page, chatId);
  await options.click();
  await field.fill('Keep the bell.');
  await close.click();
  await turn.getByRole('button', { name: 'More turn actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Branch', exact: true }).click();
  const fork = page.getByRole('dialog', { name: 'Branch through turn 1' });
  await fork.getByLabel('Branch name').fill('Storm');
  await fork.getByRole('button', { name: 'Create branch' }).click();
  await expect(fork).toHaveCount(0);
  await options.click();
  await expect(field).toBeEditable();
  await expect(field).toHaveValue('');
  await field.fill('Raise the wind.');
  await close.click();
  await openChatTool(page, 'Chat branches');
  const branches = page.getByRole('dialog', { name: 'Chat branches' });
  await branches.getByRole('button', { name: 'Main', exact: true }).click();
  await expect(branches).toHaveCount(0);
  await options.click();
  await expect(field).toHaveValue('Keep the bell.');
  expect(await calls()).toHaveLength(0);
});

for (const action of ['Use saved guidance', 'Save my edits']) {
  test(`resolves concurrent regeneration edits only after choosing “${action}”`, async ({ page }) => {
    const landscape = action === 'Use saved guidance';
    await page.setViewportSize(landscape ? { width: 844, height: 390 } : { width: 320, height: 568 });
    const { chatId, write, calls } = await setupScene(page, 'The ferry arrives.');
    const { options, field, dialog, read, path } = guidanceEditor(page, chatId);
    const local = 'Focus on the sky.';
    const remote = landscape ? 'Focus on the water.' : 'Focus on the water. The distant shore is empty. '.repeat(12).trim();
    const initial = await read();
    await options.click();
    await expect(field).toBeEditable();
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(path, async route => {
      if (route.request().method() === 'PUT') await gate;
      await route.continue();
    });
    try {
      const pending = page.waitForRequest(request => request.url().endsWith(path) && request.method() === 'PUT');
      await field.fill(local);
      await pending;
      if (landscape) await dialog.getByRole('button', { name: 'Close', exact: true }).scrollIntoViewIfNeeded();
      await write(path, { turnId: initial.turnId, baseRevision: initial.revision, text: remote }, 'PUT');
    } finally {
      release();
    }
    const resolve = dialog.getByRole('button', { name: action, exact: true });
    await expect(resolve).toBeEnabled();
    await expect(field).toHaveValue(local);
    await expect(dialog.getByRole('alert')).toContainText(remote);
    // A conflict must be apparent before a click can scroll its buttons into view.
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole('alert')).toBeInViewport({ ratio: 1 });
    if (!landscape) {
      await page.setViewportSize({ width: 568, height: 320 });
      await expect(field).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByRole('alert')).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 });
    }
    await expect(dialog.getByRole('button', { name: 'Regenerate', exact: true })).toBeDisabled();
    expect((await read()).text).toBe(remote);
    await resolve.click();
    const expected = action === 'Use saved guidance' ? remote : local;
    await expect(resolve).toHaveCount(0);
    await expect(field).toHaveValue(expected);
    await expect.poll(async () => (await read()).text).toBe(expected);
    expect(await calls()).toHaveLength(0);
  });
}

test('refreshes guidance when a second client saves during the initial read', async ({ page }) => {
  const { chatId, write, calls } = await setupScene(page, 'The ferry arrives.');
  const { path, field, options, read } = guidanceEditor(page, chatId);
  const initial = await read();
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(path, async route => {
    await gate;
    await route.fulfill({ json: initial });
  }, { times: 1 });
  const pending = page.waitForRequest(path);
  await options.click();
  await pending;
  try {
    await write(path, { turnId: initial.turnId, baseRevision: initial.revision, text: 'Keep the lantern.' }, 'PUT');
  } finally { release(); }
  await expect(field).toHaveValue('Keep the lantern.');
  expect(await calls()).toHaveLength(0);
});

test('recovers from failed guidance reads and saves without starting a generation', async ({ page }) => {
  const { chatId, calls } = await setupScene(page, 'The ferry arrives.');
  const { path, dialog, options, field, read, close } = guidanceEditor(page, chatId);
  const submit = dialog.getByRole('button', { name: 'Regenerate', exact: true });
  const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
  const fail = () => page.route(path, route => route.fulfill({ status: 503, json: { message: 'Synthetic failure' } }), { times: 1 });
  await fail();
  await options.click();
  await expect(retry).toBeEnabled();
  await expect(submit).toBeDisabled();
  await retry.click();
  await expect(field).toBeEditable();
  await fail();
  await field.fill('Preserve the promise.');
  await submit.click();
  await expect(retry).toBeEnabled();
  await expect(field).toHaveValue('Preserve the promise.');
  await expect(submit).toBeDisabled();
  expect((await read()).text).toBe('');
  await close.click();
  await page.reload();
  await expect.poll(async () => (await read()).text).toBe('Preserve the promise.');
  await options.click();
  await expect(field).toHaveValue('Preserve the promise.');
  expect(await calls()).toHaveLength(0);
});

test('a delayed save keeps newer typing and closing during submit never starts a late request', async ({ page }) => {
  const { chatId, calls } = await setupScene(page, 'The ferry arrives.');
  const { path, dialog, options, field, read, close } = guidanceEditor(page, chatId);
  await options.click();
  await expect(field).toBeEditable();
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(path, async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await field.fill('Keep the bell.');
    await expect.poll(async () => (await read()).text).toBe('Keep the bell.');
    await field.fill('Keep the bell, but avoid the fog.');
    await dialog.getByRole('button', { name: 'Regenerate', exact: true }).click();
    await close.click();
    await expect(dialog).toHaveCount(0);
  } finally { release(); }
  await expect.poll(async () => (await read()).text).toBe('Keep the bell, but avoid the fog.');
  await options.click();
  await expect(field).toHaveValue('Keep the bell, but avoid the fog.');
  expect(await calls()).toHaveLength(0);
});

test('keeps saved guidance available when the preset temporarily omits Messages', async ({ page }) => {
  const { chatId, state, write, calls } = await setupScene(page);
  await write(`/api/__test/transcripts/${chatId}`, { revision: (await state()).revision,
    turns: [{ user: 'I wait.', assistant: 'The ferry leaves.', complete: true }] }, 'PUT');
  await page.reload();
  const { path, read, options, dialog, field } = guidanceEditor(page, chatId);
  const initial = await read();
  const text = 'Keep the bell.';
  await write(path, { turnId: initial.turnId, baseRevision: initial.revision, text }, 'PUT');
  async function changePreset(enabled: boolean) {
    const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
    await write('/api/library/default', { revision: library.revision, kind: 'prompts', data: {
      name: 'Current scene', blocks: [
        { id: 'history', kind: 'marker', name: 'Messages', marker: 'messages', role: 'system', enabled },
        { id: 'style', kind: 'text', name: 'Style', role: 'system', text: 'Write in past tense.', enabled: true },
      ],
    } }, 'PUT');
    await page.reload();
  }
  await changePreset(false);
  await options.click();
  await expect(field).toHaveValue(text);
  await expect(field).toBeDisabled();
  await dialog.getByRole('button', { name: 'Regenerate', exact: true }).click();
  await expect.poll(calls).toHaveLength(1);
  await expect(options).toBeEnabled();
  expect((await calls())[0].body.messages).toEqual([{ role: 'system', content: 'Write in past tense.' }]);
  await changePreset(true);
  await options.click();
  await expect(field).toBeEditable();
  await expect(field).toHaveValue(text);
});

async function setSendKey(page: Page, enterKeyBehavior: EnterKeyBehavior) {
  const path = '/api/application/chat-behavior';
  const { revision, settings } = chatBehaviorStatusSchema.parse(await (await page.request.get(path)).json());
  const result = await page.request.put(path, {
    headers: { Origin: new URL(page.url()).origin }, data: { revision, settings: { ...settings, enterKeyBehavior } },
  });
  expect(result.ok(), await result.text()).toBe(true);
  await page.reload();
}

for (const [platform, key] of [['Win32', 'Control+Enter'], ['MacIntel', 'Meta+Enter'], ['Linux x86_64', 'Enter']] as const) {
  test(`the Send shortcut ${key} regenerates with the current guidance instead of sending the composer`, async ({ page }) => {
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', { value }), platform);
    const { chatId, state, calls } = await setupScene(page, 'The ferry arrives.');
    const plain = key === 'Enter';
    await setSendKey(page, plain ? 'enter' : 'ctrl-enter');
    const { options, field, dialog, close, read } = guidanceEditor(page, chatId);
    const composer = page.getByLabel('Your next turn');
    await composer.fill('Keep this draft.');
    await options.click();
    await expect(field).toBeEditable();
    await dialog.getByRole('checkbox').uncheck();
    await field.fill('Keep the bell.');
    await field.press(plain ? 'Shift+Enter' : 'Enter');
    await expect(field).toHaveValue('Keep the bell.\n');
    const modifiers = { ctrlKey: key === 'Control+Enter', metaKey: key === 'Meta+Enter' };
    for (const ignored of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
      await field.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ...modifiers, ...ignored });
    }
    await field.pressSequentially('Add fog.');
    await field.press(key);
    await expect(dialog).toHaveCount(0);
    await expect(options).toBeEnabled();
    const guidance = 'Keep the bell.\nAdd fog.';
    expect((await read()).text).toBe(guidance);
    const requests = await calls();
    expect(requests).toHaveLength(1);
    expect(requests[0].body.messages.some(message => message.content.includes(guidance))).toBe(true);
    expect(requests[0].body.messages.some(message => message.content.includes('The ferry arrives.'))).toBe(false);
    expect((await state()).turns).toHaveLength(1);
    await expect(composer).toHaveValue('Keep this draft.');

    // The heading initially has focus. Reusing saved guidance needs no click in the field.
    await options.click();
    await expect(field).toHaveValue(guidance);
    await expect(dialog.getByRole('heading')).toBeFocused();
    // Clicking the explanatory text can move focus away from every form control.
    if (key === 'Control+Enter') await dialog.getByText(/Shows the model earlier replies/).click();
    await page.keyboard.press(key);
    await expect(dialog).toHaveCount(0);
    await expect(options).toBeEnabled();
    await options.click();
    await expect(field).toHaveValue(guidance);
    await close.press('Enter');
    await expect(dialog).toHaveCount(0);
    expect(await calls()).toHaveLength(2);
    expect((await state()).turns[0].variants).toHaveLength(3);
    await expect(composer).toHaveValue('Keep this draft.');
  });
}

for (const mode of ['button-only', 'phone'] as const) {
  test(`preserves newlines in regeneration guidance with ${mode} input`, async ({ page }) => {
    if (mode === 'phone') await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { value: 'iPhone Mobile' }));
    const { chatId, calls } = await setupScene(page, 'The ferry arrives.');
    await setSendKey(page, mode === 'phone' ? 'enter' : 'button-only');
    const { options, field, close } = guidanceEditor(page, chatId);
    await options.click();
    await field.fill('Keep the bell.');
    await field.press('Enter');
    await expect(field).toHaveValue('Keep the bell.\n');
    await field.press('Control+Enter');
    await close.click();
    expect(await calls()).toHaveLength(0);
  });
}
