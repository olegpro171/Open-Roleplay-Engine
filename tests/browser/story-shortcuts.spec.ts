import { devices, expect, type Locator } from '@playwright/test';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';

const turns = [
  { user: 'Earlier question', assistant: 'Earlier reply', complete: true },
  { user: 'Latest question', assistant: 'Latest reply', complete: true },
];
const hint = (control: Locator) => control.evaluate(button => {
  const style = getComputedStyle(button, '::after');
  return style.visibility === 'visible' && style.content !== 'none' ? style.content : '';
});

for (const platform of ['MacIntel', 'Win32', 'Linux x86_64']) {
  const alt = platform !== 'MacIntel';
  const mod = alt ? 'Alt' : 'Control';
  test(`X cancels the running suggestion or response on ${platform}`, async ({ page }) => {
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', { value }), platform);
    const f = await setupScene(page, 'Mira waits.');
    const composer = page.getByLabel('Your next turn');
    const panel = page.getByRole('region', { name: 'Suggested turn' });
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    const draft = 'Look for the lantern.';
    await f.setMode('hold');
    await composer.fill(draft);
    await composer.press('Control+i');
    await expect(panel.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await expect(cancel).toHaveAttribute('aria-keyshortcuts', mod + '+X');
    await page.keyboard.down(mod);
    expect(await hint(cancel)).toContain('X');
    await page.keyboard.up(mod);
    await composer.press(mod + '+x');
    await expect(panel).toBeHidden();
    await expect(composer).toHaveValue(draft);
    await expect.poll(async () => (await f.state()).generations.find(g => g.kind === 'impersonate')?.status).toBe('cancelled');

    await composer.press('Control+Enter');
    const turn = page.getByRole('article', { name: 'Turn 2', exact: true });
    await expect(turn.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await page.reload();
    await expect(cancel).toHaveAttribute('aria-keyshortcuts', mod + '+X');
    await expect(cancel).toBeEnabled();
    await composer.press(mod + '+x');
    await expect(turn).toContainText('Generation cancelled');
    await expect(page.getByRole('dialog')).toBeHidden();
    const saved = await f.state();
    expect(saved.turns.at(-1)).toMatchObject({ complete: false, user: { text: draft } });
    expect(saved.generations.find(g => g.turnId === saved.turns.at(-1)?.id)?.status).toBe('cancelled');
    await composer.press(mod + '+x');
    await expect(page.getByRole('dialog')).toBeHidden();
    await composer.press(mod + '+Shift+d');
    await expect(page.getByRole('dialog', { name: 'Delete turn 2?' })).toBeVisible();
  });

  test(`quick regenerate targets the visible suggestion session on ${platform}`, async ({ page }) => {
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', { value }), platform);
    const f = await setupScene(page, 'Mira waits.');
    const composer = page.getByLabel('Your next turn');
    const panel = page.getByRole('region', { name: 'Suggested turn' });
    const suggestionNext = panel.getByRole('button', { name: 'Next suggestion' });
    const storyNext = page.getByRole('button', { name: 'Next response' });
    const regenerate = () => composer.press(mod + '+r');
    await composer.fill('Ask for the lantern.');
    await composer.press('Control+i');
    await expect(suggestionNext).toHaveAttribute('title', 'Generate another suggestion');
    await page.keyboard.down(mod);
    expect(await hint(suggestionNext)).toContain('R');
    expect(await hint(storyNext)).toBe('');
    await page.keyboard.up(mod);

    await f.setMode('hold');
    await regenerate();
    await expect(panel.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await regenerate();
    await f.write('/__test/finish', {});
    await expect(panel.getByLabel('Suggestion version', { exact: true })).toHaveValue('2');
    await expect(suggestionNext).toHaveAttribute('title', 'Generate another suggestion');
    expect(await f.calls()).toHaveLength(2);

    await f.setMode('normal');
    await panel.getByRole('button', { name: 'Previous suggestion' }).click();
    await expect(panel.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
    await expect(panel.getByLabel('Suggestion version', { exact: true })).toHaveValue('1');
    await composer.fill('Ask where the ferry went.');
    await regenerate();
    await expect(panel.getByLabel('Suggestion version', { exact: true })).toHaveValue('3');
    await expect(suggestionNext).toHaveAttribute('title', 'Generate another suggestion');
    expect((await f.calls())[2].body.messages.at(-1)?.content).toContain('Ask where the ferry went.');
    await expect(page.getByLabel('Response version', { exact: true })).toHaveValue('1');
    await panel.getByRole('button', { name: 'Dismiss' }).click();
    await expect(panel).toBeHidden();
    await expect(storyNext).toHaveAttribute('aria-keyshortcuts', mod + '+R');
    await regenerate();
    await expect(page.getByLabel('Response version', { exact: true })).toHaveValue('2');
    expect(await f.calls()).toHaveLength(4);
  });

  test(`Story shortcuts open chat details and act on the latest turn on ${platform}`, async ({ page }) => {
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', { value }), platform);
    const f = await setupScene(page);
    await f.write('/api/__test/transcripts/' + f.chatId, { revision: (await f.state()).revision, turns }, 'PUT');
    await expect(page.getByText('Latest reply', { exact: true })).toBeVisible();
    const press = (controlKey: string, altKey = controlKey) => page.keyboard.press(mod + '+' + (alt ? altKey : controlKey));
    const input = page.getByLabel('Your next turn');
    await input.fill('My draft');
    const unfocus = () => input.evaluate(field => field.blur());
    await unfocus();

    for (const [key, name] of [['B', 'Chat branches'], ['P', 'Pinned turns'], ['G', 'Guidance']]) {
      await press(key);
      const dialog = page.getByRole('dialog', { name, exact: true });
      await expect(dialog).toBeVisible();
      await press('R');
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
    await press('S');
    const title = page.getByLabel('Chat title', { exact: true });
    await expect(title).toBeVisible();
    await title.fill('Saved chat title');
    await title.press(alt ? 'Control+s' : 'Meta+s');
    await expect.poll(async () => (await f.state()).settings.title).toBe('Saved chat title');
    await expect(title).toBeEnabled();
    await title.fill('Revised chat title');
    await title.press(mod + '+s');
    await expect(input).toBeVisible();
    expect((await f.state()).settings.title).toBe('Revised chat title');
    await expect(input).not.toBeFocused();
    await press('M');
    await expect(page.getByRole('region', { name: 'Memory', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await press('Shift+I', 'I');
    await expect(page.getByRole('region', { name: 'Request inspector', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(input).toHaveValue('My draft');

    const turn = page.getByRole('article', { name: 'Turn 2', exact: true });
    const first = page.getByRole('article', { name: 'Turn 1', exact: true });
    const edit = turn.getByRole('button', { name: 'Edit input' });
    await input.focus();
    if (!alt) {
      await press('E');
      await expect(input).toBeFocused();
      await page.keyboard.down(mod);
      expect(await hint(edit)).toBe('');
      await page.keyboard.up(mod);
    }
    await unfocus();
    // A Cyrillic character on the same physical key invokes the same action.
    await page.locator('body').dispatchEvent('keydown', { key: alt ? 'ц' : 'у', code: alt ? 'KeyW' : 'KeyE',
      altKey: alt, ctrlKey: !alt });
    await expect(page.getByLabel('Edit user text')).toHaveValue('Latest question');
    await press('Shift+X', 'C');
    await expect(page.getByRole('dialog', { name: 'Close chat' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Cancel edit' }).click();
    await press('Shift+E', 'A');
    await expect(page.getByLabel('Edit assistant text')).toHaveValue('Latest reply');
    await page.getByRole('button', { name: 'Cancel edit' }).click();
    await press('Shift+R', 'T');
    await expect(page.getByRole('dialog', { name: 'Regenerate', exact: true })).toBeVisible();
    await press('R');
    await page.keyboard.press('Escape');
    expect(await f.calls()).toHaveLength(0);

    for (const ignored of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { metaKey: true }]) {
      await input.dispatchEvent('keydown', { key: 'r', code: 'KeyR', ctrlKey: !alt, altKey: alt, ...ignored });
    }
    await turn.getByLabel('Response version', { exact: true }).press(mod + '+r');
    expect(await f.calls()).toHaveLength(0);
    await input.focus();
    await f.setMode('hold');
    await press('R');
    await expect.poll(async () => (await f.calls()).length).toBe(1);
    // A held key must never cancel or delete through auto-repeat.
    await input.dispatchEvent('keydown', { key: 'x', code: 'KeyX', altKey: alt, ctrlKey: !alt, repeat: true });
    await press('Shift+D');
    await press('R');
    await expect(page.getByRole('dialog')).toBeHidden();
    await f.write('/__test/finish', {});
    await expect(turn.getByLabel('Response version', { exact: true })).toHaveValue('2');
    expect(await f.calls()).toHaveLength(1);
    await first.getByRole('button', { name: 'More turn actions' }).click();
    await press('Shift+D');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await turn.getByRole('button', { name: 'More turn actions' }).click();
    await page.keyboard.down(mod);
    expect(await hint(page.getByRole('menuitem', { name: 'Delete turn' }))).toContain('⇧D');
    await page.keyboard.up(mod);
    const handledDelete = await page.getByRole('menuitem', { name: 'Delete turn' }).evaluate((item, altKey) => {
      const event = new KeyboardEvent('keydown', { key: 'D', code: 'KeyD', shiftKey: true,
        ctrlKey: !altKey, altKey, bubbles: true, cancelable: true });
      return !item.dispatchEvent(event);
    }, alt);
    expect(handledDelete).toBe(true);
    const confirm = page.getByRole('dialog', { name: 'Delete turn 2?' });
    await expect(confirm).toContainText('Latest question');
    await expect(confirm).not.toContainText('Earlier question');
    await page.keyboard.press('Escape');
    expect((await f.state()).turns).toHaveLength(2);
    await press('Shift+D');
    await expect(confirm).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(turn).toHaveCount(0);
    expect((await f.state()).turns.map(turn => turn.user.text)).toEqual(['Earlier question']);
    await expect(input).toHaveValue('My draft');
    await press('Shift+X', 'C');
    await expect(page.getByRole('main', { name: 'New chat' })).toBeVisible();
  });
}

test('Ctrl+X stays available for Cut in the Linux composer during generation', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' });
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (X11; Linux x86_64)' });
  });
  const f = await setupScene(page, 'Mira waits.');
  await f.setMode('hold');
  const composer = page.getByLabel('Your next turn');
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  await composer.fill('Draft guidance');
  await composer.press('Control+i');
  await expect(cancel).toBeEnabled();
  await composer.focus();
  const nativeCutAllowed = await composer.evaluate(element => {
    (element as HTMLTextAreaElement).select();
    return element.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'x', code: 'KeyX', ctrlKey: true, bubbles: true, cancelable: true,
    }));
  });
  expect(nativeCutAllowed).toBe(true);
  await page.keyboard.down('Control');
  expect(await hint(cancel)).toBe('');
  await page.keyboard.up('Control');
  await expect(cancel).toBeEnabled();
  await expect(cancel).toHaveAttribute('aria-keyshortcuts', 'Alt+X');
  await composer.press('Alt+x');
  await expect(page.getByRole('region', { name: 'Suggested turn' })).toBeHidden();
});

test('Tab and Shift+Tab leave focus and the composer selection alone', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  const draft = page.getByLabel('Your next turn');
  await draft.fill('Meet at the old bridge.');
  await draft.evaluate(field => (field as HTMLTextAreaElement).setSelectionRange(12, 15));
  await page.getByText('Mira waits.', { exact: true }).click();
  await page.keyboard.press('Tab');
  await expect(draft).not.toBeFocused();
  await draft.focus();
  await page.keyboard.press('Tab');
  await expect(draft).toBeFocused();
  await page.keyboard.type('new');
  await expect(draft).toHaveValue('Meet at the new bridge.');
  await page.keyboard.press('Shift+Tab');
  await expect(draft).toBeFocused();
  const nav = page.getByRole('navigation', { name: 'Workspace' });
  const story = nav.getByRole('button', { name: 'Story' });
  await story.click();
  await page.keyboard.press('Tab');
  await expect(story).toBeFocused();
  await expect(draft).not.toBeFocused();
});

test('returning from each chat tool keeps the composer unfocused even after Tab', async ({ page }) => {
  await setupScene(page, 'Mira waits.');
  const draft = page.getByLabel('Your next turn');
  await draft.fill('Meet at the old bridge.');
  for (const name of ['Chat settings', 'Inspect memory', 'Request inspector']) {
    await draft.evaluate(field => (field as HTMLTextAreaElement).setSelectionRange(12, 15));
    await page.getByRole('button', { name, exact: true }).click();
    await expect(draft).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(draft).toBeVisible();
    await expect(draft).not.toBeFocused();
    await page.keyboard.press('Tab');
    await expect(draft).not.toBeFocused();
    await draft.focus();
    expect(await draft.evaluate((field: HTMLTextAreaElement) => field.value.slice(field.selectionStart, field.selectionEnd))).toBe('old');
  }
});

test.describe('with a touch keyboard', () => {
  const { userAgent, viewport, isMobile, hasTouch } = devices['iPhone 13'];
  test.use({ userAgent, viewport, isMobile, hasTouch });

  test('a touch return from a chat tool leaves the composer unfocused', async ({ page }) => {
    await setupScene(page, 'Mira waits.');
    await page.getByRole('button', { name: /Chat details$/ }).tap();
    await page.getByRole('button', { name: 'Request inspector', exact: true }).tap();
    await page.getByRole('button', { name: 'Return to chat', exact: true }).tap();
    const draft = page.getByLabel('Your next turn');
    await expect(draft).toBeVisible();
    await expect(draft).not.toBeFocused();
  });
});

test('Ctrl+E reopens the latest input after cancelling or saving a keyboard edit', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperties(navigator, { platform: { value: 'MacIntel' }, maxTouchPoints: { value: 0 } });
  });
  const f = await setupScene(page);
  await f.write('/api/__test/transcripts/' + f.chatId, { revision: (await f.state()).revision, turns }, 'PUT');
  await expect(page.getByText('Latest reply', { exact: true })).toBeVisible();
  const draft = page.getByLabel('Your next turn');
  const editor = page.getByLabel('Edit user text');
  await draft.fill('My next turn');
  await draft.evaluate(field => field.blur());

  await page.keyboard.press('Control+e');
  await expect(editor).toHaveValue('Latest question');
  await editor.fill('Discard this');
  await page.getByRole('button', { name: 'Cancel edit' }).click();
  await expect(draft).toHaveValue('My next turn');
  await page.keyboard.press('Control+e');
  await expect(editor).toHaveValue('Latest question');
  await expect(page.getByRole('button', { name: 'Cancel edit' })).toHaveAttribute('aria-keyshortcuts', 'Control+Escape');
  await editor.fill('Keep this edit until I cancel');
  await editor.press('Escape');
  await expect(editor).toHaveValue('Keep this edit until I cancel');
  await expect(editor).not.toBeFocused();
  await page.keyboard.press('Control+Escape');
  await expect(draft).toHaveValue('My next turn');

  const opener = page.getByRole('button', { name: 'Guidance', exact: true });
  await opener.focus();
  await page.keyboard.press('Control+e');
  await editor.fill('Revised question');
  await editor.press('Control+Enter');
  await expect(draft).toHaveValue('My next turn');
  await expect(opener).toBeFocused();
  await page.keyboard.press('Control+e');
  await expect(editor).toHaveValue('Revised question');
  await editor.press('Control+Escape');
  await expect(opener).toBeFocused();
});

test('a context menu clears Story and workspace hints even when the page misses Control release', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  await setupScene(page, 'Mira waits.');
  const text = page.getByText('Mira waits.', { exact: true });
  const settings = page.getByRole('button', { name: 'Chat settings', exact: true });
  const numbers = page.getByRole('navigation', { name: 'Workspace' }).locator('kbd:visible');
  await expect(text).toBeVisible();
  await page.keyboard.down('Control');
  await expect(numbers).toHaveCount(3);
  expect(await hint(settings)).toContain('S');

  // The native menu can consume keyup. Check the hints before sending any further input.
  const nativeMenuAllowed = await text.evaluate(el => el.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, ctrlKey: true, button: 2,
  })));
  expect(nativeMenuAllowed).toBe(true);
  await expect(numbers).toHaveCount(0);
  expect(await hint(settings)).toBe('');

  await page.keyboard.up('Control');
  await page.keyboard.down('Control');
  await expect(numbers).toHaveCount(3);
  expect(await hint(settings)).toContain('S');
  await text.click({ button: 'right' });
  await expect(numbers).toHaveCount(0);
  expect(await hint(settings)).toBe('');
  await page.keyboard.up('Control');
});

test('Linux Story hints stay aligned in every theme on desktop and compact layouts', async ({ page }, info) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' }));
  const f = await setupScene(page);
  await f.write('/api/__test/transcripts/' + f.chatId, { revision: (await f.state()).revision, turns }, 'PUT');
  for (const theme of ['dark', 'light', 'midnight-black', 'porcelain'] as const) {
    await f.setTheme(theme);
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const latest = page.getByRole('article', { name: 'Turn 2', exact: true });
      const edit = latest.getByRole('button', { name: 'Edit response' });
      await expect(edit).toBeVisible();
      // The button stays visible across resizes. Measure Alt's effect only
      // once the previous viewport's pin placement and captions have changed.
      await expect(latest.getByRole('button', { name: 'Pin', exact: true })).toBeVisible({ visible: width === 1280 });
      await expect.poll(() => edit.evaluate(button => button.clientWidth > button.clientHeight)).toBe(width === 1280);
      const bounds = await edit.boundingBox();
      await page.keyboard.down('Alt');
      expect(await hint(edit)).toContain('A');
      await expect(edit).toHaveAccessibleName('Edit response');
      expect(await edit.boundingBox()).toEqual(bounds);
      expect(await hint(page.getByRole('article', { name: 'Turn 1', exact: true }).getByRole('button', { name: 'Edit response' }))).toBe('');
      await latest.locator('.turn-controls').screenshot({ path: info.outputPath(theme + '-' + width + '-turn.png') });
      if (width <= 390) {
        await page.keyboard.up('Alt');
        await page.getByRole('button', { name: /Chat details$/ }).click();
        await page.keyboard.down('Alt');
      }
      const sidebar = page.locator('.chat-page-actions');
      expect(await hint(sidebar.getByRole('button', { name: 'Chat settings' }))).toContain('S');
      await sidebar.screenshot({ path: info.outputPath(theme + '-' + width + '-chat.png') });
      if (width <= 390) await page.keyboard.press('Escape');
      await page.keyboard.up('Alt');
      expect(await hint(edit)).toBe('');
    }
  }
});

test('turn actions use available space, keep pinning available and identify the exact turn to delete', async ({ page }) => {
  const scene = await setupScene(page);
  await scene.write('/api/__test/transcripts/' + scene.chatId, { revision: (await scene.state()).revision, turns }, 'PUT');
  await page.setViewportSize({ width: 800, height: 810 });
  const earlier = page.getByRole('article', { name: 'Turn 1', exact: true });
  const edit = earlier.getByRole('button', { name: 'Edit response' });
  await expect(edit).toBeVisible();
  await expect.poll(async () => (await edit.boundingBox())?.width).toBeGreaterThan(90);
  const more = earlier.getByRole('button', { name: 'More turn actions' });
  await page.setViewportSize({ width: 375, height: 700 });
  await expect(earlier.getByRole('button', { name: 'Pin', exact: true })).toBeHidden();
  await more.click();
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
  await expect.poll(async () => (await scene.state()).turns[0].pinned).toBe(true);
  await more.click();
  await expect(page.getByRole('menuitem', { name: 'Unpin', exact: true })).toBeEnabled();
  await page.getByRole('menuitem', { name: 'Delete turn' }).click();
  const confirmation = page.getByRole('dialog', { name: 'Delete turn 1?' });
  await expect(confirmation).toContainText('Earlier question');
  await expect(confirmation).not.toContainText('Latest question');
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await page.setViewportSize({ width: 800, height: 810 });
  await expect(earlier.getByRole('button', { name: 'Unpin', exact: true })).toBeEnabled();
  expect((await scene.state()).turns).toHaveLength(2);
});

test('two-digit version counts keep turn actions on one line as pinning and labels return', async ({ page }) => {
  const scene = await setupScene(page);
  await scene.write('/api/__test/transcripts/' + scene.chatId, { revision: (await scene.state()).revision, turns }, 'PUT');
  const snapshot = await scene.state();
  let revision = snapshot.revision;
  for (let i = 2; i <= 10; i++) {
    const saved = await scene.write(`/api/chats/${scene.chatId}/turns/${snapshot.turns[1].id}/variants`, {
      revision, requestId: crypto.randomUUID(), text: `Answer ${i}`, select: true,
    });
    revision = saved.revision;
  }
  const turn = page.getByRole('article', { name: 'Turn 2', exact: true });
  const version = turn.getByRole('textbox', { name: 'Response version', exact: true });
  const more = turn.getByRole('button', { name: 'More turn actions' });
  await expect(version).toHaveValue('10');
  for (const width of [320, 325, 326, 330, 340, 341, 390, 461, 475, 600, 610, 615, 620, 625, 735, 745, 755, 800]) {
    await page.setViewportSize({ width, height: 760 });
    await expect.poll(async () => {
      const [number, menu] = await Promise.all([version.boundingBox(), more.boundingBox()]);
      if (!number || !menu) return Infinity;
      return Math.abs(number.y + number.height / 2 - menu.y - menu.height / 2);
    }, { message: `Alignment of the last turn at ${width}px` }).toBeLessThan(2);
  }
  await expect.poll(async () => (await turn.getByRole('button', { name: 'Edit response' }).boundingBox())?.width).toBeGreaterThan(90);
});
