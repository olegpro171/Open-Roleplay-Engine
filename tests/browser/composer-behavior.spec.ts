import { navigateWorkspace } from './workspace-navigation';
import { expect, devices, type Page } from '@playwright/test';
import { test } from './appearance-test';
import { newLorebook } from '../../src/shared/lorebook';
import { themeSchema } from '../../src/shared/appearance';
import { chatBehaviorStatusSchema, type EnterKeyBehavior } from '../../src/shared/chat-behavior';

const headers = { Origin: 'http://127.0.0.1:4173' };
const url = '/api/application/chat-behavior';
async function status(page: Page) {
  return chatBehaviorStatusSchema.parse(await page.request.get(url).then(response => response.json()));
}
async function preference(page: Page, enterKeyBehavior: EnterKeyBehavior) {
  const current = await status(page);
  const response = await page.request.put(url, { headers, data: { revision: current.revision, settings: { enterKeyBehavior } } });
  expect(response.ok(), await response.text()).toBe(true);
}
async function setup(page: Page, withLorebook = false) {
  const session = await page.request.get('/api/session').then(response => response.json());
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const initial = await status(page);
  await preference(page, 'ctrl-enter');
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  await page.request.post('/__test/mode', { data: { mode: 'normal' } });
  const library = await page.request.get('/api/library').then(response => response.json());
  const connection = await page.request.post('/api/library', { headers, data: {
    revision: library.revision, kind: 'connections', data: { name: `Keyboard ${test.info().testId}`, endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} },
  } });
  expect(connection.ok()).toBe(true);
  const connectionId = (await connection.json()).id;
  let lorebookId: string | undefined;
  if (withLorebook) {
    const { revision } = await page.request.get('/api/library').then(response => response.json());
    const book = await page.request.post('/api/library', { headers, data: {
      revision, kind: 'lorebooks', data: { ...newLorebook(), name: 'Tower atlas' },
    } });
    expect(book.ok(), await book.text()).toBe(true);
    lorebookId = (await book.json()).id;
  }
  const chat = await page.request.post('/api/chats', { headers, data: {
    title: `Keyboard ${test.info().testId}`, connectionId, lorebookId, characterId: null, personaId: null, promptId: 'default', contextPresetId: null, targetInputTokens: 20_000,
  } });
  expect(chat.ok()).toBe(true);
  const id: string = (await chat.json()).id;
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), id);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  return { id, initial };
}
async function settings(page: Page) {
  await navigateWorkspace(page, 'Settings');
  await page.getByRole('navigation', { name: 'Settings categories' }).getByRole('button', { name: 'Chats & presets', exact: true }).click();
  return page.getByRole('region', { name: 'Chat behavior', exact: true });
}
async function story(page: Page) {
  await navigateWorkspace(page, 'Story');
}

test('editing a turn in the composer keeps the shared draft independent', async ({ page, context }) => {
  const { id, initial } = await setup(page);
  const composer = page.getByLabel('Your next turn');
  const original = 'The keeper watches the tower.';
  const form = page.locator('form.composer');
  try {
    const { revision } = await page.request.get(`/api/chats/${id}`).then(response => response.json());
    const seeded = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision, turns: [
      { user: 'I wait.', assistant: original, complete: true },
    ] } });
    expect(seeded.ok()).toBe(true);
    await composer.fill('My next move.');
    await expect(composer).toHaveAccessibleDescription('');
    const more = form.getByRole('button', { name: 'Composer actions' });
    const impersonate = form.getByRole('menuitem', { name: 'Impersonate' });
    const before = await more.boundingBox();
    const edit = page.getByRole('button', { name: 'Edit response', exact: true });
    await edit.click();
    const field = form.getByLabel('Edit assistant text');
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(original);
    await expect(composer).toBeHidden();
    await field.fill('A private edit.');
    await expect(field).toHaveAccessibleDescription('');
    await expect(more).toBeVisible();
    expect(await more.boundingBox()).toEqual(before);
    await more.press('ArrowDown');
    await expect(impersonate).toBeVisible();
    await expect(impersonate).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(impersonate).toBeHidden();
    await expect(more).toBeFocused();
    await expect(field).toHaveValue('A private edit.');
    await expect(form.getByText(original, { exact: true })).toBeVisible();
    await expect(page.getByRole('article').getByText(original, { exact: true })).toBeVisible();
    const other = await context.newPage();
    await other.goto('/');
    const otherDraft = other.getByLabel('Your next turn');
    await expect(otherDraft).toHaveValue('My next move.');
    await otherDraft.fill('A newer shared draft.');
    await expect.poll(async () => (await page.request.get(`/api/chats/${id}/draft`).then(response => response.json())).text).toBe('A newer shared draft.');
    await expect(field).toHaveValue('A private edit.');
    await field.press('End');
    await field.pressSequentially(' Secret edit addition.');
    await form.getByRole('button', { name: 'Cancel edit' }).click();
    await expect(composer).toHaveValue('A newer shared draft.');
    await expect(composer).toHaveAccessibleDescription('');
    await expect(composer).toBeFocused();
    await composer.press('ControlOrMeta+z');
    await expect(composer).toHaveValue('A newer shared draft.');
    await more.click();
    await expect(impersonate).toBeEnabled();
    await impersonate.press('Escape');
    await edit.click();
    await expect(field).toHaveValue(original);
    await field.fill('The keeper waves.');
    await form.getByRole('button', { name: 'Save edit' }).click();
    await expect(composer).toHaveValue('A newer shared draft.');
    await expect(other.getByRole('article').getByText('The keeper waves.', { exact: true })).toBeVisible();
    await more.click();
    await expect(impersonate).toBeEnabled();
    const saved = await page.request.get(`/api/chats/${id}`).then(response => response.json());
    expect(saved.turns).toHaveLength(1);
    expect(saved.generations).toHaveLength(0);
  } finally { await preference(page, initial.settings.enterKeyBehavior); }
});

for (const width of [1440, 390]) test(`keeps the transcript anchored when switching composer modes at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  const { id, initial } = await setup(page, width === 390);
  try {
    const { revision } = await page.request.get(`/api/chats/${id}`).then(response => response.json());
    const seeded = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision, turns: [
      { user: 'I approach the tower.', assistant: 'The lantern casts a thin shadow.\n'.repeat(60), complete: true },
      { user: 'I wait.', assistant: 'The keeper waves.', complete: true },
    ] } });
    expect(seeded.ok()).toBe(true);
    const draft = page.getByLabel('Your next turn');
    const editor = page.getByLabel('Edit assistant text');
    const transcript = page.locator('.transcript');
    const latest = page.getByRole('article', { name: 'Turn 2', exact: true });
    const edit = latest.getByRole('button', { name: 'Edit response', exact: true });
    const cancel = page.getByRole('button', { name: 'Cancel edit', exact: true });
    const bottomGap = () => transcript.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
    const longText = 'I listen to the wind rising outside.\n'.repeat(24);
    await draft.fill(longText);
    await expect.poll(bottomGap).toBeLessThan(2);
    // A click retry during composer reflow must not scroll on the reader's behalf.
    await edit.click({ scroll: 'none' });
    await expect(editor).toHaveValue('The keeper waves.');
    await expect(page.getByText('Saving a history edit starts fresh lore activation history for this chat.')).toBeHidden();
    await expect.poll(bottomGap).toBeLessThan(2);
    await cancel.click();
    await expect(draft).toHaveValue(longText);
    await expect.poll(bottomGap).toBeLessThan(2);

    await draft.clear();
    await edit.click({ scroll: 'none' });
    await editor.fill(longText.trimEnd());
    await page.getByRole('button', { name: 'Save edit', exact: true }).click();
    await expect(draft).toHaveValue('');
    await expect.poll(bottomGap).toBeLessThan(2);
    await edit.click({ scroll: 'none' });
    await expect(editor).toHaveValue(longText.trimEnd());
    await expect.poll(bottomGap).toBeLessThan(2);
    await editor.press((await cancel.getAttribute('aria-keyshortcuts'))!);
    await expect(draft).toHaveValue('');
    await expect.poll(bottomGap).toBeLessThan(2);

    const readPosition = () => transcript.evaluate(node => node.scrollTop);
    await transcript.evaluate(node => { node.scrollTop = 300; });
    await expect(page.getByRole('button', { name: 'Latest turn' })).toBeVisible();
    // Invoke the turn control without the test runner scrolling it into view first.
    await edit.evaluate((button: HTMLButtonElement) => button.click());
    await expect(editor).toBeFocused();
    await expect.poll(readPosition).toBe(300);
    await cancel.click();
    await expect(draft).toHaveValue('');
    await expect.poll(readPosition).toBe(300);
  } finally { await preference(page, initial.settings.enterKeyBehavior); }
});

for (const width of [1440, 390]) test(`scales open turn editors without losing their draft at ${width}px`, async ({ page, setAppearance }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  const { id, initial } = await setup(page);
  try {
    const { revision } = await page.request.get(`/api/chats/${id}`).then(response => response.json());
    const seeded = await page.request.put(`/api/__test/transcripts/${id}`, { headers, data: { revision, turns: [
      { user: 'The traveller asks about the tower.', assistant: 'The keeper points up the hill.', complete: true },
    ] } });
    expect(seeded.ok(), await seeded.text()).toBe(true);
    const draft = 'The traveller stops to listen.\n'.repeat(5);
    for (const [action, label] of [['Edit input', 'Edit user text'], ['Edit response', 'Edit assistant text']]) {
      await setAppearance({ theme: 'dark', chatTextScale: 90 });
      await page.getByRole('button', { name: action, exact: true }).click();
      const editor = page.getByRole('textbox', { name: label, exact: true });
      await editor.fill(draft);
      for (const [scale, fontSize] of [[90, '14.4px'], [100, '16px'], [110, '17.6px'], [120, '19.2px']] as const) {
        await setAppearance({ chatTextScale: scale });
        await expect(editor).toHaveCSS('font-size', fontSize);
        await expect(editor).toHaveValue(draft);
        await expect.poll(() => editor.evaluate(field => field.scrollHeight <= field.clientHeight + 1)).toBe(true);
      }
      for (const theme of themeSchema.options) {
        await setAppearance({ theme });
        const form = page.locator('form.composer');
        const more = form.getByRole('button', { name: 'Composer actions' });
        await more.click();
        await expect(form.getByRole('menuitem', { name: 'Impersonate' })).toBeDisabled();
        await form.screenshot({ path: testInfo.outputPath(`${action}-${theme}.png`) });
        await page.keyboard.press('Escape');
        await expect(editor).toHaveValue(draft);
      }
      await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
      await expect(page.getByLabel('Your next turn')).toHaveCSS('font-size', '19.2px');
    }
  } finally {
    await preference(page, initial.settings.enterKeyBehavior);
  }
});

test('reflows an unchanged multiline draft as the window narrows, shortens and expands', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { initial } = await setup(page);
  try {
    const composer = page.getByRole('textbox', { name: 'Your next turn' });
    const paragraph = 'I lift the lantern and watch the ferry drift past the far bank. '.repeat(5).trim();
    const draft = paragraph + '\n\n' + paragraph;
    await composer.fill(draft);
    const height = () => composer.evaluate(field => field.clientHeight);
    const scrollRange = () => composer.evaluate(field => field.scrollHeight - field.clientHeight);
    await expect.poll(scrollRange).toBeLessThanOrEqual(1);
    const wideHeight = await height();

    await page.setViewportSize({ width: 930, height: 900 });
    await expect.poll(height).toBeGreaterThan(wideHeight);
    await expect.poll(scrollRange).toBeLessThanOrEqual(1);
    const narrowHeight = await height();

    await page.setViewportSize({ width: 930, height: 320 });
    await expect.poll(height).toBeLessThan(narrowHeight);
    await expect.poll(scrollRange).toBeGreaterThan(1);

    await page.setViewportSize({ width: 930, height: 900 });
    await expect.poll(height).toBe(narrowHeight);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(height).toBe(wideHeight);
    await expect.poll(scrollRange).toBeLessThanOrEqual(1);
    await expect(composer).toHaveValue(draft);
  } finally { await preference(page, initial.settings.enterKeyBehavior); }
});

test('keeps horizontal scrolling out of the chat composer', async ({ page, setAppearance }, testInfo) => {
  const { initial } = await setup(page);
  const composer = page.getByLabel('Your next turn');
  try {
    for (const theme of themeSchema.options) {
      await setAppearance({ theme, chatTextScale: 100 });
      for (const width of [1440, 801, 800, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(composer).toHaveValue('');
        await expect(composer).toHaveCSS('font-size', '16px');
        await expect(composer).toHaveCSS('overflow-x', 'hidden');
        await page.locator('form.composer').screenshot({ path: testInfo.outputPath(`composer-${theme}-${width}.png`) });

        await composer.fill('LongDraftWord'.repeat(200) + '\nMore text');
        // The caret should reveal the final line with its padding intact.
        await expect.poll(() => composer.evaluate(field => field.scrollHeight - field.scrollTop - field.clientHeight)).toBeLessThan(2);
        expect(await composer.evaluate(field => field.scrollTop > 0 && field.scrollWidth === field.clientWidth),
          `long draft in ${theme} at ${width}px`).toBe(true);
        await composer.fill('I wait for the last note to fade. From the back of the room, someone calls for another song.\n\nI turn toward the stage. The band is watching, ready for my cue.');
        await page.locator('form.composer').screenshot({ path: testInfo.outputPath(`expanded-${theme}-${width}.png`) });
        await composer.clear();
      }
    }
  } finally {
    await preference(page, initial.settings.enterKeyBehavior);
  }
});

for (const width of [1440, 390]) test(`saves keyboard modes, retains failed drafts, and shares committed behavior at ${width}px`, async ({ page, context }, testInfo) => {
  await page.setViewportSize({ width, height: 900 });
  const { id, initial } = await setup(page);
  const composer = page.getByLabel('Your next turn');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const region = await settings(page);
  try {
    const enterOptions = region.getByRole('group', { name: 'Enter key behavior', exact: true });
    await expect(enterOptions.getByRole('radio', { name: /^Send with Ctrl/ })).toBeChecked();
    await page.route(`**${url}`, route => route.request().method() === 'PUT'
      ? route.fulfill({ status: 500, json: { message: 'Synthetic behavior save failure.' } }) : route.continue());
    await region.getByRole('radio', { name: /^Use Send button only/ }).check();
    const saveFailure = region.getByRole('alert').filter({ hasText: 'Synthetic behavior save failure.' });
    await expect(saveFailure).toBeVisible();
    await expect(region.getByRole('radio', { name: /^Use Send button only/ })).toBeChecked();
    expect((await status(page)).settings.enterKeyBehavior).toBe('ctrl-enter');
    await page.unroute(`**${url}`);
    await saveFailure.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect.poll(async () => (await status(page)).settings.enterKeyBehavior).toBe('button-only');
    await expect(saveFailure).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('chat-behavior.png') });
    expect(await region.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await story(page);
    await composer.fill('Button only');
    await composer.press('Enter');
    await expect(composer).toHaveValue('Button only\n');
    await composer.press('Control+Enter');
    await composer.press('Meta+Enter');
    expect((await page.request.get(`/api/chats/${id}`).then(r => r.json())).turns).toHaveLength(0);
    await composer.fill('Keep this unsent draft.');

    await settings(page);
    // A competing save is reconciled automatically before the selected mode commits.
    await preference(page, 'ctrl-enter');
    await region.getByRole('radio', { name: /^Send with Enter/ }).check();
    await expect.poll(async () => (await status(page)).settings.enterKeyBehavior).toBe('enter');
    await story(page);
    await expect(composer).toHaveValue('Keep this unsent draft.');
    await expect(send).toHaveAttribute('title', 'Send (Enter)');
    await composer.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(field.value.length, field.value.length));
    await composer.press('Shift+Enter');
    await expect(composer).toHaveValue('Keep this unsent draft.\n');
    // Synthetic IME and held-key events exercise the real composer handler.
    for (const event of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      await composer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ...event });
    }
    expect((await page.request.get(`/api/chats/${id}`).then(r => r.json())).turns).toHaveLength(0);
    await composer.press('Enter');
    await expect(composer).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();
    const saved = await page.request.get(`/api/chats/${id}`).then(r => r.json());
    expect(saved.turns).toHaveLength(1);
    expect(saved.turns[0].user.text).toBe('Keep this unsent draft.');
    // Turn editors use the same preference and retain the draft after rejection.
    await page.getByRole('button', { name: 'Edit input', exact: true }).click();
    const editor = page.getByLabel('Edit user text');
    await editor.fill('Edited');
    await editor.press('Shift+Enter');
    await page.keyboard.type('Second paragraph.');
    const editedInput = 'Edited\nSecond paragraph.';
    await expect(editor).toHaveValue(editedInput);
    const editRoute = `**/api/chats/${id}/turns/*/user`;
    let attempts = 0;
    await page.route(editRoute, route => {
      attempts++;
      return route.fulfill({ status: 422, json: { message: 'Synthetic turn edit rejection.' } });
    });
    await editor.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', repeat: true });
    await expect(editor).toHaveValue(editedInput);
    await editor.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: 'Synthetic turn edit rejection.' })).toBeVisible();
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
    await expect(editor).toHaveValue(editedInput);
    expect(attempts).toBe(1);
    await page.unroute(editRoute);
    await expect(editor).toBeEditable();
    await editor.press('Enter');
    await expect(editor).toHaveCount(0);
    expect((await page.request.get(`/api/chats/${id}`).then(r => r.json())).turns[0].user.text).toBe(editedInput);

    await settings(page);
    await region.getByRole('radio', { name: /^Send with Ctrl/ }).check();
    await expect.poll(async () => (await status(page)).settings.enterKeyBehavior).toBe('ctrl-enter');
    await story(page);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toHaveAttribute('title', /^Continue \(Ctrl(?: \/ ⌘)? \+ Enter\)$/);
    await page.getByRole('button', { name: 'Edit response', exact: true }).click();
    const responseEditor = page.getByLabel('Edit assistant text');
    await responseEditor.fill('An edited reply.');
    await responseEditor.press('Enter');
    await expect(responseEditor).toHaveValue('An edited reply.\n');
    await responseEditor.press('Control+Enter');
    await expect(responseEditor).toHaveCount(0);
    expect((await page.request.get(`/api/chats/${id}`).then(r => r.json())).turns[0].assistant.text).toBe('An edited reply.');
    await composer.fill('Ctrl sends this.');
    await composer.press('Enter');
    await expect(composer).toHaveValue('Ctrl sends this.\n');
    await page.request.post('/__test/mode', { data: { mode: 'hold' } });
    await composer.evaluate(field => {
      for (let press = 0; press < 2; press++) field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await expect(composer).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await composer.fill('Keep next message.');
    await composer.press('Control+Enter');
    await composer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, repeat: true });
    await page.request.post('/__test/finish');
    await expect(page.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();
    await expect(composer).toHaveValue('Keep next message.');
    expect((await page.request.get(`/api/chats/${id}`).then(r => r.json())).turns).toHaveLength(2);

    // A lost send response retains exact text; explicit shortcut retry recovers it.
    await page.request.post('/__test/mode', { data: { mode: 'normal' } });
    await page.route(`**/api/chats/${id}/turns`, route => route.abort('connectionrefused'));
    await composer.press('Control+Enter');
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
    await expect(send).toBeEnabled();
    await expect(composer).toHaveValue('Keep next message.');
    await page.unroute(`**/api/chats/${id}/turns`);
    await composer.press('Control+Enter');
    await expect(composer).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();

    if (await page.evaluate(() => /Mac/.test(navigator.platform))) {
      await composer.fill('Command sends on Mac too.');
      await composer.press('Meta+Enter');
      await expect(composer).toHaveValue('');
      await expect(page.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();
      expect((await page.request.get(`/api/chats/${id}`).then(r => r.json())).turns).toHaveLength(4);
    }

    const observer = await context.newPage();
    await observer.goto('/');
    await expect(observer.getByLabel('Your next turn')).toBeVisible();
    await preference(page, 'button-only');
    await expect(observer.getByRole('button', { name: 'Continue', exact: true })).toHaveAttribute('title', 'Continue');
    await observer.close();
    const lastTurn = page.getByRole('article', { name: /^Turn / }).last();
    await lastTurn.getByRole('button', { name: 'Edit response', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save edit', exact: true })).toHaveAttribute('title', 'Save edit');
    await responseEditor.fill('Still editing.');
    await responseEditor.press('Control+Enter');
    await responseEditor.press('Enter');
    await expect(responseEditor).toHaveValue('Still editing.\n');
    await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
    await preference(page, 'enter');
    await page.route(`**${url}`, route => route.request().method() === 'GET'
      ? route.fulfill({ status: 500, json: { message: 'Synthetic behavior load failure.' } }) : route.continue());
    await page.reload();
    const review = page.getByRole('button', { name: 'Application warnings', exact: true });
    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    await review.click();
    await expect(warning).toContainText('Sending shortcuts are disabled');
    await page.keyboard.press('Escape');
    await composer.fill('Recover settings safely.');
    await composer.press('Enter');
    await expect(composer).toHaveValue('Recover settings safely.\n');
    await expect(send).toHaveAttribute('title', 'Send');
    await page.unroute(`**${url}`);
    await review.click();
    await warning.getByRole('button', { name: 'Retry loading', exact: true }).click();
    await expect(warning).toHaveCount(0);
    await expect(send).toHaveAttribute('title', 'Send (Enter)');
  } finally {
    await page.unroute(`**${url}`);
    await page.unroute(`**/api/chats/${id}/turns`);
    await page.request.post('/__test/finish');
    await page.request.post('/__test/mode', { data: { mode: 'normal' } });
    await preference(page, initial.settings.enterKeyBehavior);
  }
});

for (const platform of ['iPhone', 'Android', 'iPad desktop mode'] as const) test.describe(platform, () => {
  const device = platform === 'iPhone' ? devices['iPhone 13'] : platform === 'Android' ? devices['Pixel 7'] : devices['Desktop Safari'];
  test.use({ userAgent: device.userAgent, viewport: device.viewport, isMobile: device.isMobile, hasTouch: device.hasTouch });
  test('Return remains a newline even with Enter-to-send selected', async ({ page }) => {
    if (platform === 'iPad desktop mode') await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
      Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
    });
    const { id, initial } = await setup(page);
    try {
      await preference(page, 'enter');
      await page.reload();
      const composer = page.getByLabel('Your next turn');
      const send = page.getByRole('button', { name: 'Send', exact: true });
      await expect(send).toHaveAttribute('title', 'Send');
      await expect(composer).toHaveAttribute('enterkeyhint', 'enter');
      await composer.fill('A phone paragraph.');
      await composer.press('Enter');
      await expect(composer).toHaveValue('A phone paragraph.\n');
      await composer.dispatchEvent('beforeinput', { inputType: 'insertLineBreak' });
      expect((await page.request.get(`/api/chats/${id}`).then(r => r.json())).turns).toHaveLength(0);
      await send.click();
      await expect(composer).toHaveValue('');
      await expect(page.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: 'Edit input', exact: true }).click();
      const editor = page.getByLabel('Edit user text');
      await editor.fill('A phone edit.');
      await editor.press('Enter');
      await expect(editor).toHaveValue('A phone edit.\n');
      await page.getByRole('button', { name: 'Save edit', exact: true }).click();
      await expect(editor).toHaveCount(0);
      expect((await page.request.get(`/api/chats/${id}`).then(r => r.json())).turns[0].user.text).toBe('A phone edit.');
    } finally { await preference(page, initial.settings.enterKeyBehavior); }
  });
});
