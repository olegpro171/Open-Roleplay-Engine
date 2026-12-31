import { devices, expect, webkit, type Page } from '@playwright/test';
import { appearanceStatusSchema, type Theme } from '../../src/shared/appearance';
import { test } from './isolated-app';

async function setup(page: Page, origin: string, theme: Theme) {
  await page.addInitScript(() => {
    const viewport = window.visualViewport;
    if (!viewport) throw new Error('Visual viewport is required for this test');
    let loss = 0;
    let top = 0;
    Object.defineProperty(viewport, 'offsetTop', { get: () => top });
    Object.defineProperty(viewport, 'pageTop', { get: () => window.scrollY + top });
    window.addEventListener('test-keyboard-pan', event => {
      if (!(event instanceof CustomEvent)) return;
      top = event.detail;
      viewport.dispatchEvent(new Event('scroll'));
    });
    Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - loss });
    Object.defineProperty(viewport, 'scale', { get: () => 1 });
    window.addEventListener('test-keyboard-loss', event => {
      if (!(event instanceof CustomEvent)) return;
      loss = event.detail;
      viewport.dispatchEvent(new Event('resize'));
    });
  });
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  const headers = { Origin: origin };
  const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(r => r.json()));
  const changed = await page.request.put('/api/application/appearance', { headers, data: {
    revision: appearance.revision, settings: { ...appearance.settings, theme },
  } });
  expect(changed.ok()).toBe(true);
  const { endpoint } = await page.request.get('/__test/endpoint').then(r => r.json());
  const library = await page.request.get('/api/library').then(r => r.json());
  const connection = await page.request.post('/api/library', { headers, data: {
    revision: library.revision, kind: 'connections', data: {
      name: 'Touch test model', endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {},
    },
  } });
  expect(connection.ok()).toBe(true);
  const { id: connectionId } = await connection.json();
  const created = await page.request.post('/api/chats', { headers, data: {
    title: 'Touch test story', connectionId, promptId: 'default', targetInputTokens: 20_000,
    characterId: null, personaId: null, contextPresetId: null,
  } });
  expect(created.ok()).toBe(true);
  const { id }: { id: string } = await created.json();
  await page.evaluate(id => localStorage.setItem('roleplay-chat', id), id);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  return id;
}

const device = devices['iPhone 13'];
test.use({ userAgent: device.userAgent, viewport: device.viewport, isMobile: true, hasTouch: true, locale: 'en-US' });

for (const [theme, width] of [['light', 390], ['porcelain', 844]] as const) {
  test(`WebKit keeps the tapped draft line anchored during keyboard reflow at ${width}px`, async ({ browserApp }) => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage({ ...device, baseURL: browserApp.url, viewport: { width, height: 700 } });
      await setup(page, browserApp.url, theme);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const draft = page.getByLabel('Your next turn');
      const composer = page.locator('form.composer');
      const lines = Array.from({ length: 44 }, (_, i) =>
        `— ${i + 1} ${'lantern '.repeat(5 + i % 9).trimEnd()}`);
      await draft.fill(lines.join('\n'));
      await draft.blur();
      const geometry = (index: number | 'caret', scrollTo?: number) => draft.evaluate((node, { index, scrollTo }) => {
        const input = node as HTMLTextAreaElement;
        const text = input.parentElement!.querySelector('.composer-speech-text')!;
        const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
        let offset = index === 'caret' ? input.selectionStart : index;
        let part = walker.nextNode();
        while (part && offset >= part.textContent!.length) {
          offset -= part.textContent!.length;
          part = walker.nextNode();
        }
        if (!part) throw new Error('Expected measurable draft text');
        const range = document.createRange();
        range.setStart(part, offset);
        range.setEnd(part, offset + 1);
        const point = () => {
          const { left, top, width, height } = range.getBoundingClientRect();
          return { x: left + width * 0.25, y: top + height / 2 };
        };
        const top = input.getBoundingClientRect().top;
        if (scrollTo !== undefined) input.scrollTop += point().y - top - scrollTo;
        const { x, y } = point();
        return { x, y, localY: y - top, width: input.clientWidth, height: input.clientHeight, caret: input.selectionStart };
      }, { index, scrollTo });
      // Tap a line close to the top of an already-scrolled, wrapped draft.
      const offset = lines.slice(0, 25).join('\n').length + 9;
      // WebKit can deliver the scroll event to the speech layer after scrollTop is set.
      // Wait for the displayed line before measuring the actual tap coordinates.
      await geometry(offset, 30);
      await expect.poll(async () => Math.abs((await geometry(offset)).localY - 30)).toBeLessThan(3);
      const tap = await geometry(offset);
      expect(tap.localY).toBeLessThan(tap.height);
      await page.touchscreen.tap(tap.x, tap.y);
      await expect(draft).toBeFocused();
      const before = await geometry('caret');
      expect(Math.abs(before.localY - tap.localY)).toBeLessThan(3);
      const keyboardLoss = (loss: number) => page.evaluate(loss => {
        window.dispatchEvent(new CustomEvent('test-keyboard-loss', { detail: loss }));
      }, loss);
      await keyboardLoss(320);
      await expect(composer).toHaveAttribute('data-keyboard-visible', 'true');
      const opened = await geometry('caret');
      expect(opened.width).toBeGreaterThan(before.width);
      expect(opened.caret).toBe(before.caret);
      expect(Math.abs(opened.localY - before.localY)).toBeLessThan(3);
      await keyboardLoss(0);
      await expect(composer).not.toHaveAttribute('data-keyboard-visible', 'true');
      const closed = await geometry('caret');
      expect(closed.width).toBe(before.width);
      expect(closed.caret).toBe(before.caret);
      expect(Math.abs(closed.localY - before.localY)).toBeLessThan(3);
      await expect(draft).toBeInViewport({ ratio: 1 });

      // Keep the upper handle anchored even if the range extends below the
      // keyboard. The other endpoint must survive both changes in wrap width.
      const end = lines.slice(0, 34).join('\n').length;
      await draft.evaluate((node: HTMLTextAreaElement, { start, end }) => {
        node.setSelectionRange(start, end, 'backward');
      }, { start: before.caret, end });
      const selected = await geometry('caret');
      for (const loss of [320, 0]) {
        await keyboardLoss(loss);
        if (loss) await expect(composer).toHaveAttribute('data-keyboard-visible', 'true');
        else await expect(composer).not.toHaveAttribute('data-keyboard-visible', 'true');
        expect(Math.abs((await geometry('caret')).localY - selected.localY)).toBeLessThan(3);
        expect(await draft.evaluate((node: HTMLTextAreaElement) => [
          node.selectionStart, node.selectionEnd, node.selectionDirection,
        ])).toEqual([before.caret, end, 'backward']);
      }
    } finally { await browser.close(); }
  });
}

async function enableAutomaticGuidance(page: Page, id: string) {
  const path = `/api/chats/${id}/author-note`;
  const note = await page.request.get(path).then(response => response.json());
  const enabled = await page.request.put(path, { headers: { Origin: new URL(page.url()).origin }, data: {
    revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true },
  } });
  expect(enabled.ok()).toBe(true);
}

for (const theme of ['dark', 'light', 'midnight-black'] as const) {
  test(`keyboard-open taps submit once and preserve recovery in ${theme}`, async ({ page, browserApp }, testInfo) => {
    const id = await setup(page, browserApp.url, theme);
    const input = page.getByLabel('Your next turn');
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const commands: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url() === `${browserApp.url}/api/chats/${id}/turns`) commands.push(request.postData() ?? '');
    });
    const openKeyboard = async (draft: string) => {
      await input.fill(draft);
      await input.focus();
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-keyboard-loss', { detail: 300 })));
      await expect(page.locator('.composer')).toHaveAttribute('data-keyboard-visible', 'true');
      await expect(send).toBeEnabled();
    };
    const point = async (fraction: number) => {
      const bounds = await send.boundingBox();
      if (!bounds) throw new Error('Send must be visible');
      return { x: bounds.x + bounds.width * fraction, y: bounds.y + bounds.height * fraction };
    };
    const tap = async (fraction: number) => {
      const { x, y } = await point(fraction);
      await page.touchscreen.tap(x, y);
    };

    await openKeyboard('I open the tower door.');
    await page.screenshot({ path: testInfo.outputPath('phone-keyboard-open.png') });
    // A press alone must neither submit nor move Send before the release.
    const originalBounds = await send.boundingBox();
    const center = await point(.5);
    await page.mouse.move(center.x, center.y);
    await page.mouse.down();
    await expect(input).toBeFocused();
    expect(await send.boundingBox()).toEqual(originalBounds);
    expect(commands).toHaveLength(0);
    await page.mouse.move(20, 160);
    await page.mouse.up();
    expect(commands).toHaveLength(0);
    await expect(input).toHaveValue('I open the tower door.');

    await tap(.5);
    await expect(input).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();
    expect(commands).toHaveLength(1);
    const saved: unknown = await page.request.get(`/api/chats/${id}`).then(r => r.json());
    expect(saved).toMatchObject({ turns: [{ user: { text: 'I open the tower door.' }, complete: true }] });
    await expect.poll(async () => page.request.get('/__test/requests').then(r => r.json())).toHaveLength(1);

    // Challenge the same hit-target failure away from the center, including a failed save and explicit retry.
    await openKeyboard('I wait by the lantern.');
    await page.route(`**/api/chats/${id}/turns`, route => route.fulfill({ status: 503, json: { message: 'Synthetic send failure.' } }));
    await tap(.7);
    await expect(page.getByRole('alert')).toContainText('Synthetic send failure.');
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss' }).click();
    await expect(send).toBeEnabled();
    await expect(input).toHaveValue('I wait by the lantern.');
    await page.screenshot({ path: testInfo.outputPath('phone-send-failed.png') });
    expect(commands).toHaveLength(2);
    await expect.poll(async () => page.request.get('/__test/requests').then(r => r.json())).toHaveLength(1);
    await page.unroute(`**/api/chats/${id}/turns`);
    await page.request.post('/__test/mode', { data: { mode: 'hold' } });
    await openKeyboard('I wait by the lantern.');
    await tap(.7);
    await expect(input).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
    await expect(input).toBeEditable();
    await input.fill('Keep the next draft.');
    await input.focus();
    await expect(send).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath('phone-send-blocked.png') });
    await tap(.5);
    expect(commands).toHaveLength(3);
    await expect(input).toHaveValue('Keep the next draft.');
    await expect.poll(async () => page.request.get('/__test/requests').then(r => r.json())).toHaveLength(2);
    await page.request.post('/__test/finish');
    await expect(page.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();

    // Explicit keyboard focus and native button activation remain available.
    await page.request.post('/__test/mode', { data: { mode: 'normal' } });
    // Tab stays in place. Space activates the explicitly focused Send button.
    await input.press('Tab');
    await expect(input).toBeFocused();
    await send.focus();
    await expect(send).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('phone-keyboard-focused-send.png') });
    await send.press('Space');
    await expect(input).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Regenerate…', exact: true })).toBeEnabled();
    expect(commands).toHaveLength(4);
    const final: unknown = await page.request.get(`/api/chats/${id}`).then(r => r.json());
    expect(final).toMatchObject({ turns: [
      { user: { text: 'I open the tower door.' }, complete: true },
      { user: { text: 'I wait by the lantern.' }, complete: true },
      { user: { text: 'Keep the next draft.' }, complete: true },
    ] });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-keyboard-loss', { detail: 0 })));
    await page.setViewportSize({ width: 1100, height: 900 });
    await input.fill('Unsent wide-screen draft.');
    await expect(send).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('wide-composer.png') });
  });
}

test('opens composer actions above the keyboard while editing a multiline draft', async ({ page, browserApp }) => {
  await setup(page, browserApp.url, 'porcelain');
  const input = page.getByLabel('Your next turn');
  const more = page.getByRole('button', { name: 'Composer actions' });
  const action = page.getByRole('menuitem', { name: 'Impersonate' });
  const draft = 'I listen for the last note.\nThen I turn back to the stage.';
  await input.fill(draft);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-keyboard-loss', { detail: 300 })));
  await more.tap();
  await expect(action).toBeVisible();
  await expect(input).toBeFocused();
  const expectAnchored = async () => {
    const menu = page.getByRole('menu', { name: 'Composer actions' });
    await expect(menu).toBeVisible();
    const popup = (await menu.boundingBox())!;
    const trigger = (await more.boundingBox())!;
    expect(popup.x).toBeCloseTo(trigger.x);
    expect(trigger.y - (popup.y + popup.height)).toBeCloseTo(6);
  };
  await expectAnchored();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-keyboard-pan', { detail: 180 })));
  await expectAnchored();
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(action).toBeHidden();
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(input).not.toBeFocused();
  await expect(input).toHaveValue(draft);
  await input.tap();
  await more.tap();
  await action.tap();
  await expect(page.getByRole('region', { name: 'Suggested turn' })).toBeVisible();
  await expect(input).toHaveValue(draft);
});

test('centers the More icon and matches the field curvature in the iOS pressed state in every theme', async ({ page, browserApp }, info) => {
  await setup(page, browserApp.url, 'porcelain');
  const input = page.getByLabel('Your next turn');
  const more = page.getByRole('button', { name: 'Composer actions' });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(page.locator('.composer-ios')).toBeVisible();
  for (const theme of ['porcelain', 'dark', 'light', 'midnight-black'] as const) {
    const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const response = await page.request.put('/api/application/appearance', {
      headers: { Origin: browserApp.url }, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } },
    });
    expect(response.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await input.fill('I open the tower door.\nI call to see who is there.');
    await expect(more).toBeEnabled();
    await expect(send).toBeEnabled();
    await expect(send).toHaveCSS('border-radius', '50%');
    await expect(more).toHaveCSS('border-radius', '50%');
    const button = (await more.boundingBox())!;
    const radius = await page.locator('.composer-field').evaluate(field => parseFloat(getComputedStyle(field).borderBottomLeftRadius));
    expect([button.width, button.height]).toEqual([2 * radius, 2 * radius]);
    await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
    await page.mouse.down();
    try {
      await expect(more).toHaveCSS('border-radius', '50%');
      const icon = (await more.locator('svg').boundingBox())!;
      expect(icon.x + icon.width / 2).toBeCloseTo(button.x + button.width / 2, 0);
      expect(icon.y + icon.height / 2).toBeCloseTo(button.y + button.height / 2, 0);
      await page.screenshot({ path: info.outputPath(`composer-more-pressed-${theme}.png`) });
    } finally {
      await page.mouse.up();
    }
    const impersonate = page.getByRole('menuitem', { name: 'Impersonate' });
    await expect(impersonate).toBeVisible();
    await page.screenshot({ path: info.outputPath(`composer-more-open-${theme}.png`) });
    await impersonate.press('Escape');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
  }
});

test('WebKit turn editing keeps long edits and both tap targets above the keyboard', async ({ browserApp }) => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...device, baseURL: browserApp.url });
    const id = await setup(page, browserApp.url, 'porcelain');
    const text = 'The lantern lights the path.\n'.repeat(100).trimEnd();
    const { revision } = await page.request.get(`/api/chats/${id}`).then(response => response.json());
    const seeded = await page.request.put(`/api/__test/transcripts/${id}`, { headers: { Origin: browserApp.url }, data: {
      revision, turns: [{ user: 'I lift the lantern.', assistant: text, complete: true }],
    } });
    expect(seeded.ok()).toBe(true);
    await enableAutomaticGuidance(page, id);
    const draft = page.getByLabel('Your next turn');
    const draftText = 'I follow the path.\n'.repeat(24);
    await draft.fill(draftText);
    const composerNode = await draft.elementHandle();
    await draft.evaluate(node => (node as HTMLTextAreaElement).blur());
    const keyboardLoss = (loss: number) => page.evaluate(loss => {
      window.dispatchEvent(new CustomEvent('test-keyboard-loss', { detail: loss }));
    }, loss);
    const composer = page.locator('form.composer');
    const expectAtKeyboard = async () => {
      await expect.poll(() => composer.evaluate(node =>
        Math.abs(node.getBoundingClientRect().bottom - window.visualViewport!.height))).toBeLessThan(1);
    };
    const openKeyboard = async () => {
      const openLoss = await page.evaluate(() => innerHeight - 360);
      for (const loss of [150, openLoss]) {
        await keyboardLoss(loss);
        await expectAtKeyboard();
      }
    };
    const dismissKeyboard = async () => {
      for (const loss of [180, 90, 30]) {
        await keyboardLoss(loss);
        await expectAtKeyboard();
      }
      await keyboardLoss(0);
      await expect(composer).not.toHaveAttribute('data-keyboard-visible', 'true');
    };
    const bottomGap = () => page.locator('.transcript').evaluate(node =>
      node.scrollHeight - node.clientHeight - node.scrollTop);
    await expect.poll(bottomGap).toBeLessThan(2);
    const edit = page.getByRole('button', { name: 'Edit response', exact: true });
    const field = page.getByLabel('Edit assistant text');
    const save = page.getByRole('button', { name: 'Save edit', exact: true });
    const cancel = page.getByRole('button', { name: 'Cancel edit', exact: true });
    const skip = page.getByRole('button', { name: 'Skip this time', exact: true });
    const update = page.getByRole('button', { name: 'Update on save', exact: true });
    for (const [action, width] of [[cancel, device.viewport.width], [save, 320]] as const) {
      await page.setViewportSize({ ...device.viewport, width });
      await edit.tap();
      await expect(field).toBeFocused();
      expect(await field.evaluate((node, initial) => node === initial, composerNode)).toBe(true);
      await expect(field).toHaveValue(text);
      await expect.poll(bottomGap).toBeLessThan(2);
      await openKeyboard();
      // iOS can dismiss the keyboard without blurring the editor.
      await dismissKeyboard();
      await expect(field).toBeFocused();
      await field.tap();
      await openKeyboard();
      await page.locator('.transcript').evaluate(node => { node.scrollTop -= 800; });
      await page.getByRole('button', { name: 'Latest turn', exact: true }).tap();
      await expect.poll(bottomGap).toBeLessThan(2);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(text);
      const linkBounds = await skip.boundingBox();
      if (!linkBounds) throw new Error('The guidance link must be visible');
      await page.touchscreen.tap(linkBounds.x + linkBounds.width / 2, linkBounds.y + linkBounds.height + 4);
      await expect(update).toBeVisible();
      await expect(field).toBeFocused();
      await expect.poll(bottomGap).toBeLessThan(2);
      await expect.poll(() => field.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
      const more = page.getByRole('button', { name: 'Composer actions' });
      await more.tap();
      const impersonate = page.getByRole('menuitem', { name: 'Impersonate' });
      await expect(impersonate).toBeVisible();
      await expect(impersonate).toBeDisabled();
      await expect(field).toBeFocused();
      await field.press('Escape');
      await expect(impersonate).toBeHidden();
      await expect(field).toHaveValue(text);
      for (const button of [more, cancel, save, update]) {
        const box = await button.boundingBox();
        if (!box) throw new Error('Edit action must be visible');
        expect(box.y).toBeGreaterThan(0);
        expect(box.y + box.height).toBeLessThanOrEqual(360);
      }
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
      await expect.poll(bottomGap).toBeLessThan(2);
      await field.fill('The keeper waves.');
      await expect.poll(bottomGap).toBeLessThan(2);
      await action.tap();
      await expect(draft).toHaveValue(draftText);
      expect(await draft.evaluate((node, initial) => node === initial, composerNode)).toBe(true);
      await expect(draft).not.toBeFocused();
      await expectAtKeyboard();
      await dismissKeyboard();
      await expect.poll(bottomGap).toBeLessThan(2);
    }
    await expect(page.getByRole('article').getByText('The keeper waves.')).toBeVisible();
    expect(await page.request.get('/__test/requests').then(response => response.json())).toHaveLength(0);
  } finally { await browser.close(); }
});

test('a persistent application warning leaves Send above a short landscape keyboard', async ({ page, browserApp }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await setup(page, browserApp.url, 'dark');
  await page.route('**/api/application/appearance', route => route.fulfill({ status: 503, json: { message: 'Unavailable' } }));
  await page.reload();
  const review = page.getByRole('button', { name: 'Application warnings' });
  await expect(review).toBeVisible();
  const draft = page.getByLabel('Your next turn');
  await draft.fill('I step onto the deck.');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-keyboard-loss', { detail: innerHeight - 160 })));
  await expect(page.locator('.composer')).toHaveAttribute('data-keyboard-visible', 'true');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  expect(await send.evaluate(button => button.getBoundingClientRect().bottom)).toBeLessThanOrEqual(160);
  await send.tap({ trial: true });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('test-keyboard-loss', { detail: 0 })));
  await review.tap();
  await expect(page.getByRole('dialog', { name: 'Warning' })).toBeVisible();
  await expect(draft).toHaveValue('I step onto the deck.');
});

test('WebKit keeps a visible draft line and tappable edit controls above a short landscape keyboard', async ({ browserApp }) => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...device, baseURL: browserApp.url, viewport: { width: 844, height: 390 } });
    const id = await setup(page, browserApp.url, 'porcelain');
    const { revision } = await page.request.get('/api/chats/' + id).then(response => response.json());
    const seeded = await page.request.put('/api/__test/transcripts/' + id, { headers: { Origin: browserApp.url },
      data: { revision, turns: [{ user: 'I wait.', assistant: 'The keeper waves.', complete: true }] } });
    expect(seeded.ok()).toBe(true);
    await enableAutomaticGuidance(page, id);
    const draft = page.getByLabel('Your next turn');
    const text = 'The first paragraph.\n\nThe last paragraph.';
    await draft.fill(text);
    const resizeKeyboard = (height: number) => page.evaluate(height => {
      window.dispatchEvent(new CustomEvent('test-keyboard-loss', { detail: innerHeight - height }));
    }, height);
    for (const width of [320, 667, 844]) {
      await page.setViewportSize({ width, height: 390 });
      await draft.focus();
      await resizeKeyboard(160);
      await expect(page.locator('.composer')).toHaveAttribute('data-keyboard-visible', 'true');
      await expect.poll(() => draft.evaluate(node => node.clientHeight >= parseFloat(getComputedStyle(node).lineHeight) + 8)).toBe(true);
      await resizeKeyboard(390);
      await expect(page.locator('.composer')).not.toHaveAttribute('data-keyboard-visible', 'true');
      await page.getByRole('button', { name: 'Edit response', exact: true }).tap();
      const editor = page.getByLabel('Edit assistant text');
      await editor.fill('The keeper waves again.');
      await resizeKeyboard(160);
      const cancel = page.getByRole('button', { name: 'Cancel edit', exact: true });
      const save = page.getByRole('button', { name: 'Save edit', exact: true });
      const skip = page.getByRole('button', { name: 'Skip this time', exact: true });
      for (const control of [editor, cancel, save, skip]) {
        await expect.poll(() => control.evaluate(node => {
          const box = node.getBoundingClientRect();
          return box.height > 0 && box.top >= 0 && box.bottom <= window.visualViewport!.height;
        })).toBe(true);
      }
      await skip.tap();
      await expect(page.getByRole('button', { name: 'Update on save', exact: true })).toBeVisible();
      await (width === 844 ? save : cancel).tap();
      await expect(draft).toHaveValue(text);
      await resizeKeyboard(390);
    }
    await expect(page.getByRole('article').getByText('The keeper waves again.', { exact: true })).toBeVisible();
  } finally { await browser.close(); }
});
