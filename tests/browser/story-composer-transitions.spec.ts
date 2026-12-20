import { expect, type Page } from '@playwright/test';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { addChatModel, openChatTool } from './chat-tools';
import { navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';

const longText = Array.from({ length: 40 }, (_, i) => `Lantern ${i + 1}. "Follow me."`).join('\n\n');

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

async function afterPaint(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test('keeps the composer usable alongside application warnings and dismissed retry actions', async ({ page }) => {
  await setupScene(page, 'The ferry arrives.');
  await page.evaluate(() => localStorage.setItem('ore-interface-language', 'ru'));
  const appearance = '**/api/application/appearance';
  await page.route(appearance, route => route.fulfill({ status: 503, json: { message: 'Appearance unavailable' } }));
  await page.reload();
  const draft = page.getByLabel('Ваш следующий ход', { exact: true });
  const send = page.getByRole('button', { name: 'Отправить', exact: true });
  const review = page.getByRole('button', { name: 'Предупреждения приложения' });
  await expect(review).toBeVisible();
  await draft.fill('Я подхожу к причалу.');
  for (const [width, height] of [[1280, 800], [844, 390], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await send.click({ trial: true });
    await draft.click({ trial: true });
    await page.getByRole('button', { name: 'Действия с черновиком' }).click({ trial: true });
    await draft.fill(longText);
    const turnActions = page.getByRole('button', { name: 'Другие действия с ходом' });
    await expect.poll(async () => {
      const action = await turnActions.boundingBox();
      const warning = await review.boundingBox();
      const composer = await draft.boundingBox();
      return warning && action && composer && warning.y + warning.height <= action.y && action.y + action.height <= composer.y;
    }).toBe(true);
    await draft.fill('Я подхожу к причалу.');
  }
  await review.click();
  const retry = page.getByRole('button', { name: 'Повторить загрузку' });
  await page.unroute(appearance);
  await retry.click();
  await expect(review).toHaveCount(0);

  const library = '**/api/library?*';
  await page.route(library, route => route.fulfill({ status: 503, json: { message: 'Library unavailable' } }));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.getByRole('dialog').getByRole('button', { name: 'Закрыть' }).click();
  await expect(retry).toBeVisible();
  await send.click({ trial: true });
  await page.unroute(library);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(draft).toHaveValue('Я подхожу к причалу.');
});

test('opens a past turn at its visible caret and restores the position in the next-turn draft', async ({ page }) => {
  const f = await setupScene(page);
  await f.write('/api/__test/transcripts/' + f.chatId, { revision: (await f.state()).revision,
    turns: [{ user: longText, assistant: longText + ' I wait.', complete: true }] }, 'PUT');
  const draft = page.getByLabel('Your next turn');
  await draft.fill(longText + ' My draft.');
  for (const [action, label] of [['Edit input', 'Edit user text'], ['Edit response', 'Edit assistant text']]) {
    const saved = await draft.evaluate((field: HTMLTextAreaElement) => {
      field.focus();
      field.setSelectionRange(70, 76);
      const port = field.closest('.composer-scrollport') ?? field;
      port.scrollTop = 90;
      return port.scrollTop;
    });
    await page.getByRole('button', { name: action, exact: true }).click();
    const editor = page.getByLabel(label);
    await expect(editor).toBeFocused();
    const position = await editor.evaluate((field: HTMLTextAreaElement) => {
      const port = field.closest('.composer-scrollport') ?? field;
      return { overflow: port.scrollHeight - port.clientHeight, top: port.scrollTop,
        caretAtEnd: field.selectionEnd === field.value.length };
    });
    expect(position.overflow).toBeGreaterThan(100);
    expect(position.caretAtEnd).toBe(true);
    expect(Math.abs(position.overflow - position.top)).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: 'Cancel edit' }).click();
    await expect(draft).toHaveValue(longText + ' My draft.');
    expect(await draft.evaluate((field: HTMLTextAreaElement) => [
      field.selectionStart, field.selectionEnd, (field.closest('.composer-scrollport') ?? field).scrollTop,
    ])).toEqual([70, 76, saved]);
  }
});

test('reopening the current chat card preserves the unsaved turn edit', async ({ page }) => {
  const scene = await setupScene(page, 'The keeper waits.');
  const draft = page.getByLabel('Your next turn');
  await draft.fill('A different next turn.');
  await page.getByRole('button', { name: 'Edit response', exact: true }).click();
  const editor = page.getByLabel('Edit assistant text');
  await editor.fill('The keeper waves.');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Chats');
  await page.getByRole('button', { name: 'The overdue ferry', exact: true }).click();
  await expect(editor).toHaveValue('The keeper waves.');
  expect((await scene.state()).turns[0].assistant.text).toBe('The keeper waits.');
  await openChatTool(page, 'Chat branches');
  const branches = page.getByRole('dialog', { name: 'Chat branches' });
  await branches.getByRole('button', { name: 'Main', exact: true }).click();
  await expect(branches).toBeHidden();
  await expect(editor).toHaveValue('The keeper waves.');
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect(draft).toHaveValue('A different next turn.');
  expect((await scene.state()).turns[0].assistant.text).toBe('The keeper waves.');
});

test('saves an open message edit after switching the chat Connection', async ({ page }) => {
  const f = await setupScene(page, 'Old greeting.');
  await addChatModel(page);
  await page.getByRole('button', { name: 'Edit response', exact: true }).click();
  const editor = page.getByLabel('Edit assistant text', { exact: true });
  await editor.fill('Greeting with a corrected detail.');
  const before = await f.state();
  await openChatTool(page, 'Chat settings');
  await page.getByRole('combobox', { name: 'Connection', exact: true }).click();
  await page.getByRole('option', { name: 'Chat fixture model', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toHaveValue('Greeting with a corrected detail.');
  const switched = await f.state();
  expect(switched.settings.connectionId).not.toBe(before.settings.connectionId);
  expect(switched.revision).toBeGreaterThan(before.revision);
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect(page.getByRole('article', { name: 'Turn 1', exact: true })).toContainText('Greeting with a corrected detail.');
  const saved = await f.state();
  expect(saved.turns[0].assistant.text).toBe('Greeting with a corrected detail.');
  expect(saved.settings.connectionId).toBe(switched.settings.connectionId);
});

test('rejects a stale edit to the same message and keeps the unsaved draft', async ({ page }) => {
  const f = await setupScene(page, 'Old greeting.');
  const state = await f.state();
  await page.getByRole('button', { name: 'Edit response', exact: true }).click();
  const editor = page.getByLabel('Edit assistant text', { exact: true });
  await editor.fill('My local edit.');
  const remote = await page.request.patch('/api/chats/' + f.chatId + '/turns/' + state.turns[0].id + '/assistant', {
    headers: { Origin: new URL(page.url()).origin }, data: { revision: state.revision, text: 'Already saved elsewhere.' },
  });
  expect(remote.ok(), await remote.text()).toBe(true);
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'This message changed' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(editor).toHaveValue('My local edit.');
  expect((await f.state()).turns[0].assistant.text).toBe('Already saved elsewhere.');
});

for (const first of ['Send confirmation', 'Story']) test(`moves a submitted draft into Story together when ${first} arrives first`, async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  await f.setMode('hold');
  const field = page.getByLabel('Your next turn');
  await field.fill(longText);
  const hold = gate();
  const turns = `**/chats/${f.chatId}/turns`;
  const story = `**/chats/${f.chatId}/story*`;
  if (first === 'Send confirmation') {
    await page.route(story, async route => { await hold.wait; await route.continue(); });
  } else {
    await page.route(turns, async route => {
      const saved = await route.fetch();
      await hold.wait;
      await route.fulfill({ response: saved });
    });
  }
  try {
    const received = first === 'Send confirmation' ? page.waitForResponse(turns)
      : page.waitForResponse(async response => response.url().includes(`/chats/${f.chatId}/story?`) && (await response.json()).totalTurns === 2);
    await page.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click();
    await (await received).finished();
    await afterPaint(page);
    const visible = await field.evaluate((n: HTMLTextAreaElement) => ({
      oldDraft: Boolean(n.value), posted: document.querySelectorAll('.turn').length === 2,
    }));
    expect(visible.oldDraft).toBe(!visible.posted);
  } finally { hold.release(); }
  await expect(field).toHaveValue('');
  await expect(page.getByRole('article')).toHaveCount(2);
  expect((await f.state()).turns.at(-1)?.user.text).toBe(longText);
  await f.write('/__test/finish', {});
});

test('sends from an older window when the reply finishes before Send confirmation', async ({ page }) => {
  const f = await setupScene(page);
  const turns = Array.from({ length: 155 }, (_, i) => ({ user: `Question ${i + 1}`, assistant: `Answer ${i + 1}`, complete: true }));
  await f.write('/api/__test/transcripts/' + f.chatId, { revision: (await f.state()).revision, turns }, 'PUT');
  for (const ordinal of [101, 61, 21]) {
    await page.getByRole('button', { name: 'Load older turns' }).evaluate(button => (button as HTMLButtonElement).click());
    await expect(page.getByRole('article').first()).toHaveAccessibleName(`Turn ${ordinal}`);
  }
  const draft = page.getByLabel('Your next turn');
  await draft.fill('I take the ferry.');
  const acknowledgement = gate();
  const refresh = gate();
  let holdReads = false;
  await page.route(`**/chats/${f.chatId}/story*`, async route => {
    if (holdReads) await refresh.wait;
    await route.continue();
  });
  await page.route(`**/chats/${f.chatId}/turns`, async route => {
    const saved = await route.fetch();
    await acknowledgement.wait;
    await route.fulfill({ response: saved });
  });
  try {
    const completed = page.waitForResponse(async response => response.url().includes(`/chats/${f.chatId}/story?`)
      && (await response.json()).latestGeneration?.status === 'succeeded');
    await page.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click();
    await (await completed).finished();
    await afterPaint(page);
    holdReads = true;
    acknowledgement.release();
    await expect(draft).toHaveValue('');
    await expect(page.getByRole('article', { name: 'Turn 156', exact: true })).toContainText('The lantern flickers.');
  } finally { acknowledgement.release(); refresh.release(); }
});

for (const first of ['Story', 'edit confirmation']) test(`swaps the edited turn and composer together when ${first} arrives first`, async ({ page }) => {
  const f = await setupScene(page, 'Old greeting.');
  const field = page.getByLabel('Your next turn');
  await field.fill('My next move.');
  await page.getByRole('button', { name: 'Edit response', exact: true }).click();
  await page.getByLabel('Edit assistant text').fill(longText);
  const hold = gate();
  const patch = '**/turns/*/assistant';
  if (first === 'Story') await page.route(patch, async route => {
    const saved = await route.fetch();
    await hold.wait;
    await route.fulfill({ response: saved });
  });
  else await page.route(`**/chats/${f.chatId}/story*`, async route => { await hold.wait; await route.continue(); });
  const reply = page.getByRole('article').locator('.assistant .prose');
  try {
    const updated = first === 'Story'
      ? page.waitForResponse(async response => response.url().includes(`/chats/${f.chatId}/story?`)
        && (await response.json()).page.turns[0]?.assistant.text === longText)
      : page.waitForResponse(patch);
    await page.getByRole('button', { name: 'Save edit', exact: true }).click();
    await updated;
    await afterPaint(page);
    if (first === 'Story') {
      expect(await reply.textContent()).toBe('Old greeting.');
      await expect(page.getByLabel('Edit assistant text')).toHaveValue(longText);
    } else {
      await expect(field).toHaveValue('My next move.');
      await expect(reply).toContainText('Lantern 40.');
    }
  } finally { hold.release(); }
  await expect(reply).toContainText('Lantern 40.');
  await expect(field).toHaveValue('My next move.');
});

for (const slow of ['Story', 'draft']) test(`applies a suggestion together in an observing tab with a delayed ${slow} response`, async ({ page, context }) => {
  const f = await setupScene(page, 'Mira waits.');
  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const edit = panel.getByRole('button', { name: 'Edit', exact: true });
  await expect(edit).toBeEnabled();
  const peer = await context.newPage();
  await peer.goto(page.url());
  const peerPanel = peer.getByRole('region', { name: 'Suggested turn' });
  await expect(peerPanel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  const hold = gate();
  const draftPath = `/chats/${f.chatId}/draft`;
  const storyPath = `/chats/${f.chatId}/story?`;
  await peer.route(slow === 'Story' ? '**' + storyPath.slice(0, -1) + '*' : '**' + draftPath, async route => {
    await hold.wait; await route.continue();
  });
  try {
    const observed = peer.waitForResponse(async response => slow === 'Story'
      ? response.url().endsWith(draftPath) && Boolean((await response.json()).text)
      : response.url().includes(storyPath) && !(await response.json()).suggestion);
    await edit.click();
    await observed;
    await afterPaint(peer);
    const both = await peer.getByLabel('Your next turn').evaluate((n: HTMLTextAreaElement) => ({
      suggestionOpen: Boolean(document.querySelector('.suggestion-panel')), draftEmpty: !n.value,
    }));
    expect(both.suggestionOpen).toBe(both.draftEmpty);
  } finally { hold.release(); }
  await expect(peerPanel).toBeHidden();
  await expect(peer.getByLabel('Your next turn')).toHaveValue('The lantern flickers. 🕯');
  await expect(peer.getByLabel('Your next turn')).not.toBeFocused();
});

test('first displays the saved draft alongside Story on a fresh device', async ({ page, browser }) => {
  const f = await setupScene(page, 'Mira waits.');
  await page.getByLabel('Your next turn').fill(longText);
  await expect.poll(async () => (await page.request.get(`/api/chats/${f.chatId}/draft`).then(r => r.json())).text).toBe(longText);
  const account = await page.context().storageState();
  for (const origin of account.origins) origin.localStorage = origin.localStorage.filter(item => item.name === 'roleplay-chat');
  const peer = await browser.newContext({ storageState: account });
  const hold = gate();
  try {
    const fresh = await peer.newPage();
    await fresh.route(`**/chats/${f.chatId}/draft`, async route => { await hold.wait; await route.continue(); });
    await fresh.goto(page.url());
    const draft = fresh.getByLabel('Your next turn');
    await expect(draft).toBeVisible();
    expect(await draft.inputValue()).toBe(longText);
  } finally { hold.release(); await peer.close(); }
});

test('keeps the submitted draft visible in a second tab until its posted turn is available', async ({ page, context }) => {
  const f = await setupScene(page, 'Mira waits.');
  await f.setMode('hold');
  await page.getByLabel('Your next turn').fill(longText);
  const peer = await context.newPage();
  await peer.goto(page.url());
  const peerDraft = peer.getByLabel('Your next turn');
  await expect(peerDraft).toHaveValue(longText);
  const hold = gate();
  await peer.route(`**/chats/${f.chatId}/story*`, async route => { await hold.wait; await route.continue(); });
  try {
    const cleared = peer.waitForResponse(async response => response.url().endsWith(`/chats/${f.chatId}/draft`)
      && (await response.json()).sentRevision > 0);
    await page.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click();
    await cleared;
    await afterPaint(peer);
    await expect(peerDraft).toHaveValue(longText);
    await expect(peer.getByRole('article')).toHaveCount(1);
  } finally { hold.release(); }
  await expect(peerDraft).toHaveValue('');
  await expect(peer.getByRole('article').last()).toContainText('Lantern 40.');
  await f.write('/__test/finish', {});
});
