import { expectComposerInk, type MeasurableTextarea } from './composer-paint';
import { navigateWorkspace } from './workspace-navigation';
import { devices, expect, type Page } from '@playwright/test';
import { themeSchema } from '../../src/shared/appearance';
import type { EnterKeyBehavior } from '../../src/shared/chat-behavior';
import type { RequestBody } from '../../src/shared/contracts';
import { markdownReplyStart, markdownReplyEnd } from '../support/mock-provider';
import { defaultPrompt } from '../../src/shared/library';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { openChatTool, openSidebarPromptPeek, revealRequestJson } from './chat-tools';
import { selectLibraryCategory } from './library-card-helpers';

async function setSendMode(page: Page, f: Awaited<ReturnType<typeof setupScene>>, mode: EnterKeyBehavior) {
  const url = '/api/application/chat-behavior';
  const { revision } = await page.request.get(url).then(response => response.json());
  await f.write(url, { revision, settings: { enterKeyBehavior: mode } }, 'PUT');
  await page.reload();
}

test('drafts, retries with edited guidance, replaces the draft and sends exactly once', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits by the dock.');
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const menu = page.getByRole('button', { name: 'Composer actions' });
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const reply = 'The lantern flickers. 🕯';
  const guidance = 'Stall Mira. Keep {{char}} literal.';
  await composer.fill(guidance);
  await f.setMode('hold');
  await menu.focus();
  await page.keyboard.press('ArrowUp');
  await page.getByRole('menuitem', { name: 'Impersonate' }).press('Enter');
  await expect(panel.getByText('The lantern', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await expect(page.locator('.composer').getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await composer.fill('Ask what she wants.');
  await page.reload();
  await expect(panel.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await expect(composer).toHaveValue('Ask what she wants.');
  await f.write('/__test/finish', {});
  await expect(panel.getByText(reply, { exact: true })).toBeVisible();
  const sent = (await f.calls())[0].body.messages;
  const greeting = sent.findIndex(part => part.role === 'assistant' && part.content === 'Mira waits by the dock.');
  expect(greeting).toBeGreaterThanOrEqual(0);
  expect(sent[greeting + 1]).toEqual({ role: 'user', content: '.' });
  expect(sent.filter(part => part.role === 'user')).toHaveLength(1);
  expect(sent.at(-1)).toEqual({
    role: 'system', content: defaultPrompt.impersonateInstruction?.replaceAll('{{user}}', 'You').replace('{{draft}}', guidance),
  });
  expect((await f.state()).turns).toHaveLength(1);
  await f.setMode('empty');
  await panel.getByRole('button', { name: 'Next suggestion' }).click();
  await expect(panel.getByText('The model returned an empty suggestion.')).toBeVisible();
  await expect(panel.getByText(reply, { exact: true })).toBeVisible();
  // A failed retry leaves the last saved suggestion selected for both Send buttons.
  const originalSize = page.viewportSize()!;
  for (const viewport of [{ width: 320, height: 568 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    await expect(panel.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await expect(panel.getByText(reply, { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(panel.getByRole('status')).toBeInViewport({ ratio: 1 });
    await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize(originalSize);
  await f.setMode('markdown');
  await panel.getByRole('button', { name: 'Next suggestion' }).click();
  await expect(panel.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await expect.poll(async () => (await f.calls()).length).toBe(3);
  await f.write('/__test/finish', {});
  await panel.getByRole('button', { name: 'Previous suggestion' }).click();
  await expect(panel.getByText(reply, { exact: true })).toBeVisible();
  const version = panel.getByRole('textbox', { name: 'Suggestion version', exact: true });
  await expect(version).toHaveValue('1');
  await panel.getByRole('button', { name: 'Next suggestion' }).click();
  await expect(version).toHaveValue('2');
  await expect(panel.getByText(/Mara says/)).toBeVisible();
  await version.fill('1');
  await version.press('Enter');
  await expect(panel.getByText(reply, { exact: true })).toBeVisible();
  expect(await f.calls()).toHaveLength(3);
  expect((await f.calls())[2].body.messages.at(-1)?.content).toContain('Ask what she wants.');
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(reply);
  await expect(panel).toHaveCount(0);
  await page.reload();
  await expect(composer).toHaveValue(reply);
  await expect(panel).toHaveCount(0);
  expect((await f.state()).turns).toHaveLength(1);
  await composer.fill(reply + ' I wait.');
  await f.setMode('normal');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await f.state()).turns.at(-1)?.complete).toBe(true);
  await expect(panel).toHaveCount(0);
  const saved = await f.state();
  expect(saved.turns.map(turn => turn.user.text)).toEqual(['', reply + ' I wait.']);
  expect(await f.calls()).toHaveLength(4);
});

test('a promptly acknowledged suggestion stays in place until Story shows the sent turn', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const suggestion = 'The lantern flickers. 🕯';
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const mainSend = page.locator('.composer').getByRole('button', { name: 'Send', exact: true });
  await expect(mainSend).toBeEnabled();
  const send = panel.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toBeEnabled();
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  const waiting = page.getByRole('status').filter({ hasText: 'Awaiting confirmation…' });
  const before = await panel.boundingBox();
  let releaseSend!: () => void;
  const sendGate = new Promise<void>(resolve => { releaseSend = resolve; });
  await page.route(`**/api/chats/${f.chatId}/turns`, async route => { await sendGate; await route.continue(); });
  try {
    await mainSend.press('Enter');
    await expect(send).toBeDisabled();
    await page.clock.runFor(500);
    await expect(waiting).toHaveCount(0);
    expect(await panel.boundingBox()).toEqual(before);
  } finally {
    releaseSend();
    await page.clock.resume();
  }
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => (await f.state()).turns.at(-1)).toMatchObject({ user: { text: suggestion }, complete: true });
  expect((await f.state()).turns.map(turn => turn.user.text)).toEqual(['', suggestion]);
  expect(await f.calls()).toHaveLength(2);
  await expect(composer).toHaveValue('');
});

test('both Send buttons submit the selected suggestion and clear guidance only on success', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const send = panel.getByRole('button', { name: 'Send', exact: true });
  const suggestion = markdownReplyStart + markdownReplyEnd;
  const draft = 'Wait for a signal from the other shore.';
  const draftPath = `/api/chats/${f.chatId}/draft`;
  const readDraft = () => page.request.get(draftPath).then(response => response.json());

  await page.route('https://example.com/reply.png', route => route.fulfill({ status: 404 }));
  await composer.fill(draft);
  await expect.poll(async () => (await readDraft()).text).toBe(draft);
  await f.setMode('markdown');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  await expect(panel.getByText(/Mara says/)).toBeVisible();
  await f.write('/__test/finish', {});
  await f.setMode('normal');
  await panel.getByRole('button', { name: 'Next suggestion' }).click();
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Previous suggestion' }).click();
  await expect(panel.getByText(/Mara says/)).toBeVisible();

  const submissions: unknown[] = [];
  await page.route(`**/api/chats/${f.chatId}/turns`, async route => {
    submissions.push(route.request().postDataJSON());
    if (submissions.length === 1) return route.fulfill({ status: 503, json: { message: 'Send confirmation unavailable.' } });
    await route.continue();
  });
  await expect(send).toBeEnabled();
  await send.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Send confirmation unavailable.');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(composer).toHaveValue(draft);
  await expect(panel).toBeVisible();
  expect(await f.calls()).toHaveLength(2);
  expect((await f.state()).turns).toHaveLength(1);

  await page.reload();
  await panel.getByRole('button', { name: 'Previous suggestion' }).click();
  await f.setMode('hold');
  await page.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect.poll(async () => (await f.calls()).length).toBe(3);
  expect((await f.state()).turns.at(-1)).toMatchObject({ user: { text: suggestion }, complete: false });
  expect((await f.calls())[2].body.messages.filter(message => message.role === 'user')).toEqual([
    { role: 'user', content: suggestion.split('\n\n![]')[0] },
  ]);
  expect(submissions).toHaveLength(2);
  expect(submissions[1]).toEqual(submissions[0]);
  expect(submissions[1]).toHaveProperty('draft');
  await f.write('/__test/finish', {});
  await expect.poll(async () => (await f.state()).turns.at(-1)?.complete).toBe(true);
  await page.reload();
  await expect(panel).toHaveCount(0);
  await expect(composer).toHaveValue('');
  expect(await readDraft()).toMatchObject({ text: '' });
  expect((await f.state()).turns).toHaveLength(2);
  expect(await f.calls()).toHaveLength(3);
});

for (const { platform, modifier } of [
  { platform: 'MacIntel', modifier: 'Meta' },
  { platform: 'Win32', modifier: 'Control' },
]) test(`sends suggestions and drafts off the composer on ${platform}`, async ({ page }) => {
  const userAgent = devices['Desktop Chrome'].userAgent.replace(/\(.*?\)/, platform === 'MacIntel'
    ? '(Macintosh; Intel Mac OS X 10_15_7)' : '(Windows NT 10.0; Win64; x64)');
  await page.addInitScript(device => {
    Object.defineProperty(navigator, 'platform', { value: device.platform });
    Object.defineProperty(navigator, 'userAgent', { value: device.userAgent });
  }, { platform, userAgent });
  if (platform === 'Win32') await page.setViewportSize({ width: 390, height: 844 });
  const f = await setupScene(page, 'Mira waits.');
  await setSendMode(page, f, 'ctrl-enter');

  const composer = page.getByLabel('Your next turn');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const version = panel.getByLabel('Suggestion version', { exact: true });
  const previous = panel.getByRole('button', { name: 'Previous suggestion' });
  const next = panel.getByRole('button', { name: 'Next suggestion' });
  const send = panel.getByRole('button', { name: 'Send', exact: true });
  const suggestion = 'The lantern flickers. 🕯';
  await page.route('https://example.com/reply.png', route => route.fulfill({ status: 404 }));
  await composer.fill('Draft used as guidance.');
  await composer.press('Control+i');
  await expect(send).toBeEnabled();
  await expect(send).toHaveAttribute('title', 'Send');
  await expect(send.locator('kbd')).toHaveCount(0);
  await expect(send).not.toHaveAttribute('aria-keyshortcuts');
  await f.setMode('markdown');
  await next.click();
  await expect(panel.getByText(/Mara says/)).toBeVisible();
  await expect(send).toBeDisabled();
  await page.keyboard.press(`${modifier}+Enter`);
  await f.write('/__test/finish', {});
  await expect(send).toBeEnabled();

  await previous.press('Enter');
  await expect(version).toHaveValue('1');
  await expect(panel.getByText(suggestion, { exact: true })).toBeVisible();
  await version.fill('2');
  await version.press(`${modifier}+Enter`);
  await expect(panel.getByText(/Mara says/)).toBeVisible();
  await panel.getByText(/Mara says/).click();
  await previous.click();
  await expect(panel.getByText(suggestion, { exact: true })).toBeVisible();
  await expect(send).toBeEnabled();
  await expect(composer).not.toBeFocused();
  expect((await f.state()).turns).toHaveLength(1);

  await f.setMode('normal');
  await page.keyboard.down(modifier);
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.keyboard.up(modifier);
  await expect.poll(async () => (await f.state()).turns.at(-1)).toMatchObject({ user: { text: suggestion }, complete: true });
  expect((await f.state()).turns.map(turn => turn.user.text)).toEqual(['', suggestion]);
  expect(await f.calls()).toHaveLength(3);
  await expect(panel).toBeHidden();

  const message = 'I take the ferry.';
  await composer.fill(message);
  await page.getByLabel('Response version', { exact: true }).last().press(`${modifier}+Enter`);
  expect((await f.state()).turns).toHaveLength(2);
  const greeting = page.getByRole('region', { name: 'Conversation' }).getByText('Mira waits.', { exact: true });
  await greeting.click();
  await expect(composer).not.toBeFocused();
  await page.keyboard.press(`${modifier}+Enter`);
  await expect.poll(async () => (await f.state()).turns.at(-1)).toMatchObject({ user: { text: message }, complete: true });
  expect((await f.state()).turns.map(turn => turn.user.text)).toEqual(['', suggestion, message]);
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
  await greeting.click();
  await page.keyboard.press(`${modifier}+Enter`);
  expect(await f.calls()).toHaveLength(4);
});

test('suggestion keyboard send respects the send setting, focus and open menus', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  await setSendMode(page, f, 'button-only');
  const composer = page.getByLabel('Your next turn');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const send = panel.getByRole('button', { name: 'Send', exact: true });
  const suggestion = 'The lantern flickers. 🕯';
  await composer.fill('Draft used as guidance.');
  await composer.press('Control+i');
  await expect(send).toBeEnabled();
  await panel.getByText(suggestion, { exact: true }).click();
  await page.keyboard.press('Control+Enter');
  expect((await f.state()).turns).toHaveLength(1);

  await setSendMode(page, f, 'ctrl-enter');
  await expect(send).toBeEnabled();
  await page.getByRole('button', { name: 'Composer actions' }).click();
  const menu = page.getByRole('menu', { name: 'Composer actions' });
  await menu.focus();
  await page.keyboard.press('Control+Enter');
  await expect(menu).toBeVisible();
  expect((await f.state()).turns).toHaveLength(1);
  expect(await f.calls()).toHaveLength(1);

  await setSendMode(page, f, 'enter');
  await expect(send).toBeEnabled();
  await panel.getByText(suggestion, { exact: true }).click();
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Enter');
  expect((await f.state()).turns).toHaveLength(1);
  await composer.press('Enter');
  await expect.poll(async () => (await f.state()).turns.at(-1)).toMatchObject({ user: { text: suggestion }, complete: true });
  await expect(panel).toBeHidden();
  expect(await f.calls()).toHaveLength(2);
});

test('sending a suggestion leaves a newer draft from another device intact', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const guidance = 'Pause and watch the river.';
  const newerDraft = 'My next move after the suggestion.';
  const draftPath = '/api/chats/' + f.chatId + '/draft';
  const saved = () => page.request.get(draftPath).then(response => response.json());
  await composer.fill(guidance);
  await expect.poll(async () => (await saved()).text).toBe(guidance);
  const draft = await saved();
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const mainSend = page.locator('.composer').getByRole('button', { name: 'Send', exact: true });
  await expect(mainSend).toBeEnabled();
  await page.route('**/api/chats/' + f.chatId + '/turns', async route => {
    await f.write(draftPath, {
      text: newerDraft, baseRevision: draft.revision,
      edit: { editorId: '7cbe213e-adce-4278-b905-3c56728efe50', sequence: 1 },
    }, 'PUT');
    await route.continue();
  });
  await mainSend.click();
  await expect(panel).toBeHidden();
  await expect(composer).toHaveValue(newerDraft);
  expect((await saved()).text).toBe(newerDraft);
  await expect.poll(async () => (await f.state()).turns.at(-1)).toMatchObject({
    user: { text: 'The lantern flickers. 🕯' }, complete: true,
  });
});

test('renders suggested Markdown and keeps the highlighted composer source editable', async ({ page }, info) => {
  const f = await setupScene(page, 'Mira waits.');
  await page.route('https://example.com/reply.png', route => route.fulfill({ status: 404 }));
  await f.setMode('markdown');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const draft = page.getByRole('textbox', { name: 'Your next turn' });
  const editor = page.locator('.composer-text');
  await expect(panel).toContainText(markdownReplyStart);
  await expect(panel.locator('.direct-speech')).toHaveCount(0);
  await f.write('/__test/finish', {});
  const spoken = panel.locator('em .direct-speech');
  await expect(spoken).toHaveText('Stay close');
  const editable = '*I pause.* "Wait here."\n— Да, — сказала она.';
  await draft.fill(editable);

  for (const theme of themeSchema.options) {
    await f.setTheme(theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(spoken).toHaveText('Stay close');
      const speechColor = await spoken.evaluate(el => getComputedStyle(el).color);
      await expectComposerInk(draft, '"Wait here."', speechColor);
      await expectComposerInk(draft, '— Да,', speechColor);
      await expectComposerInk(draft, 'сказала она.', await editor.evaluate(el => getComputedStyle(el).color));
      await expect(draft).toHaveValue(editable);
      await page.screenshot({ path: info.outputPath(`speech-${theme}-${width}.png`) });
    }
  }

  const speechColor = await spoken.evaluate(el => getComputedStyle(el).color);
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(markdownReplyStart + markdownReplyEnd);
  await expect(editor.locator('em, img')).toHaveCount(0);
  await expectComposerInk(draft, 'Stay close', speechColor);

  const long = ('*I pause.* "One more step." '.repeat(6) + '\n').repeat(24);
  await draft.fill(long);
  await draft.evaluate((field: HTMLTextAreaElement) => {
    field.setSelectionRange(field.value.length, field.value.length);
    field.scrollTop = field.scrollHeight;
  });
  await expect.poll(() => draft.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await expectComposerInk(draft, '"One more step."', speechColor);
  await draft.pressSequentially('"Done."');
  await expectComposerInk(draft, '"Done."', speechColor);
  await draft.press('Backspace');
  await expectComposerInk(draft, '"Done.', await editor.evaluate(el => getComputedStyle(el).color));
  await expect(draft).toHaveValue(long + '"Done.');
});

test('keeps suggestions usable after a cancelled regeneration and after the story advances', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  const opening = page.getByRole('article', { name: 'Turn 1', exact: true });
  await f.setMode('hold-first-token');
  await opening.getByRole('button', { name: 'Next response', exact: true }).click();
  await opening.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled({ timeout: 2000 });
  await f.setMode('normal');

  const branch = await f.state();
  await f.write(`/api/chats/${f.chatId}/turns`, { revision: branch.revision, requestId: crypto.randomUUID(), text: 'Sent from another device.' });
  await expect.poll(async () => (await f.state()).turns[1]?.complete).toBe(true);
  const calls = (await f.calls()).length;
  await panel.getByRole('button', { name: 'Next suggestion' }).click();
  await expect(panel.getByRole('textbox', { name: 'Suggestion version', exact: true })).toHaveValue('2');
  await expect(panel.getByRole('button', { name: 'Previous suggestion' })).toBeEnabled();
  expect((await f.calls())[calls]?.body.messages).toContainEqual({ role: 'user', content: 'Sent from another device.' });
  await panel.getByRole('button', { name: 'Previous suggestion' }).click();
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Your next turn' })).toHaveValue('The lantern flickers. 🕯');
  await expect(panel).toHaveCount(0);
  expect((await f.state()).turns).toHaveLength(2);
});

test('dismisses a suggestion across open devices and fresh client sessions', async ({ page, browser }) => {
  const f = await setupScene(page, 'Mira waits.');
  const title = 'Suggested turn';
  const panel = page.getByRole('region', { name: title });
  const generate = async () => {
    await page.getByRole('button', { name: 'Composer actions' }).click();
    await page.getByRole('menuitem', { name: 'Impersonate' }).click();
    await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  };
  await generate();
  const auth = await page.context().storageState();
  const device = await browser.newContext({ storageState: auth });
  try {
    const other = await device.newPage();
    await other.goto(page.url());
    const otherPanel = other.getByRole('region', { name: title });
    await expect(otherPanel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
    await navigateWorkspace(other, 'Libraries');
    const dismissal = other.waitForResponse(async response => response.ok() &&
      new URL(response.url()).pathname === `/api/chats/${f.chatId}/story` && !(await response.json()).suggestion);
    await panel.getByRole('button', { name: 'Dismiss' }).click();
    await expect(panel).toHaveCount(0);
    await dismissal;
    await navigateWorkspace(other, 'Story');
    await expect(otherPanel).toHaveCount(0);
  } finally { await device.close(); }

  const restarted = await browser.newContext({ storageState: auth });
  try {
    const fresh = await restarted.newPage();
    await fresh.goto(page.url());
    await expect(fresh.getByRole('button', { name: 'Composer actions' })).toBeEnabled();
    await expect(fresh.getByRole('region', { name: title })).toHaveCount(0);
    expect(await f.calls()).toHaveLength(1);
    await generate();
    await expect(fresh.getByRole('region', { name: title })).toBeVisible();
    expect(await f.calls()).toHaveLength(2);
  } finally { await restarted.close(); }
});

test('edits the action instruction and displays the suggestion in every theme and layout', async ({ page }, info) => {
  const f = await setupScene(page);
  const more = page.getByRole('button', { name: 'Composer actions' });
  await more.click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const suggestionSend = panel.getByRole('button', { name: 'Send', exact: true });
  const edit = panel.getByRole('button', { name: 'Edit', exact: true });
  const composerSend = page.locator('.composer').getByRole('button', { name: 'Send', exact: true });
  await page.setViewportSize({ width: 390, height: 360 });
  await composer.fill('I listen for footsteps.\n'.repeat(25));
  await expect(edit).toBeInViewport({ ratio: 1 });
  await expect(suggestionSend).toBeInViewport({ ratio: 1 });
  const panelBounds = (await panel.boundingBox())!;
  expect(panelBounds.y + panelBounds.height).toBeLessThan((await composer.boundingBox())!.y);
  await expect(composerSend).toBeInViewport({ ratio: 1 });
  await composer.clear();
  for (const theme of themeSchema.options) {
    await f.setTheme(theme);
    for (const width of [1440, 801, 800, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(edit).toBeInViewport();
      await expect(more).toBeInViewport();
      await expect(composerSend).toBeInViewport();
      await composer.fill('I wait for the final note.\nThen I turn back to the stage.');
      await expect(suggestionSend).toBeEnabled();
      await expect(suggestionSend).toBeInViewport({ ratio: 1 });
      const suggestion = (await panel.boundingBox())!;
      const surface = (await page.locator('.composer-surface').boundingBox())!;
      expect(surface.x).toBeCloseTo(suggestion.x);
      expect(surface.x + surface.width).toBeCloseTo(suggestion.x + suggestion.width);
      if (width === 1440 || width === 390) {
        await expect(edit).toBeEnabled();
        const modifier = await page.evaluate(() => navigator.platform.startsWith('Win') ? 'Alt' : 'Control');
        await page.keyboard.down(modifier);
        await page.screenshot({ path: info.outputPath(`controls-${theme}-${width}.png`), clip: {
          x: suggestion.x, y: suggestion.y, width: suggestion.width, height: surface.y + surface.height - suggestion.y,
        } });
        await page.keyboard.up(modifier);
      }
      await composer.clear();
      await more.click();
      const action = page.getByRole('menuitem', { name: 'Impersonate' });
      await expect(action).toBeInViewport();
      if (width === 1440 || width === 390) await page.screenshot({ path: info.outputPath(`suggestion-${theme}-${width}.png`) });
      await action.press('Escape');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await f.setMode('reasoning');
    await panel.getByRole('button', { name: 'Next suggestion' }).click();
    await expect(panel.getByRole('status')).toHaveText('Reasoning…');
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(panel.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport();
      await expect(suggestionSend).toBeDisabled();
      await panel.screenshot({ path: info.outputPath(`active-${theme}-${width}.png`) });
    }
    await panel.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(suggestionSend).toBeEnabled();
    await expect(panel.getByRole('status')).toHaveCount(0);
    await f.setMode('normal');
    await navigateWorkspace(page, 'Libraries');
    await selectLibraryCategory(page, 'Prompts');
    await page.getByRole('button', { name: defaultPrompt.name, exact: true }).click();
    if (theme === themeSchema.options.at(-1)) {
      await page.getByRole('checkbox', { name: 'Enable block 2', exact: true }).uncheck();
      const summaryBlock = defaultPrompt.blocks.findIndex(block => block.id === 'summary') + 1;
      await page.getByRole('checkbox', { name: `Enable block ${summaryBlock}`, exact: true }).uncheck();
    }
    await page.getByRole('tab', { name: 'Action instructions' }).click();
    await page.getByRole('tabpanel', { name: 'Action instructions' }).getByText('Impersonate', { exact: true }).click();
    const instruction = page.getByRole('textbox', { name: 'Impersonation instruction' });
    await expect(instruction).toHaveValue(defaultPrompt.impersonateInstruction ?? '');
    const blockList = page.getByRole('group', { name: 'Included prompt blocks' });
    const rules = blockList.getByRole('checkbox', { name: 'Инструкции', exact: true });
    const character = blockList.getByRole('checkbox', { name: 'Персонаж', exact: true });
    await page.getByText('Included prompt blocks', { exact: true }).click();
    await expect(rules).not.toBeChecked();
    await expect(character).toBeChecked();
    for (const name of ['Сводка', 'Сообщения', 'Impersonation instruction']) {
      const option = blockList.getByRole('checkbox', { name, exact: true });
      // Explicit Impersonate flags remain selected even when a block is disabled in Main prompt.
      await expect(option).toBeChecked();
      await expect(option).toBeEnabled();
    }
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await blockList.screenshot({ path: info.outputPath(`blocks-${theme}-${width}.png`) });
      await instruction.scrollIntoViewIfNeeded();
      await expect(instruction).toBeInViewport();
      await page.screenshot({ path: info.outputPath(`instruction-${theme}-${width}.png`) });
    }
    if (theme === themeSchema.options.at(-1)) {
      await rules.focus();
      await rules.press('Space');
      await expect(rules).toBeChecked();
      await character.uncheck();
      // The factory preset now includes prose and continuity in Impersonate.
      // Disable them here to isolate the explicitly selected Instructions block.
      await blockList.getByRole('checkbox', { name: 'Проза', exact: true }).uncheck();
      await blockList.getByRole('checkbox', { name: 'Непрерывность сцены', exact: true }).uncheck();
      await blockList.getByRole('checkbox', { name: 'Сводка', exact: true }).check();
      await blockList.getByRole('checkbox', { name: 'Сообщения', exact: true }).uncheck();
      await blockList.getByRole('checkbox', { name: 'Impersonation instruction', exact: true }).uncheck();
      await instruction.fill('Player {{user}}. {{draft}}');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(instruction).toHaveCount(0);
    }
    await navigateWorkspace(page, 'Story');
  }
  await page.getByRole('textbox', { name: 'Your next turn' }).fill('I stay.');
  await more.click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const selectedRule = defaultPrompt.blocks.find(block => block.id === 'instructions');
  if (selectedRule?.kind !== 'text') throw new Error('Missing factory instructions');
  await expect.poll(async () => (await f.calls()).at(-1)?.body.messages).toEqual([
    { role: 'system', content: selectedRule.text.replaceAll('{{char}}', 'Mira').replaceAll('{{user}}', 'You') },
  ]);
  const prompt = (await f.state()).sources.prompt!;
  expect(prompt.impersonateInstruction).toBe('Player {{user}}. {{draft}}');
  expect(prompt.blocks.find(block => block.id === 'instructions')).toMatchObject({ enabled: false, impersonate: true });
  await expect(panel.getByRole('button', { name: 'Next suggestion' })).toBeEnabled();
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Prompts');
  await page.getByRole('button', { name: defaultPrompt.name, exact: true }).click();
  await page.getByRole('tab', { name: 'Action instructions' }).click();
  await page.getByText('Impersonate', { exact: true }).click();
  await page.getByText('Included prompt blocks', { exact: true }).click();
  const includeInstruction = page.getByRole('checkbox', { name: 'Impersonation instruction', exact: true });
  await expect(includeInstruction).not.toBeChecked();
  await includeInstruction.check();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(includeInstruction).toHaveCount(0);
  await navigateWorkspace(page, 'Story');
  await panel.getByRole('button', { name: 'Next suggestion' }).click();
  await expect.poll(async () => (await f.calls()).at(-1)?.body.messages.at(-1)).toEqual({ role: 'system', content: 'Player You. I stay.' });
});

test('replays an unsent Impersonate command only while its guidance is unchanged', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const request = async () => {
    await page.getByRole('button', { name: 'Composer actions' }).click();
    await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  };
  const commands: { requestId: string; draft: string }[] = [];
  await page.route('**/api/chats/*/impersonate', route => {
    commands.push(route.request().postDataJSON());
    return commands.length < 3 ? route.abort('failed') : route.continue();
  });
  const original = 'Reveal the secret.';
  const revised = 'Ask for tea.';
  await composer.fill(original);
  for (let i = 0; i < 2; i++) {
    await request();
    await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Dismiss' }).click();
  }
  expect(commands[1]).toEqual(commands[0]);
  expect(await f.calls()).toHaveLength(0);
  await composer.fill(revised);
  await request();
  await expect(page.getByRole('region', { name: 'Suggested turn' })).toContainText('The lantern flickers.');
  const calls = await f.calls();
  expect(calls).toHaveLength(1);
  expect(calls[0].body.messages.at(-1)?.content).toContain(revised);
  expect(calls[0].body.messages.some(message => message.content.includes(original))).toBe(false);
  expect(commands[2].requestId).not.toBe(commands[0].requestId);
});

for (const empty of [true, false]) {
  test('Prompt peek and Inspector match Send for a suggestion ' + (empty ? 'in an empty chat' : 'after switching versions'), async ({ page }) => {
    const f = await setupScene(page, empty ? '' : 'Mira waits.');
    const panel = page.getByRole('region', { name: 'Suggested turn' });
    const suggestion = 'The lantern flickers. 🕯';
    if (!empty) await page.getByRole('textbox', { name: 'Your next turn' }).fill('Ask about the ferry.');
    await page.getByRole('button', { name: 'Composer actions' }).click();
    await page.getByRole('menuitem', { name: 'Impersonate' }).click();
    await expect(panel).toContainText(suggestion);
    if (!empty) {
      await f.setMode('placeholder');
      await panel.getByRole('button', { name: 'Next suggestion' }).click();
      await expect(panel).toContainText('placeholder');
      await panel.getByRole('button', { name: 'Previous suggestion' }).click();
      await expect(panel).toContainText(suggestion);
    }
    await expect(panel.getByRole('button', { name: 'Send' })).toBeEnabled();
    await openSidebarPromptPeek(page);
    const peek = page.getByRole('dialog', { name: 'Prompt peek' });
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (text: string) => sessionStorage.setItem('copied-prompt', text),
      } });
    });
    await peek.getByRole('button', { name: 'Copy prompt', exact: true }).click();
    await expect(peek.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
    const copied = await page.evaluate(() => sessionStorage.getItem('copied-prompt'));
    await peek.getByRole('button', { name: 'Close peek' }).click();
    await openChatTool(page, 'Request inspector');
    await page.getByRole('tab', { name: 'Request', exact: true }).click();
    const inspected: RequestBody = JSON.parse(await (await revealRequestJson(page)).inputValue());
    await navigateWorkspace(page, 'Story');
    const sendFrom = empty ? panel : page.locator('.composer');
    await sendFrom.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(f.calls).toHaveLength(empty ? 2 : 3);
    const messages = (await f.calls()).at(-1)!.body.messages;
    expect(messages.filter(message => message.role === 'user').at(-1)?.content).toBe(suggestion);
    expect(copied).toBe(messages.map(part => `[${part.role}]\n${part.content}`).join('\n\n'));
    expect(inspected.messages).toEqual(messages);
  });
}

test('reconciles a lost acknowledgement and keeps the last successful draft after an incomplete stream', async ({ page }) => {
  const f = await setupScene(page, 'Mira opens the door.');
  await page.route('**/api/chats/*/impersonate', async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(202);
    await route.abort('failed');
  }, { times: 1 });
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const again = panel.getByRole('button', { name: 'Next suggestion' });
  await expect(again).toBeEnabled();
  await page.reload();
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  expect(await f.calls()).toHaveLength(1);
  await f.setMode('broken');
  await again.click();
  await expect.poll(async () => (await f.state()).generations[0].status).toBe('failed');
  await expect(panel.getByText(/stream ended/)).toBeVisible();
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  expect(await f.calls()).toHaveLength(2);
  expect((await f.state()).turns).toHaveLength(1);
});

test('fits suggestion actions beside the version selector using the translated label widths', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();

  async function checkLayout(title: string, actions: string[], width: number, showLabels: boolean) {
    await page.setViewportSize({ width, height: 844 });
    const panel = page.getByRole('region', { name: title, exact: true });
    const version = panel.getByRole('textbox');
    await expect(version).toHaveValue('1');
    for (const name of actions) {
      const button = panel.getByRole('button', { name, exact: true });
      await expect(button).toBeEnabled();
      await expect(button.getByText(name, { exact: true })).toBeVisible({ visible: showLabels });
      const number = (await version.boundingBox())!;
      const action = (await button.boundingBox())!;
      expect(Math.abs(number.y + number.height / 2 - action.y - action.height / 2)).toBeLessThan(2);
    }
  }

  const english = ['Send', 'Edit', 'Dismiss'];
  await checkLayout('Suggested turn', english, 500, false);
  await checkLayout('Suggested turn', english, 650, true);
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  await page.reload();
  const russian = ['Отправить', 'Редактировать', 'Закрыть'];
  await checkLayout('Предложенный ход', russian, 650, false);
  await checkLayout('Предложенный ход', russian, 390, false);
  await checkLayout('Предложенный ход', russian, 800, true);
});

for (const width of [1440, 390]) test(`keeps suggestion controls anchored through reasoning, streaming and cancellation at ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 });
  const f = await setupScene(page, 'Mira waits.');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const version = panel.getByRole('textbox', { name: 'Suggestion version', exact: true });
  const cancel = panel.getByRole('button', { name: 'Cancel', exact: true });
  const send = panel.getByRole('button', { name: 'Send', exact: true });
  const edit = panel.getByRole('button', { name: 'Edit', exact: true });
  const dismiss = panel.getByRole('button', { name: 'Dismiss', exact: true });
  const next = panel.getByRole('button', { name: 'Next suggestion' });
  const preview = panel.getByLabel('Latest model reasoning');
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const positions = () => panel.locator('button,input').evaluateAll(controls => controls.map(control => {
    const { x, y, width, height } = control.getBoundingClientRect();
    return [x, y, width, height].map(Math.round);
  }));

  await f.setMode('hold-first-token');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  await expect(panel.getByRole('status')).toHaveText('Processing…');
  await expect(panel.getByLabel('Generating', { exact: true })).toHaveCount(0);
  await expect(cancel).toBeEnabled();
  await expect(version).toHaveValue('1');
  await expect(next).toBeDisabled();
  await expect(dismiss).toBeDisabled();
  for (const button of [cancel, send, edit, dismiss]) await expect(button).toBeVisible();
  const actionLeftEdges = await Promise.all([cancel, send, edit, dismiss].map(async button => (await button.boundingBox())!.x));
  expect(actionLeftEdges).toEqual([...actionLeftEdges].sort((a, b) => a - b));
  const fixed = await positions();
  await expect.poll(async () => (await f.calls()).length).toBe(1);
  await cancel.click();
  await expect(panel).toHaveCount(0, { timeout: 2000 });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Composer actions' })).toBeEnabled();
  await expect(panel).toHaveCount(0);
  await f.setMode('normal');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  await expect(version).toHaveValue('1');
  await expect(edit).toBeEnabled();
  expect(await positions()).toEqual(fixed);
  await send.focus();
  await page.keyboard.press('Tab');
  await expect(send).toBeFocused();
  await composer.fill('Give Mira a moment.');
  await expect(edit).toBeEnabled();
  expect(await positions()).toEqual(fixed);
  await f.setMode('reasoning');
  await next.click();
  await expect(panel.getByRole('status')).toHaveText('Reasoning…');
  await expect(panel.getByLabel('Generating', { exact: true })).toBeVisible();
  await expect(preview).toHaveCount(0);
  await expect(version).toHaveValue('2');
  const appearance = await page.request.get('/api/application/appearance').then(response => response.json());
  await f.write('/api/application/appearance', { revision: appearance.revision, settings: {
    ...appearance.settings, showReasoningDuringGeneration: true,
  } }, 'PUT');
  await expect(preview).toContainText('Reasoning line 80');
  await page.reload();
  await expect(preview).toContainText('Reasoning line 80');
  await expect(version).toHaveValue('2');
  expect(await positions()).toEqual(fixed);
  await panel.screenshot({ path: info.outputPath(`reasoning-${width}.png`) });
  await f.write('/__test/finish', {});
  await expect(preview).toContainText('The newest thought');
  await f.write('/__test/finish', {});
  await expect(panel.getByText('The lantern', { exact: true })).toBeVisible();
  await expect(preview).toHaveCount(0);
  expect(await positions()).toEqual(fixed);
  await cancel.click();
  await expect(version).toHaveValue('1');
  await expect(cancel).toBeHidden();
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  await expect(panel.getByRole('status')).toHaveCount(0);
  expect(await positions()).toEqual(fixed);
  await expect(composer).toHaveValue('Give Mira a moment.');
  expect(await f.calls()).toHaveLength(3);
  await composer.clear();
  await expect(edit).toBeEnabled();
  expect(await positions()).toEqual(fixed);
});

test('recovers a failed version read through the selector without generating another suggestion', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const f = await setupScene(page, 'Mira waits.');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  await page.route('**/suggestions/*?version=1', route => route.fulfill({
    status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Suggestion read unavailable.' }),
  }), { times: 1 });
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  await expect(panel.getByRole('alert')).toContainText('Suggestion read unavailable.');
  await expect(panel.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
  await panel.getByRole('button', { name: 'Next suggestion' }).click();
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  expect(await f.calls()).toHaveLength(1);
});

test('keeps the suggestion open after a failed draft save and closes it after a successful paste', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const paste = panel.getByRole('button', { name: 'Edit', exact: true });
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  await expect(paste).toBeEnabled();
  await page.route(`**/api/chats/${f.chatId}/draft`, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    await route.fulfill({ status: 503, json: { message: 'Draft save unavailable.' } });
  });
  await paste.click();
  await expect(page.getByRole('alert')).toContainText('Draft save unavailable.');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(composer).toHaveValue('');
  await expect(panel).toBeVisible();

  await page.unroute(`**/api/chats/${f.chatId}/draft`);
  await paste.click();
  await expect(panel).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('The lantern flickers. 🕯');
  const saved = await page.request.get(`/api/chats/${f.chatId}/draft`).then(response => response.json());
  expect(saved.text).toBe('The lantern flickers. 🕯');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(composer).toHaveValue('');
  await expect(panel).toBeHidden();
  expect((await f.state()).turns).toHaveLength(1);
  expect(await f.calls()).toHaveLength(1);
});

test('keeps the previous draft visible during Edit confirmation and preserves newer typing', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  const draftPath = `/api/chats/${f.chatId}/draft`;
  const readDraft = () => page.request.get(draftPath).then(response => response.json());
  const guidance = 'Ask Mira about the ferry.';
  await composer.fill(guidance);
  await expect.poll(async () => (await readDraft()).text).toBe(guidance);
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const edit = panel.getByRole('button', { name: 'Edit', exact: true });
  await expect(edit).toBeEnabled();

  let release!: () => void;
  const acknowledgement = new Promise<void>(resolve => { release = resolve; });
  await page.route('**' + draftPath, async route => {
    if (route.request().method() !== 'PUT' || !route.request().postDataJSON().dismissSuggestionId) return route.continue();
    const saved = await route.fetch();
    await acknowledgement;
    await route.fulfill({ response: saved });
  });
  const replacement = 'I keep writing while the save is being confirmed.';
  try {
    const draftRead = page.waitForResponse(async response => response.url().endsWith(draftPath)
      && response.request().method() === 'GET' && (await response.json()).text !== guidance);
    const closedStory = page.waitForResponse(async response => response.url().includes(`/chats/${f.chatId}/story?`)
      && !(await response.json()).suggestion);
    await edit.press('Enter');
    await Promise.all([draftRead, closedStory]);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(edit).toBeVisible();
    await expect(composer).toHaveValue(guidance);
    await composer.fill(replacement);
    await composer.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(2, 6));
  } finally {
    release();
  }
  await expect(panel).toBeHidden();
  await expect(composer).toHaveValue(replacement);
  expect(await composer.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([2, 6]);
  await expect.poll(async () => (await readDraft()).text).toBe(replacement);
  await composer.press('ControlOrMeta+z');
  await expect(composer).toHaveValue(guidance);
  await composer.press('ControlOrMeta+Shift+z');
  await expect(composer).toHaveValue(replacement);
});

test('opens a long suggestion at its editable end in one frame even when Story refresh is delayed', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits by the ferry.\n\n'.repeat(60));
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const composer = page.getByRole('textbox', { name: 'Your next turn' });
  await f.setMode('scroll-stream');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  await expect(panel.getByRole('status')).toHaveText('Reasoning…');
  for (let step = 0; step < 6; step++) await f.write('/__test/finish', {});
  const edit = panel.getByRole('button', { name: 'Edit', exact: true });
  await expect(edit).toBeEnabled();
  const transcript = page.locator('.transcript');
  const readingPosition = await transcript.evaluate(node => { node.scrollTop = 120; return node.scrollTop; });
  await expect(page.getByRole('button', { name: 'Latest turn' })).toBeVisible();

  let releaseStory!: () => void;
  const storyGate = new Promise<void>(resolve => { releaseStory = resolve; });
  await page.route(`**/api/chats/${f.chatId}/story*`, async route => { await storyGate; await route.continue(); });
  const transition = await composer.evaluateHandle((field: MeasurableTextarea) => {
    const observed = { overlap: false, focused: false, caretAtEnd: false, lastQuoteVisible: false, distanceFromEnd: -1, overflow: 0 };
    const sample = () => {
      if (document.querySelector('.suggestion-panel')) {
        if (field.value) observed.overlap = true;
        requestAnimationFrame(sample);
      } else {
        const phrase = '"Right this way."';
        const start = field.value.lastIndexOf(phrase);
        let quote: DOMRect | undefined;
        if (start >= 0 && field.createValueRange) {
          const range = field.createValueRange(start, start + phrase.length);
          quote = range.getBoundingClientRect();
          range.disconnect();
        } else if (start >= 0) {
          const text = field.parentElement?.querySelector('.composer-speech-text')?.firstChild;
          if (text instanceof Text && text.data === field.value) {
            const range = document.createRange();
            range.setStart(text, start);
            range.setEnd(text, start + phrase.length);
            quote = range.getBoundingClientRect();
          }
        }
        const bounds = field.getBoundingClientRect();
        observed.lastQuoteVisible = Boolean(quote && quote.top >= bounds.top && quote.bottom <= bounds.bottom);
        observed.focused = document.activeElement === field;
        observed.caretAtEnd = field.selectionStart === field.value.length && field.selectionEnd === field.value.length;
        observed.overflow = field.scrollHeight - field.clientHeight;
        observed.distanceFromEnd = observed.overflow - field.scrollTop;
      }
    };
    requestAnimationFrame(sample);
    return observed;
  });
  try {
    await edit.click();
    await expect(panel).toBeHidden({ timeout: 3000 });
    await expect(composer).toBeFocused();
    await expect(page.locator('.composer').getByRole('button', { name: 'Send' })).toBeEnabled();
    await expect.poll(() => transition.evaluate(result => result.overflow)).toBeGreaterThan(100);
    const firstFrame = await transition.jsonValue();
    expect(firstFrame).toMatchObject({ overlap: false, focused: true, caretAtEnd: true, lastQuoteVisible: true });
    expect(Math.abs(firstFrame.distanceFromEnd)).toBeLessThanOrEqual(1);
    expect(await transcript.evaluate(node => node.scrollTop)).toBeCloseTo(readingPosition, 0);
    const saved = await page.request.get(`/api/chats/${f.chatId}/draft`).then(response => response.json());
    await expect(composer).toHaveValue(saved.text);
  } finally {
    releaseStory();
  }
});

test('follows streamed suggestion text, pauses on upward scroll and resumes at the end', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = await setupScene(page, 'Mira waits.');
  await f.setMode('scroll-stream');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const content = panel.locator('.suggestion-content');
  const distance = () => content.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop);
  const advance = () => f.write('/__test/finish', {});
  await expect(panel.getByRole('status')).toHaveText('Reasoning…');
  await advance();
  await advance();
  await expect(content).toContainText('First response section');
  await expect.poll(distance).toBeLessThanOrEqual(1);

  const readingTop = await content.evaluate(node => {
    node.scrollTop -= 100;
    return node.scrollTop;
  });
  await advance();
  await expect(content).toContainText('Second response section');
  expect(await content.evaluate(node => node.scrollTop)).toBeCloseTo(readingTop, 0);

  await content.evaluate(node => { node.scrollTop = node.scrollHeight; });
  // Allow the browser to report the return to the end before the next chunk.
  await content.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await advance();
  await expect(content).toContainText('Third response section');
  await expect.poll(distance).toBeLessThanOrEqual(1);

  const finalReadingTop = await content.evaluate(node => {
    node.scrollTop -= 100;
    return node.scrollTop;
  });
  await advance();
  await expect(content).toContainText('Fourth response section');
  await advance();
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  expect(await content.evaluate(node => node.scrollTop)).toBeCloseTo(finalReadingTop, 0);
});

test('keeps the streamed suggestion visible while the saved version loads', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  await f.setMode('hold');
  let release = () => {};
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/suggestions/*?version=1', async route => {
    await delayed;
    await route.continue();
  });
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const text = 'The lantern';
  await expect(panel.getByText(text, { exact: true })).toBeVisible();
  const height = (await panel.boundingBox())!.height;
  try {
    const reading = page.waitForRequest('**/suggestions/*?version=1');
    await f.write('/__test/finish', {});
    await reading;
    await expect(panel.getByRole('button', { name: 'Cancel', exact: true })).toBeHidden();
    await expect(panel.getByText(text, { exact: true })).toBeVisible({ timeout: 1500 });
    expect((await panel.boundingBox())!.height).toBeCloseTo(height, 0);
    await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  } finally {
    release();
  }
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
});

test.describe('iPhone suggestion scrolling', () => {
  const { userAgent, viewport, isMobile, hasTouch } = devices['iPhone 13'];
  test.use({ userAgent, viewport, isMobile, hasTouch });

  test('lets a saved suggestion own vertical gestures at both scroll boundaries', async ({ page }) => {
    const f = await setupScene(page, 'Mira waits.');
    await f.setMode('scroll-stream');
    await page.getByRole('button', { name: 'Composer actions' }).click();
    await page.getByRole('menuitem', { name: 'Impersonate' }).click();
    const panel = page.getByRole('region', { name: 'Suggested turn' });
    await expect(panel.getByRole('status')).toHaveText('Reasoning…');
    // Advance the fixture from the initial reasoning chunk through the end of the reply.
    for (let step = 0; step < 6; step++) await f.write('/__test/finish', {});
    await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
    const content = panel.locator('.suggestion-content');
    await expect(content).toHaveCSS('overscroll-behavior-y', 'contain');
    expect(await content.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(100);
    const prevented = await content.evaluate(node => {
      const target = node.querySelector('.suggestion-prose')!;
      const gesture = (dx: number, dy: number) => {
        // WebKit's desktop runner cannot construct a Touch. Supply the same
        // touch coordinates to exercise the guard's event-cancellation decision.
        const touch = (type: string, clientX: number, clientY: number) => Object.defineProperty(
          new Event(type, { bubbles: true, cancelable: true }), 'touches',
          { value: { length: 1, item: () => ({ clientX, clientY }) } },
        );
        target.dispatchEvent(touch('touchstart', 100, 150));
        const move = touch('touchmove', 100 + dx, 150 + dy);
        target.dispatchEvent(move);
        target.dispatchEvent(new Event('touchend', { bubbles: true }));
        return move.defaultPrevented;
      };
      node.scrollTop = 0;
      const top = gesture(0, 25);
      node.scrollTop = node.scrollHeight;
      return { top, bottom: gesture(0, -25), horizontal: gesture(25, 0) };
    });
    expect(prevented).toEqual({ top: false, bottom: false, horizontal: true });
  });
});
