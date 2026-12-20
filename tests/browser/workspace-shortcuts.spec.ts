import { devices, expect } from '@playwright/test';
import type { LibrarySnapshot } from '../../src/shared/library';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { openChatTool } from './chat-tools';
import { expectCurrentWorkspace, navigateWorkspace } from './workspace-navigation';
import { selectLibraryCategory } from './library-card-helpers';

test('workspace hints follow the held modifier and clear on blur', async ({ page }) => {
  await setupScene(page);
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  const hints = nav.locator('kbd:visible');
  await expect(nav).toBeVisible();
  for (const modifier of ['Control', 'Meta']) {
    await page.keyboard.down(modifier);
    await expect(hints).toHaveText(['1', '2', '3']);
    await page.keyboard.down('Shift');
    await expect(hints).toHaveCount(0);
    await page.keyboard.up('Shift');
    await expect(hints).toHaveCount(3);
    await page.keyboard.up(modifier);
    await expect(hints).toHaveCount(0);
  }
  await page.keyboard.down('Control');
  await expect(hints).toHaveCount(3);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(hints).toHaveCount(0);
  await page.keyboard.up('Control');
});

test('dragging a link clears workspace hints when the modifier is released during the drag', async ({ page }) => {
  await setupScene(page, 'Visit [the dock](#dock).');
  const link = page.getByRole('link', { name: 'the dock' });
  await expect(link).toBeVisible();
  const hints = page.getByRole('navigation', { name: 'Workspace' }).locator('kbd:visible');
  await page.keyboard.down('Meta');
  await expect(hints).toHaveCount(3);
  const point = await link.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 55, point.y + 12, { steps: 10 });
  try {
    await expect(hints).toHaveCount(0);
  } finally {
    await page.keyboard.up('Meta');
    await page.mouse.up();
  }
  await expect(hints).toHaveCount(0);
  await page.keyboard.down('Meta');
  await expect(hints).toHaveCount(3);
  await page.keyboard.up('Meta');
});

test('installed Mac app hints account for Safari reserving Command', async ({ page, browserName }) => {
  await page.addInitScript(() => {
    const match = window.matchMedia.bind(window);
    window.matchMedia = query => match(query === '(display-mode: standalone)' ? 'all' : query);
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
  });
  await setupScene(page);
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  const hints = nav.locator('kbd:visible');
  await expect(nav).toBeVisible();
  await page.keyboard.down('Meta');
  await expect(hints).toHaveCount(browserName === 'webkit' ? 0 : 3);
  await page.keyboard.up('Meta');
  await page.keyboard.down('Control');
  await expect(hints).toHaveText(['1', '2', '3']);
  await page.keyboard.up('Control');
  await expect(hints).toHaveCount(0);
});

test('number shortcuts switch workspaces and protect drafts and open dialogs', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  const composer = page.getByLabel('Your next turn');
  await composer.fill('Wait for the ferry.');
  await composer.press('Control+Shift+2');
  await composer.dispatchEvent('keydown', { code: 'Digit2', ctrlKey: true, isComposing: true });
  await composer.dispatchEvent('keydown', { code: 'Digit2', ctrlKey: true, repeat: true });
  await expect(composer).toBeFocused();
  await composer.press('Control+2');
  await expectCurrentWorkspace(page, 'Libraries');
  await page.keyboard.press('Meta+3');
  await expectCurrentWorkspace(page, 'Settings');
  await page.keyboard.press('Meta+1');
  await expect(composer).toHaveValue('Wait for the ferry.');

  await openChatTool(page, 'Chat settings');
  const title = page.getByLabel('Chat title', { exact: true });
  await title.fill('Unsaved ferry title');
  await title.press('Control+3');
  const confirm = page.getByRole('dialog', { name: 'Leave editor?' });
  await expect(confirm).toBeVisible();
  await page.keyboard.press('Meta+2');
  await confirm.getByRole('button', { name: 'Go back' }).press('Enter');
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('Unsaved ferry title');
  await title.press('Meta+2');
  await confirm.getByRole('button', { name: 'Leave editor', exact: true }).click();
  await expectCurrentWorkspace(page, 'Libraries');
});

test.describe('with no selected chat', () => {
  test.use({ starterChat: false });
  test('number shortcuts return to New chat from compact navigation', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 840 });
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account' }).click();
    const newChat = page.getByRole('main', { name: 'New chat', exact: true });
    await expect(newChat).toBeVisible();
    await page.getByRole('button', { name: 'Workspace', exact: true }).click();
    await page.keyboard.press('Control+3');
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(newChat).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+3');
    await expectCurrentWorkspace(page, 'Settings');
    await page.keyboard.press('Control+1');
    await expect(newChat).toBeVisible();
  });
});

test('Impersonate shortcut acts on the Story draft without submitting it or repeating while held', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const input = page.getByLabel('Your next turn');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  await f.setMode('hold');
  await input.fill('Let Mira go first.');
  await input.dispatchEvent('keydown', { key: 'i', code: 'KeyI', ctrlKey: true, isComposing: true });
  // Control+Shift+I opens Request inspector on Mac. Command+Shift+I is unbound.
  await input.press('Meta+Shift+i');
  await expect(panel).toBeHidden();
  await input.press('Control+i');
  await expect(panel).toBeVisible();
  await input.dispatchEvent('keydown', { key: 'i', code: 'KeyI', ctrlKey: true, repeat: true });
  await f.write('/__test/finish', {});
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  expect(await f.calls()).toHaveLength(1);
  expect((await f.state()).turns).toHaveLength(1);
  await expect(input).toHaveValue('Let Mira go first.');
});

test('Impersonate appends variants to the open panel until dismissal', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const input = page.getByLabel('Your next turn');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  const version = panel.getByLabel('Suggestion version', { exact: true });
  const previous = panel.getByRole('button', { name: 'Previous suggestion' });
  const first = panel.getByText('The lantern flickers. 🕯', { exact: true });
  await input.press('Meta+i');
  await expect(first).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();

  await f.setMode('placeholder');
  await input.fill('Ask about the ferry.');
  await input.press('Meta+i');
  await expect(panel.getByText('placeholder', { exact: true })).toBeVisible();
  await expect(version).toHaveValue('2');
  expect((await f.calls())[1].body.messages.at(-1)?.content).toContain('Ask about the ferry.');

  await previous.click();
  await expect(first).toBeVisible();
  await f.setMode('normal');
  await page.keyboard.press('Control+i');
  await expect(version).toHaveValue('3');
  await expect(previous).toBeEnabled();
  await page.reload();
  await previous.click();
  await expect(panel.getByText('placeholder', { exact: true })).toBeVisible();
  await previous.click();
  await expect(first).toBeVisible();

  await page.getByRole('button', { name: 'Composer actions' }).click();
  await page.getByRole('menuitem', { name: 'Impersonate' }).click();
  await expect(version).toHaveValue('4');
  await panel.getByRole('button', { name: 'Dismiss' }).click();
  await expect(panel).toBeHidden();
  await input.press('Control+i');
  await expect(first).toBeVisible();
  await expect(version).toBeEnabled();
  await expect(version).toHaveValue('1');
  await expect(previous).toBeDisabled();
  expect(await f.calls()).toHaveLength(5);
  expect((await f.state()).turns).toHaveLength(1);
});

test('Impersonate shortcut works off the composer only on the active Story page', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const input = page.getByLabel('Your next turn');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  await f.setMode('hold');
  await input.fill('Let Mira go first.');

  await page.getByRole('button', { name: 'Composer actions', exact: true }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Meta+i');
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(panel).toBeHidden();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Guidance', exact: true }).click();
  const guidance = page.getByRole('dialog', { name: 'Guidance', exact: true });
  await guidance.getByLabel('Author’s note').press('Meta+i');
  await expect(guidance).toBeVisible();
  await expect(panel).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(guidance).toBeHidden();

  await openChatTool(page, 'Chat settings');
  await page.getByLabel('Chat title', { exact: true }).press('Meta+i');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(input).toHaveValue('Let Mira go first.');
  expect(await f.calls()).toHaveLength(0);

  await input.evaluate(field => field.blur());
  await expect(input).not.toBeFocused();
  await page.keyboard.press('Meta+i');
  await expect(panel).toBeVisible();
  await f.write('/__test/finish', {});
  await expect(panel.getByText('The lantern flickers. 🕯', { exact: true })).toBeVisible();
  expect(await f.calls()).toHaveLength(1);
  expect((await f.state()).turns).toHaveLength(1);
  await expect(input).toHaveValue('Let Mira go first.');
});

test('compact Chat details blocks the Impersonate shortcut until dismissed', async ({ page }) => {
  await page.setViewportSize({ width: 700, height: 900 });
  const f = await setupScene(page, 'Mira waits.');
  const input = page.getByLabel('Your next turn');
  const toggle = page.getByRole('button', { name: /Chat details$/ });
  await input.fill('Stay at the dock.');
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Control+i');
  await page.keyboard.press('Meta+i');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await input.fill('Look for the ferry.');
  await input.press('Control+i');
  const panel = page.getByRole('region', { name: 'Suggested turn' });
  await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  const calls = await f.calls();
  expect(calls).toHaveLength(1);
  expect(calls[0].body.messages.at(-1)?.content).toContain('Look for the ferry.');
});

test('a focused closed dropdown lets Save through and still accepts typed letters', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  const library: LibrarySnapshot = await page.request.get('/api/library').then(response => response.json());
  await f.write('/api/library', { revision: library.revision, kind: 'characters', data: {
    name: 'Scout', description: 'A scout.', personality: '', scenario: '', mes_example: '', first_mes: '',
  } });
  await openChatTool(page, 'Chat settings');
  const title = page.getByLabel('Chat title', { exact: true });
  const picker = page.getByRole('combobox', { name: 'Character', exact: true });
  await title.fill('Saved from picker');
  await picker.press('Meta+s');
  await expect(picker).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => (await f.state()).settings.title).toBe('Saved from picker');
  await expect(picker).toBeEnabled();
  await picker.press('s');
  await expect(picker).toHaveAttribute('aria-expanded', 'true');
  await picker.press('Enter');
  await expect(picker).toContainText('Scout');
});

test('save shortcut in Chat settings updates the baseline without leaving the editor', async ({ page }) => {
  const f = await setupScene(page, 'Mira waits.');
  await openChatTool(page, 'Chat settings');
  const title = page.getByLabel('Chat title', { exact: true });
  await title.fill('First saved title');
  await page.route('**/api/chats/' + f.chatId + '/selections', route => route.fulfill({
    status: 409, json: { message: 'Save was rejected.' },
  }), { times: 1 });
  await title.press('Meta+s');
  await expect(page.getByRole('alert')).toContainText('Save was rejected.');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(title).toHaveValue('First saved title');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  expect((await f.state()).settings.title).not.toBe('First saved title');
  await title.press('Meta+s');
  await expect.poll(async () => (await f.state()).settings.title).toBe('First saved title');
  await expect(title).toBeVisible();
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();

  await title.fill('Second saved title');
  await title.press('Enter');
  await expect(title).not.toBeFocused();
  await page.keyboard.press('Meta+s');
  await expect.poll(async () => (await f.state()).settings.title).toBe('Second saved title');
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
});

test('saving a new Library editor in place can update the same record again', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Personas');
  await page.getByRole('button', { name: 'New persona' }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const read = async (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  await name.fill('Saved persona');
  await name.press('Meta+s');
  await expect.poll(async () => (await read()).personas.find(persona => persona.name === 'Saved persona')?.id).toBeTruthy();
  const id = (await read()).personas.find(persona => persona.name === 'Saved persona')!.id;
  await expect(name).toBeVisible();
  await expect(name).toHaveValue('Saved persona');
  const revision = (await read()).revision;
  await name.fill(' Saved persona ');
  const noOp = page.waitForResponse(response => response.url().endsWith('/api/library/' + id) && response.request().method() === 'PUT');
  await name.press('Meta+s');
  expect((await noOp).ok()).toBe(true);
  await expect(name).toHaveValue('Saved persona');
  expect((await read()).revision).toBe(revision);
  await name.fill('Revised persona');
  await name.press('Enter');
  await expect(name).not.toBeFocused();
  await page.keyboard.press('Meta+s');
  await expect.poll(async () => (await read()).personas.find(persona => persona.id === id)?.name).toBe('Revised persona');
  await expect(name).toBeVisible();
  await expect((await read()).personas.filter(persona => /Saved persona|Revised persona/.test(persona.name))).toHaveLength(1);
});

test('keeps the active Lorebook entry across a save in place', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Lorebooks');
  await page.getByRole('button', { name: 'New lorebook', exact: true }).click();
  await page.getByLabel('Book name', { exact: true }).fill('Shortcut atlas');
  const entry = page.getByLabel('Entry name', { exact: true });
  for (const marker of ['First marker', 'Second marker']) {
    await page.getByRole('button', { name: 'Add entry', exact: true }).click();
    await entry.fill(marker);
    await page.getByLabel('Lore content', { exact: true }).fill(marker + ' content.');
  }
  await entry.press('Meta+s');
  const read = async (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  await expect.poll(async () => (await read()).lorebooks.find(book => book.name === 'Shortcut atlas')?.entries.length).toBe(2);
  await expect(entry).toHaveValue('Second marker');
  await entry.fill('Updated second marker');
  await entry.press('Enter');
  await expect(entry).not.toBeFocused();
  await expect(entry).toHaveValue('Updated second marker');
  expect((await read()).lorebooks.find(book => book.name === 'Shortcut atlas')?.entries.map(item => item.name))
    .toEqual(['First marker', 'Second marker']);
  await entry.press('Meta+s');
  await expect.poll(async () => (await read()).lorebooks.find(book => book.name === 'Shortcut atlas')?.entries.map(item => item.name))
    .toEqual(['First marker', 'Updated second marker']);
  await expect(entry).toHaveValue('Updated second marker');
});

test('Enter in a Library field ends editing without saving the draft', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Personas');
  await page.getByRole('button', { name: 'New persona' }).click();
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const description = page.getByRole('textbox', { name: 'Persona description', exact: true });
  const read = async (): Promise<LibrarySnapshot> => page.request.get('/api/library').then(response => response.json());
  const revision = (await read()).revision;
  await name.fill('Enter draft');
  await name.press('Enter');
  await expect(name).toHaveValue('Enter draft');
  await expect(name).not.toBeFocused();
  expect((await read()).revision).toBe(revision);

  await description.fill('First line');
  await description.press('End');
  await description.press('Enter');
  await description.pressSequentially('Second line');
  await expect(description).toHaveValue('First line\nSecond line');
  expect((await read()).revision).toBe(revision);

  const save = page.getByRole('button', { name: 'Save', exact: true });
  await save.press('Enter');
  await expect(name).toBeHidden();
  expect((await read()).personas.find(persona => persona.name === 'Enter draft')?.description).toBe('First line\nSecond line');
});

test('Enter in Chat settings keeps the new title as an unsaved draft', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  const f = await setupScene(page, 'Mira waits.');
  const savedTitle = (await f.state()).settings.title;
  await openChatTool(page, 'Chat settings');
  const title = page.getByLabel('Chat title', { exact: true });
  await title.fill('Draft chat title');
  await title.press('Enter');
  await expect(title).toHaveValue('Draft chat title');
  await expect(title).not.toBeFocused();
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  expect((await f.state()).settings.title).toBe(savedTitle);
  await page.route('**/api/chats/' + f.chatId + '/selections', route => route.fulfill({
    status: 409, json: { message: 'Save was rejected.' },
  }), { times: 1 });
  await title.press('Control+s');
  await expect(page.getByRole('alert')).toContainText('Save was rejected.');
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(title).toHaveValue('Draft chat title');
  await title.focus();
  await page.keyboard.down('Control');
  for (const [label, key] of [['Save', 'S'], ['Cancel', 'Esc']]) {
    const button = page.getByRole('button', { name: label, exact: true });
    expect(await button.evaluate(b => getComputedStyle(b, '::after').content)).toContain(key);
  }
  await page.keyboard.press('KeyS');
  await page.keyboard.up('Control');
  await expect.poll(async () => (await f.state()).settings.title).toBe('Draft chat title');
  await expect(page.getByLabel('Your next turn')).toBeVisible();
});

for (const device of [
  { label: 'Mac', platform: 'MacIntel', userAgent: devices['Desktop Chrome'].userAgent.replace(/\(.*?\)/, '(Macintosh; Intel Mac OS X 10_15_7)'), badge: '⌘I', shortcut: 'Meta+I' },
  { label: 'Windows', platform: 'Win32', userAgent: devices['Desktop Chrome'].userAgent.replace(/\(.*?\)/, '(Windows NT 10.0; Win64; x64)'), badge: 'Ctrl+I', shortcut: 'Control+I' },
  { label: 'Linux', platform: 'Linux x86_64', userAgent: devices['Desktop Chrome'].userAgent.replace(/\(.*?\)/, '(X11; Linux x86_64)'), badge: 'Ctrl+I', shortcut: 'Control+I' },
  { label: 'iPhone', platform: 'iPhone', userAgent: devices['iPhone 13'].userAgent },
  { label: 'Android', platform: 'Linux armv8l', userAgent: devices['Pixel 7'].userAgent },
]) test(`Impersonate shows the right keyboard hint on ${device.label}`, async ({ browser, baseURL }, testInfo) => {
  const desktop = Boolean(device.badge);
  const context = await browser.newContext({
    baseURL, userAgent: device.userAgent, hasTouch: !desktop,
    viewport: desktop ? { width: 1280, height: 800 } : { width: 320, height: 760 },
  });
  try {
    await context.addInitScript(({ platform, desktop }) => {
      Object.defineProperty(navigator, 'platform', { value: platform });
      // Chromium can report the Windows host's touch points even with hasTouch: false.
      if (desktop) Object.defineProperty(navigator, 'maxTouchPoints', { value: 0 });
    }, { platform: device.platform, desktop });
    const page = await context.newPage();
    const f = await setupScene(page, 'Mira waits.');
    for (const theme of ['dark', ...(device.label === 'Mac' || device.label === 'iPhone' ? ['light', 'midnight-black', 'porcelain'] as const : [])] as const) {
      if (theme !== 'dark') await f.setTheme(theme);
      await page.getByRole('button', { name: 'Composer actions', exact: true }).click();
      const action = page.getByRole('menuitem', { name: 'Impersonate', exact: true });
      await expect(action).toBeInViewport();
      await expect(action.locator('svg')).toHaveCount(0);
      const badge = action.locator('kbd');
      if (device.badge && device.shortcut) {
        await expect(badge).toHaveText(device.badge);
        await expect(badge).toBeVisible();
        await expect(action).toHaveAttribute('aria-keyshortcuts', device.shortcut);
      } else {
        await expect(badge).toHaveCount(0);
        await expect(action).not.toHaveAttribute('aria-keyshortcuts');
      }
      await action.screenshot({path:testInfo.outputPath(`impersonate-${theme}.png`)});
      await page.keyboard.press('Escape');
    }
  } finally { await context.close(); }
});
