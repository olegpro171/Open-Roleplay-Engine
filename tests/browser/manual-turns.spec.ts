import { expect, type Page } from '@playwright/test';
import { appearanceStatusSchema, themeSchema } from '../../src/shared/appearance';
import { seedTranscript } from '../support/transcript-fixture';
import { test } from './isolated-app';

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Composer actions' })).toBeEnabled();
}

test('writes turns and variants without a connection, preserves the draft and keeps both replies after reopening', async ({ page, browserApp }) => {
  const { store } = browserApp;
  await signIn(page);
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  await composer.fill('Keep this draft.');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Add manual turn' }).click();
  const dialog = page.getByRole('dialog');
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await dialog.getByLabel('Player message (optional)').fill('I knock.');
  const response = dialog.getByLabel('Response');
  await response.fill('Footsteps.');
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  for (const [width, height] of [[1280, 840], [390, 740], [568, 320]]) {
    await page.setViewportSize({ width, height });
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(cancel).toBeInViewport({ ratio: 1 });
    const left = await cancel.boundingBox(), right = await save.boundingBox();
    if (!left || !right) throw new Error('Missing manual turn actions');
    expect(left.x + left.width).toBeLessThan(right.x);
    expect(left.y).toBe(right.y);
    expect(await dialog.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
    await expect(response).toHaveValue('Footsteps.');
  }
  await page.setViewportSize({ width: 1280, height: 840 });
  await save.click();
  const turn = page.getByRole('article', { name: 'Turn 1' });
  await expect(turn).toContainText('MANUAL');
  await expect(turn).toContainText('I knock.');
  await expect(turn).toContainText('Footsteps.');
  await expect(composer).toHaveValue('Keep this draft.');
  await turn.getByRole('button', { name: 'More turn actions' }).click();
  await page.getByRole('menuitem', { name: 'Add response variant' }).click();
  await expect(dialog.getByRole('checkbox', { name: 'Select this variant' })).toBeChecked();
  await dialog.getByLabel('Response').fill('A voice answers.');
  await save.click();
  await expect(turn).toContainText('A voice answers.');
  await expect(turn).not.toContainText('Footsteps.');
  await page.reload();
  await expect(turn).toContainText('A voice answers.');
  await turn.getByRole('button', { name: 'Previous response' }).click();
  await expect(turn).toContainText('Footsteps.');
  await expect(composer).toHaveValue('Keep this draft.');
  expect(store.snapshot().turns[0].variants?.map(item => item.text)).toEqual(['Footsteps.', 'A voice answers.']);
  expect(store.snapshot().generations).toEqual([]);
  expect(await page.request.get('/__test/requests').then(response => response.json())).toEqual([]);
});

test('finishes pending input and keeps an optional swipe unselected on phone', async ({ page, browserApp }) => {
  const { store } = browserApp;
  seedTranscript(store, store.snapshot().revision, 'main', [
    { user: '', assistant: 'The door opens.', complete: true },
    { user: 'Who is there?', assistant: '', complete: false },
  ]);
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page);
  const first = page.getByRole('article', { name: 'Turn 1' });
  const last = page.getByRole('article', { name: 'Turn 2' });
  await last.getByRole('button', { name: 'More turn actions' }).click();
  await page.getByRole('menuitem', { name: 'Write response' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Player message (optional)')).toHaveCount(0);
  await dialog.getByLabel('Response').fill('A guest.');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(last).toContainText('A guest.');
  await expect(last).toContainText('MANUAL');
  await first.getByRole('button', { name: 'More turn actions' }).click();
  await page.getByRole('menuitem', { name: 'Add response variant' }).click();
  await dialog.getByLabel('Response').fill('The door stays closed.');
  await dialog.getByRole('checkbox').uncheck();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(first).toContainText('The door opens.');
  await expect(first).not.toContainText('MANUAL');
  await first.getByRole('button', { name: 'Next response' }).click();
  await expect(first).toContainText('MANUAL');
  await expect(first).toContainText('The door stays closed.');
  expect(store.snapshot().turns).toHaveLength(2);
  expect(store.snapshot().turns[1].user.text).toBe('Who is there?');
});

test('keeps manual reply controls visible in every theme and at narrow widths', async ({ page, browserApp }, testInfo) => {
  const { store } = browserApp;
  store.writeManual('main', { requestId: crypto.randomUUID(), revision: store.snapshot().revision, assistant: 'A single lantern.' });
  await signIn(page);
  const dialog = page.getByRole('dialog');
  for (const theme of themeSchema.options) {
    const current = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(r => r.json()));
    const saved = await page.request.put('/api/application/appearance', { headers: { Origin: browserApp.url },
      data: { revision: current.revision, settings: { ...current.settings, theme } } });
    expect(saved.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const width of [1200, 375]) {
      await page.setViewportSize({ width, height: 808 });
      const turn = page.getByRole('article', { name: 'Turn 1' });
      await expect(turn.getByText('MANUAL')).toBeVisible();
      await turn.getByRole('button', { name: 'More turn actions' }).click();
      const menu = page.getByRole('menuitem', { name: 'Add response variant' });
      await expect(menu).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`${theme}-menu-${width}.png`) });
      await menu.press('Enter');
      await dialog.getByLabel('Response').fill('A second lantern appears.');
      await expect(dialog.getByRole('checkbox')).toBeInViewport();
      await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
      await dialog.screenshot({ path: testInfo.outputPath(`${theme}-variant-${width}.png`) });
      await page.keyboard.press('Escape');
      const discard = page.getByRole('dialog', { name: 'Leave editor?' });
      await expect(discard.getByRole('button', { name: 'Go back' })).toBeInViewport();
      await expect(discard.getByRole('button', { name: 'Leave editor' })).toBeInViewport();
      await discard.screenshot({ path: testInfo.outputPath(`${theme}-discard-${width}.png`) });
      await discard.getByRole('button', { name: 'Leave editor' }).click();
      await page.getByRole('button', { name: 'Composer actions' }).click();
      await page.getByRole('menuitem', { name: 'Add manual turn' }).click();
      await expect(dialog.getByLabel('Player message (optional)')).toBeInViewport();
      await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeInViewport();
      await dialog.screenshot({ path: testInfo.outputPath(`${theme}-turn-${width}.png`) });
      await page.keyboard.press('Escape');
    }
  }
});

test('asks before discarding either part of a manual turn after a concurrent edit', async ({ page, context, browserApp }) => {
  const { store } = browserApp;
  store.writeManual('main', { requestId: crypto.randomUUID(), revision: store.snapshot().revision, assistant: 'A visitor.' });
  await signIn(page);
  const other = await context.newPage();
  await other.goto('/');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Add manual turn' }).click();
  const editor = page.getByRole('dialog', { name: 'Add manual turn' });
  const player = editor.getByLabel('Player message (optional)');
  const assistant = editor.getByLabel('Response');
  await player.fill('I wait.');
  await assistant.fill('The visitor pauses.');
  await other.getByRole('button', { name: 'Edit response', exact: true }).click();
  await other.getByRole('textbox', { name: 'Edit assistant text' }).fill('An old friend.');
  await other.getByRole('button', { name: 'Save edit' }).click();
  await expect(other.getByLabel('Your next turn', { exact: true })).toBeVisible();
  const save = page.waitForResponse('**/api/chats/main/manual-turns');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await save).status()).toBe(409);
  await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(assistant).toBeEditable();

  const discard = page.getByRole('dialog', { name: 'Leave editor?' });
  for (const dismiss of [() => page.keyboard.press('Escape'), () => page.mouse.click(4, 4)]) {
    await dismiss();
    await discard.getByRole('button', { name: 'Go back' }).click();
    await expect(assistant).toHaveValue('The visitor pauses.');
    await expect(player).toHaveValue('I wait.');
  }
  await assistant.clear();
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await discard.getByRole('button', { name: 'Leave editor' }).click();
  await expect(editor).toHaveCount(0);
  expect(store.snapshot().turns.map(turn => turn.assistant.text)).toEqual(['An old friend.']);
  expect(store.snapshot().generations).toHaveLength(0);
});

test('retains manual writing and reuses its command after the acknowledgement is lost', async ({ page, browserApp }) => {
  await signIn(page);
  const path = '**/api/chats/main/manual-turns';
  await page.route(path, async route => {
    const committed = await route.fetch();
    expect(committed.ok()).toBe(true);
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Add manual turn' }).click();
  const editor = page.getByRole('dialog', { name: 'Add manual turn' });
  const save = editor.getByRole('button', { name: 'Save', exact: true });
  await editor.getByLabel('Response').fill('A handwritten opening.');
  await save.click();
  await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(editor.getByLabel('Response')).toHaveValue('A handwritten opening.');
  await save.click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole('article', { name: 'Turn 1' })).toContainText('A handwritten opening.');
  expect(browserApp.store.snapshot().turns).toHaveLength(1);
});
