import { navigateWorkspace } from './workspace-navigation';
import { dismissWarning } from './warning-dialog';
import { selectLibraryCategory } from './library-card-helpers';
import { openChatTool } from './chat-tools';
import { test, expect, devices, type Page } from '@playwright/test';
import type { LibrarySnapshot } from '../../src/shared/library';
import { appearanceStatusSchema } from '../../src/shared/appearance';

async function setup(page: Page) {
  const session = await page.request.get('/api/session').then(response => response.json());
  const { endpoint } = await page.request.get('/__test/endpoint').then(response => response.json());
  await page.request.post('/__test/mode', { data: { mode: 'normal' } });
  await page.goto('/');
  await page.getByLabel('Owner password').fill('browser-synthetic-password');
  await page.getByRole('button', { name: session.setupRequired ? 'Create owner account' : 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Workspace', exact: true })).toBeVisible();
  const library = await page.request.get('/api/library').then(response => response.json() as Promise<LibrarySnapshot>);
  const response = await page.request.post('/api/library', { headers: { Origin: 'http://127.0.0.1:4173' }, data: {
    revision: library.revision, kind: 'connections', data: { name: 'Draft model', endpoint, model: 'synthetic-roleplay', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} },
  } });
  expect(response.ok()).toBe(true);
  const { id: connectionId } = await response.json();
  const ids: string[] = [];
  for (const title of ['Draft story A', 'Draft story B']) {
    const created = await page.request.post('/api/chats', { headers: { Origin: 'http://127.0.0.1:4173' }, data: {
      title: `${title} ${test.info().testId}`, targetInputTokens: 20_000, connectionId, promptId: 'default', characterId: null, personaId: null, contextPresetId: null,
    } });
    expect(created.ok()).toBe(true);
    ids.push((await created.json()).id);
  }
  await open(page, 'Draft story A');
  return ids;
}
async function open(page: Page, title: string) {
  await navigateWorkspace(page, 'Libraries');
  await selectLibraryCategory(page, 'Chats');
  await page.getByRole('article').filter({ has: page.getByRole('heading', { name: `${title} ${test.info().testId}`, exact: true }) }).last().click();
  await expect(page.getByLabel('Your next turn')).toBeVisible();
}

for (const platform of ['iPhone', 'iPad desktop mode', 'Android'] as const) test.describe(platform, () => {
  const device = platform === 'iPhone' ? devices['iPhone 13']
    : platform === 'Android' ? devices['Pixel 7']
      : { ...devices['Desktop Safari'], viewport: { width: 1024, height: 1366 } };
  test.use({ userAgent: device.userAgent, viewport: device.viewport,
    isMobile: device.isMobile, hasTouch: device.hasTouch, deviceScaleFactor: device.deviceScaleFactor });

  test('composer shape, expansion and sending', async ({ page }) => {
    if (platform === 'iPad desktop mode') {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
        Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
      });
    }
    await setup(page);
    const composer = page.getByLabel('Your next turn');
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const surface = page.locator('.composer-surface');
    const more = page.getByRole('button', { name: 'Composer actions' });
    const initialHeight = await composer.evaluate(field => field.getBoundingClientRect().height);
    const compact = (await surface.boundingBox())!;
    const compactInput = (await composer.boundingBox())!;
    expect(compact.height).toBeLessThan(60);
    const compactMore = (await more.boundingBox())!;
    expect(compactMore.height).toBe((await page.locator('.composer-field').boundingBox())!.height);
    expect(compactInput.x).toBeGreaterThanOrEqual(compactMore.x + compactMore.width);
    expect(compactInput.x + compactInput.width).toBeLessThanOrEqual((await send.boundingBox())!.x);
    const expectPhoneInsets = async () => {
      if (platform !== 'iPhone') return;
      const inputBounds = await composer.boundingBox();
      const sendBounds = await send.boundingBox();
      const viewport = page.viewportSize();
      if (!inputBounds || !sendBounds || !viewport) throw new Error('Phone composer must be visible');
      expect(inputBounds.x).toBeGreaterThanOrEqual(26);
      expect(viewport.width - sendBounds.x - sendBounds.width).toBeGreaterThanOrEqual(26);
      expect(viewport.height - sendBounds.y - sendBounds.height).toBeGreaterThanOrEqual(28);
    };
    await expectPhoneInsets();
    await page.screenshot({ path: `test-results/composer-${platform.replaceAll(' ', '-')}-compact.png`, fullPage: true });
    await composer.fill('Mira waits by the lantern.\nLeon returns the key.\nThey open the door.');
    await expect.poll(() => composer.evaluate(field => field.getBoundingClientRect().height)).toBeGreaterThan(initialHeight);
    await expect.poll(() => composer.evaluate(field => field.scrollHeight <= field.clientHeight + 1)).toBe(true);
    const inputBounds = await composer.boundingBox();
    const sendBounds = await send.boundingBox();
    if (!inputBounds || !sendBounds) throw new Error('Composer controls must be visible');
    expect(sendBounds.width).toBe(44);
    expect(sendBounds.height).toBe(44);
    const fieldBounds = (await page.locator('.composer-field').boundingBox())!;
    const moreBounds = (await more.boundingBox())!;
    expect(moreBounds.x + moreBounds.width).toBeLessThan(fieldBounds.x);
    expect(moreBounds.y + moreBounds.height).toBeCloseTo(fieldBounds.y + fieldBounds.height);
    expect(sendBounds.x).toBeGreaterThanOrEqual(inputBounds.x + inputBounds.width);
    expect(sendBounds.y + sendBounds.height).toBeCloseTo(inputBounds.y + inputBounds.height);
    expect(fieldBounds.height - inputBounds.height).toBeLessThan(16);
    await expectPhoneInsets();
    await page.screenshot({ path: `test-results/composer-${platform.replaceAll(' ', '-')}.png`, fullPage: true });
    await send.click();
    await expect(composer).toHaveValue('');
    await expect.poll(() => composer.evaluate(field => field.getBoundingClientRect().height)).toBe(initialHeight);
  });

  if (platform !== 'iPad desktop mode') test('keyboard spacing follows viewport loss and restores after dismissal', async ({ page }) => {
    // Chromium emulation cannot open the iOS keyboard. Drive its viewport
    // signals explicitly, exercising the real hook and composer rendering.
    await page.addInitScript(() => {
      const viewport = window.visualViewport;
      if (!viewport) throw new Error('Visual viewport is required for this test');
      let loss = 0;
      let scale = 1;
      let top = 0;
      Object.defineProperty(viewport, 'offsetTop', { get: () => top });
      Object.defineProperty(viewport, 'pageTop', { get: () => window.scrollY + top });
      window.addEventListener('test-keyboard-pan', event => {
        if (!(event instanceof CustomEvent)) return;
        top = event.detail;
        viewport.dispatchEvent(new Event('scroll'));
      });
      Object.defineProperty(viewport, 'height', { get: () => window.innerHeight - loss });
      Object.defineProperty(viewport, 'scale', { get: () => scale });
      window.addEventListener('test-keyboard-viewport', event => {
        if (!(event instanceof CustomEvent)) return;
        loss = event.detail.loss;
        scale = event.detail.scale;
        viewport.dispatchEvent(new Event('resize'));
      });
    });
    await setup(page);
    const input = page.getByLabel('Your next turn');
    const panel = page.locator('form.composer');
    const normalBottom = platform === 'iPhone' ? '28px' : '14px';
    const viewport = (loss: number, scale = 1) => page.evaluate(({ loss, scale }) => {
      window.dispatchEvent(new CustomEvent('test-keyboard-viewport', { detail: { loss, scale } }));
    }, { loss, scale });

    await viewport(300);
    await expect(panel).toHaveCSS('padding-bottom', normalBottom);
    await viewport(0);
    await input.focus();
    await expect(panel).toHaveCSS('padding-bottom', normalBottom);
    await viewport(60); // Browser chrome is not a keyboard.
    await expect(panel).toHaveCSS('padding-bottom', normalBottom);
    await viewport(300, 2); // Pinch zoom must not masquerade as a keyboard.
    await expect(panel).toHaveCSS('padding-bottom', normalBottom);
    await viewport(300);
    await expect(panel).toHaveCSS('padding-bottom', platform === 'iPhone' ? '8px' : normalBottom);
    await expect(panel).toHaveCSS('padding-left', '16px');
    // Safari can pan to the focused field after the resize event, including
    // when dismissing the keyboard while the textarea still has focus.
    const pan = (top: number) => page.evaluate(top => {
      window.dispatchEvent(new CustomEvent('test-keyboard-pan', { detail: top }));
    }, top);
    const expectAtKeyboard = async () => {
      await expect.poll(() => panel.evaluate(form => {
        const viewport = window.visualViewport!;
        return Math.abs(form.getBoundingClientRect().bottom - viewport.offsetTop - viewport.height);
      })).toBeLessThan(1);
    };
    await pan(252);
    await expectAtKeyboard();
    const draft = 'Mira waits.\nLeon opens the door.\nThe story continues.';
    await input.fill(draft);
    await expect.poll(() => input.evaluate(field => field.scrollHeight <= field.clientHeight + 1)).toBe(true);
    await pan(128);
    await expectAtKeyboard();
    await page.screenshot({ path: `test-results/composer-${platform}-keyboard-signals.png`, fullPage: true });
    await pan(0);
    await expectAtKeyboard();
    await input.fill('Mira listens.\n'.repeat(24));
    await viewport(0);
    const normalHeight = (await input.boundingBox())!.height;
    await viewport(await page.evaluate(() => innerHeight - 510));
    await expect.poll(async () => (await input.boundingBox())!.height).toBeGreaterThanOrEqual(12 * 22 + 8);
    // A shorter keyboard viewport still leaves space to read the scene.
    await viewport(await page.evaluate(() => innerHeight - 360));
    await expect.poll(async () => (await input.boundingBox())!.height).toBeLessThan(normalHeight);
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const target = (await send.boundingBox())!;
    expect(target.y + target.height).toBeLessThanOrEqual(360);
    expect((await input.boundingBox())!.height).toBeGreaterThanOrEqual(8 * 22 + 8);
    const transcriptTop = (await page.locator('.transcript').boundingBox())!.y;
    expect((await panel.boundingBox())!.y - transcriptTop).toBeGreaterThan(80);
    await expect(input).toBeFocused();
    await viewport(0);
    await expect.poll(async () => (await input.boundingBox())!.height).toBe(normalHeight);
    await input.fill(draft);

    await viewport(0); // iOS can dismiss its keyboard without blurring the field.
    await expect(input).toBeFocused();
    await expect(panel).toHaveCSS('padding-bottom', normalBottom);
    await expect(panel).toHaveCSS('padding-left', platform === 'iPhone' ? '26px' : '16px');
    await viewport(300);
    const navigation = page.getByRole('button', { name: 'Workspace', exact: true });
    await navigation.tap();
    await expectAtKeyboard();
    await expect(input).toHaveValue(draft);
    await viewport(0);
    await expect(panel).toHaveCSS('padding-bottom', normalBottom);
    await expect(navigation).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).tap();
    await navigateWorkspace(page, 'Story');
    await expect(input).toHaveValue(draft);
    await input.focus();
    await expect(panel).toHaveCSS('padding-bottom', normalBottom);
  });
  if (platform === 'iPhone') test('touch gestures stay within intended scroll areas and retain native controls', async ({ page }) => {
    await setup(page);
    await page.getByLabel('Your next turn').fill('Long draft line.\n'.repeat(60));
    const result = await page.evaluate(() => {
      const field = document.querySelector('textarea#turn-input');
      const panel = document.querySelector('.composer');
      if (!(field instanceof HTMLTextAreaElement) || !(panel instanceof HTMLElement)) throw new Error('Missing composer');
      // Synthetic events verify the real non-passive listener's decisions;
      // they do not emulate Safari's native viewport panning.
      const gesture = (target: Element, dx: number, dy: number, touches = 1) => {
        const points = (x: number, y: number) => Array.from({ length: touches }, (_, identifier) => new Touch({ identifier, target, clientX: x + identifier * 20, clientY: y }));
        target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: points(100, 150) }));
        const move = new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: points(100 + dx, 150 + dy) });
        target.dispatchEvent(move);
        target.dispatchEvent(new TouchEvent('touchend', { bubbles: true }));
        return move.defaultPrevented;
      };
      field.setSelectionRange(0, 0);
      field.scrollTop = 50;
      const inside = gesture(field, 0, -25);
      field.scrollTop = 0;
      const top = gesture(field, 0, 25);
      field.scrollTop = field.scrollHeight;
      const bottom = gesture(field, 0, -25);
      field.setSelectionRange(0, 35);
      const selection = gesture(field, 0, -25);
      // The native handle can extend into the padding surrounding the textarea.
      const edge = field.closest('.composer-field')!;
      const handle = gesture(edge, 0, -25);
      field.setSelectionRange(0, 0);
      const padding = gesture(edge, 0, -25);
      const staticControl = gesture(panel, 0, -25);
      const pinch = gesture(panel, 0, -25, 2);
      const range = document.createElement('input');
      range.type = 'range';
      panel.append(range);
      const slider = gesture(range, 25, 0);
      range.remove();
      const scroller = document.createElement('div');
      scroller.style.cssText = 'width:80px;height:20px;overflow:auto;direction:rtl';
      const child = document.createElement('div');
      child.style.cssText = 'width:300px;height:20px';
      scroller.append(child);
      panel.append(scroller);
      scroller.scrollLeft = -50;
      const horizontal = gesture(scroller, 25, 0);
      scroller.remove();
      return { inside, top, bottom, selection, handle, padding, staticControl, pinch, slider, horizontal };
    });
    expect(result).toEqual({ inside: false, top: false, bottom: false, selection: false, handle: false,
      padding: true, staticControl: true, pinch: false, slider: false, horizontal: false });
    // Exercise a real Chromium touch scroll as well as cancellation decisions.
    const port = page.getByLabel('Your next turn');
    const transcript = page.locator('.transcript');
    const initialTranscriptTop = await transcript.evaluate(node => node.scrollTop);
    const bounds = await port.boundingBox();
    if (!bounds) throw new Error('Composer must be visible');
    const session = await page.context().newCDPSession(page);
    try {
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
      const swipe = async (dy: number) => {
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let step = 1; step <= 6; step++) await session.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x, y: y + step * dy }],
        });
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      for (const edge of ['top', 'bottom'] as const) {
        const resting = await port.evaluate((node, edge) => {
          node.scrollTop = edge === 'top' ? 0 : node.scrollHeight;
          return node.scrollTop;
        }, edge);
        await swipe(edge === 'top' ? 12 : -12);
        await expect.poll(() => port.evaluate(node => node.scrollTop)).toBe(resting);
        expect(await transcript.evaluate(node => node.scrollTop)).toBe(initialTranscriptTop);
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      }
      await port.evaluate(node => { node.scrollTop = 0; });
      await swipe(-12);
      await expect.poll(() => port.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    } finally { await session.detach(); }
  });
  if (platform === 'iPhone') test('transcript boundary gestures remain native while the outer frame stays still', async ({ page }, testInfo) => {
    const [chatId] = await setup(page);
    const transcript = page.locator('.transcript');
    const boundaries = () => transcript.evaluate(node => {
      const target = node.querySelector('.prose') ?? node.firstElementChild ?? node;
      const gesture = (element: Element, dx: number, dy: number) => {
        const touch = (x: number, y: number) => [new Touch({ identifier: 0, target: element, clientX: x, clientY: y })];
        element.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: touch(100, 150) }));
        const move = new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: touch(100 + dx, 150 + dy) });
        element.dispatchEvent(move);
        element.dispatchEvent(new TouchEvent('touchend', { bubbles: true }));
        return move.defaultPrevented;
      };
      node.scrollTop = 0;
      const top = gesture(target, 0, 25);
      node.scrollTop = node.scrollHeight;
      const bottom = gesture(target, 0, -25);
      const horizontal = gesture(target, 25, 0);
      // A contained editor inside the transcript still owns its boundaries.
      const editor = document.createElement('textarea');
      editor.style.cssText = 'height:44px;min-height:0;overflow:auto;overscroll-behavior:contain';
      editor.value = 'Nested editor line.\n'.repeat(40);
      node.append(editor);
      editor.setSelectionRange(0, 0);
      editor.scrollTop = 0;
      const editorTop = gesture(editor, 0, 25);
      editor.scrollTop = editor.scrollHeight;
      const editorBottom = gesture(editor, 0, -25);
      editor.value = '';
      editor.style.height = '88px';
      if (editor.scrollHeight > editor.clientHeight + 1) throw new Error('Short editor must not overflow');
      const shortEditorTop = gesture(editor, 0, 25);
      const shortEditorBottom = gesture(editor, 0, -25);
      editor.remove();
      return { top, bottom, horizontal, editorTop, editorBottom, shortEditorTop, shortEditorBottom };
    });
    const expected = { top: false, bottom: false, horizontal: true, editorTop: true, editorBottom: true, shortEditorTop: true, shortEditorBottom: true };
    await expect.poll(() => transcript.evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
    expect(await boundaries()).toEqual(expected);

    const imported = await page.request.put(`/api/__test/transcripts/${chatId}`, {
      headers: { Origin: 'http://127.0.0.1:4173' }, data: { revision: 0, turns: [
        { user: 'Mira enters the archive.', assistant: 'Leon watches the lantern.\n\n'.repeat(100), complete: true },
      ] },
    });
    expect(imported.ok(), await imported.text()).toBe(true);
    await page.reload();
    await expect.poll(() => transcript.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(100);
    expect(await boundaries()).toEqual(expected);

    const originalAppearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const session = await page.context().newCDPSession(page);
    try {
      const swipe = async (fromTop: boolean, edge: 'top' | 'bottom' = 'top') => {
        const bounds = await transcript.boundingBox();
        if (!bounds) throw new Error('Transcript must be visible');
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        // Touch down stops the previous swipe's momentum. Let resize observers
        // settle before placing this gesture at its intended boundary.
        await transcript.evaluate((node, edge) => new Promise<void>(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(() => {
            node.scrollTop = edge === 'top' ? 0 : node.scrollHeight;
            resolve();
          }));
        }), edge);
        await expect.poll(() => transcript.evaluate((node, edge) => edge === 'top'
          ? node.scrollTop : node.scrollHeight - node.clientHeight - node.scrollTop, edge)).toBe(0);
        for (let step = 1; step <= 6; step++) {
          await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (fromTop ? 1 : -1) * step * 12 }] });
        }
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      const outerPosition = () => page.evaluate(() => ({
        x: window.scrollX, y: window.scrollY,
        viewportX: window.visualViewport?.offsetLeft, viewportY: window.visualViewport?.offsetTop,
        header: document.querySelector('header')?.getBoundingClientRect().top,
      }));
      const initial = await outerPosition();
      for (const theme of ['dark', 'light', 'midnight-black'] as const) {
        const appearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
        const saved = await page.request.put('/api/application/appearance', {
          headers: { Origin: 'http://127.0.0.1:4173' }, data: { revision: appearance.revision, settings: { ...appearance.settings, theme } },
        });
        expect(saved.ok()).toBe(true);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await swipe(true);
          await expect.poll(outerPosition).toEqual(initial);
          await expect.poll(() => transcript.evaluate(node => node.scrollTop)).toBe(0);
          await swipe(false);
          await expect.poll(() => transcript.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
          await swipe(false, 'bottom');
          await expect.poll(outerPosition).toEqual(initial);
          await page.screenshot({ path: testInfo.outputPath(`${theme}-transcript-${width}.png`) });
        }
      }
    } finally {
      await session.detach();
      const current = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
      const restored = await page.request.put('/api/application/appearance', {
        headers: { Origin: 'http://127.0.0.1:4173' }, data: { revision: current.revision, settings: originalAppearance.settings },
      });
      expect(restored.ok()).toBe(true);
    }
  });
});

test('a wrapping placeholder keeps the composer at one line on a narrow screen', async ({ page }) => {
  await setup(page);
  await page.setViewportSize({ width: 320, height: 712 });
  const composer = page.getByLabel('Your next turn');
  const height = () => composer.evaluate(field => field.getBoundingClientRect().height);
  await composer.fill('A');
  const line = await height();
  await composer.fill('Mira returns.\nThe tide has turned.');
  await expect.poll(height).toBeGreaterThan(line);
  await composer.clear();
  await expect.poll(height).toBe(line);
  await composer.evaluate((field: HTMLTextAreaElement) => { field.placeholder = 'What happens next? '.repeat(5); });
  await expect.poll(height).toBe(line);
  await composer.press('A');
  await expect.poll(height).toBe(line);
});

for (const width of [1440, 390]) test(`composer fits its content at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await setup(page);
  const composer = page.getByLabel('Your next turn');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const height = () => composer.evaluate(field => field.getBoundingClientRect().height);
  const fits = () => composer.evaluate(field => field.scrollHeight <= field.clientHeight + 1);
  const minimum = await height();
  const expectSendLayout = async (viewportWidth: number, expanded: boolean) => {
    await expect.poll(async () => {
      const inputBounds = await composer.boundingBox();
      const sendBounds = await send.boundingBox();
      if (!inputBounds || !sendBounds) return false;
      const verticalDifference = expanded
        ? sendBounds.y + sendBounds.height - inputBounds.y - inputBounds.height
        : sendBounds.y + sendBounds.height / 2 - inputBounds.y - inputBounds.height / 2;
      return Math.abs(verticalDifference) < 1 && sendBounds.x >= inputBounds.x + inputBounds.width
        && sendBounds.x + sendBounds.width <= viewportWidth;
    }).toBe(true);
    await expect(send).toHaveText('');
    await expect(send).toHaveAttribute('title', /^Send \(Ctrl(?: \/ ⌘)? \+ Enter\)$/);
    await expect.poll(() => send.evaluate(button => {
      const bounds = button.getBoundingClientRect();
      return bounds.width === bounds.height;
    })).toBe(true);
  };
  await expect.poll(height).toBe(minimum);
  await expectSendLayout(width, false);

  // Exercise the first soft wrap and its reversal without inserting a newline.
  const lastCompactWord = await composer.evaluate(field => {
    if (!(field instanceof HTMLTextAreaElement)) throw new Error('Missing composer textarea');
    const original = field.value;
    const compactHeight = field.clientHeight;
    try {
      // Probe the browser's textarea layout without dispatching input or resizing it.
      for (let length = 1; length <= field.clientWidth; length++) {
        field.value = 'W'.repeat(length);
        if (field.scrollHeight > compactHeight) return 'W'.repeat(length - 1);
      }
      throw new Error('The textarea did not soft-wrap');
    } finally {
      field.value = original;
    }
  });
  await composer.fill(lastCompactWord);
  await expectSendLayout(width, false);
  await composer.press('End');
  await composer.press('W');
  await expect(composer).toHaveValue(lastCompactWord + 'W');
  await expect.poll(height).toBeGreaterThan(minimum);
  await expectSendLayout(width, true);
  await expect(composer).toBeFocused();
  expect(await composer.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(lastCompactWord.length + 1);
  await composer.press('Backspace');
  await expectSendLayout(width, false);
  await expect(composer).toHaveValue(lastCompactWord);
  await composer.clear();
  await composer.pressSequentially('Mira waits.');
  await composer.press('Enter');
  await composer.pressSequentially('Leon returns the key.');
  await expect.poll(height).toBeGreaterThan(minimum);
  await expect.poll(fits).toBe(true);
  await expectSendLayout(width, true);
  const multilineHeight = await height();
  await page.reload();
  await expect(composer).toHaveValue('Mira waits.\nLeon returns the key.');
  await expect.poll(height).toBe(multilineHeight);
  await composer.fill('');
  await expect.poll(height).toBe(minimum);

  // Reflow a paragraph on both layouts without losing any lines below the fold.
  await composer.fill('Mira watches the lantern. '.repeat(10));
  await expect.poll(fits).toBe(true);
  const originalHeight = await height();
  await page.setViewportSize({ width: width === 1440 ? 390 : 1440, height: 900 });
  await expect.poll(async () => width === 1440 ? (await height()) > originalHeight : (await height()) < originalHeight).toBe(true);
  await expect.poll(fits).toBe(true);
  await expectSendLayout(width === 1440 ? 390 : 1440, true);
  await page.setViewportSize({ width, height: 900 });
  await expect.poll(height).toBe(originalHeight);

  await composer.fill('A long draft line.\n'.repeat(60));
  await expect.poll(height).toBe(minimum + 13 * 22);
  await expect.poll(fits).toBe(false);
  await expectSendLayout(width, true);
  await composer.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, 0));
  await composer.press(await page.evaluate(() => navigator.platform.includes('Mac')) ? 'Meta+ArrowDown' : 'Control+End');
  await expect.poll(() => composer.evaluate(field => field.scrollTop)).toBeGreaterThan(0);
  await composer.pressSequentially('The story continues.');
  expect(await composer.evaluate(field => field.scrollTop)).toBeGreaterThan(0);
  await page.screenshot({ path: `test-results/composer-${width}.png`, fullPage: true });
  await composer.fill('I keep the key.');
  await expect.poll(height).toBe(minimum);
  await send.click();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue('');
  await expect.poll(height).toBe(minimum);
});

test('drafts survive menus, chat switches, reloads and closing the browser page', async ({ page, context }) => {
  await setup(page);
  const text = '\n  Mira holds the key.\nОна ждёт ответа.  \n';
  await page.getByLabel('Your next turn').fill(text);
  await navigateWorkspace(page, 'Story');
  await openChatTool(page, 'Chat settings');
  await navigateWorkspace(page, 'Story');
  await expect(page.getByLabel('Your next turn')).toHaveValue(text);
  await open(page, 'Draft story B');
  await expect(page.getByLabel('Your next turn')).toHaveValue('');
  await page.getByLabel('Your next turn').fill('Leon waits in the other story.');
  await open(page, 'Draft story A');
  await expect(page.getByLabel('Your next turn')).toHaveValue(text);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toHaveValue(text);
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto('/');
  await expect(reopened.getByLabel('Your next turn')).toHaveValue(text);
  await open(reopened, 'Draft story B');
  await expect(reopened.getByLabel('Your next turn')).toHaveValue('Leon waits in the other story.');
  await reopened.getByLabel('Your next turn').fill('');
  await reopened.reload();
  await expect(reopened.getByLabel('Your next turn')).toHaveValue('');
});

test('failed sends retain exact drafts and retry identity across reload until acknowledged', async ({ page }) => {
  const [chatId] = await setup(page);
  const text = '\nMira refuses to lose this message.\n';
  await page.getByLabel('Your next turn').fill(text);
  const commands: unknown[] = [];
  await page.route(`**/api/chats/${chatId}/turns`, async route => {
    commands.push(route.request().postDataJSON());
    await route.abort('connectionrefused');
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button')).toHaveCount(1);
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Your next turn')).toHaveValue(text);
  const unconfirmed = page.getByRole('status').filter({ hasText: 'Send unconfirmed.' });
  const more = page.getByRole('button', { name: 'Composer actions', exact: true });
  await unconfirmed.getByRole('button', { name: 'Dismiss' }).click();
  await open(page, 'Draft story B');
  await expect(more).not.toHaveAccessibleDescription('Show composer notices');
  await open(page, 'Draft story A');
  await expect(more).toHaveAccessibleDescription('Show composer notices');
  await expect(unconfirmed).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toHaveValue(text);
  await expect(more).toHaveAccessibleDescription('Show composer notices');
  await expect(unconfirmed).toHaveCount(0);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => commands.length).toBe(2);
  expect(commands[1]).toEqual(commands[0]);
  await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  await page.unroute(`**/api/chats/${chatId}/turns`);
  // The server saves the turn, but the acknowledgement is lost.
  await page.route(`**/api/chats/${chatId}/turns`, async route => {
    await route.fetch();
    await route.abort('failed');
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByLabel('Your next turn')).toBeEnabled();
  await expect(page.getByLabel('Your next turn')).toHaveValue(text);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toHaveValue(text);
  await page.unroute(`**/api/chats/${chatId}/turns`);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByLabel('Your next turn')).toHaveValue('');
  await expect(page.getByRole('article')).toHaveCount(1);
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toHaveValue('');
});

test('late acknowledgement clears only the submitted chat draft', async ({ page }) => {
  const [chatId] = await setup(page);
  await open(page, 'Draft story B');
  await page.getByLabel('Your next turn').fill('Keep story B draft.');
  await open(page, 'Draft story A');
  await page.getByLabel('Your next turn').fill('Send from story A.');
  let committed!: () => void;
  const serverAccepted = new Promise<void>(resolve => { committed = resolve; });
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/chats/${chatId}/turns`, async route => {
    const response = await route.fetch();
    committed();
    await gate;
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await serverAccepted;
  try {
    await expect(page.getByLabel('Your next turn')).toHaveValue('Send from story A.');
    await expect(page.getByRole('article')).toHaveCount(0);
    await open(page, 'Draft story B');
  } finally { release(); }
  await expect(page.getByLabel('Your next turn')).toBeEnabled();
  await expect(page.getByLabel('Your next turn')).toHaveValue('Keep story B draft.');
  await open(page, 'Draft story A');
  await expect(page.getByLabel('Your next turn')).toHaveValue('');
  await open(page, 'Draft story B');
  await expect(page.getByLabel('Your next turn')).toHaveValue('Keep story B draft.');
});

test('two devices share drafts and a delayed autosave cannot restore a sent draft', async ({ page, browser }) => {
  const [chatId] = await setup(page);
  const phone = await browser.newContext({ baseURL: 'http://127.0.0.1:4173', ...devices['iPhone 13'] });
  try {
    const second = await phone.newPage();
    await second.goto('/');
    await second.getByLabel('Owner password').fill('browser-synthetic-password');
    await second.getByRole('button', { name: 'Sign in', exact: true }).click();
    const desktop = page.getByLabel('Your next turn');
    const mobile = second.getByLabel('Your next turn');
    const first = '\n  Mira keeps the key. 🗝\n';
    const latest = 'Mira leaves the key with Leon.';
    await page.evaluate(({ chatId, text }) => {
      localStorage.setItem(`roleplay-draft:${chatId}`, JSON.stringify({ text, editId: crypto.randomUUID(), submission: null }));
    }, { chatId, text: first });
    await page.reload();
    await expect(desktop).toHaveValue(first);
    await open(second, 'Draft story B');
    await expect(mobile).toHaveValue('');
    await open(second, 'Draft story A');
    await expect(mobile).toHaveValue(first);
    await mobile.fill(latest);
    await expect(desktop).toHaveValue(latest);

    let release = () => {};
    const delayed = new Promise<void>(resolve => { release = resolve; });
    const draftPath = `**/api/chats/${chatId}/draft`;
    await page.route(draftPath, async route => {
      if (route.request().method() !== 'PUT') { await route.continue(); return; }
      await delayed;
      await route.continue();
    });
    try {
      const held = page.waitForRequest(request => request.method() === 'PUT' && request.url().endsWith(`/chats/${chatId}/draft`));
      await desktop.fill('A delayed edit from before Send.');
      await held;
      await second.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(mobile).toHaveValue('');
      await expect(desktop).toHaveValue('');
      await expect(page.getByRole('article', { name: 'Turn 1', exact: true }).locator('.part.user')).toContainText(latest);
      const save = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().endsWith(`/chats/${chatId}/draft`));
      release();
      expect(await (await save).json()).toMatchObject({ text: '' });
      await page.reload();
      await expect(desktop).toHaveValue('');
      await expect(page.getByRole('article', { name: 'Turn 1', exact: true })).toHaveCount(1);
    } finally { release(); }
  } finally { await phone.close(); }
});

test('failed draft sync keeps browser text and can be retried', async ({ page }, testInfo) => {
  // Reject saves in both documents, including the visibilitychange flush during reload.
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method === 'PUT' && url.origin === location.origin && url.pathname === sessionStorage.getItem('test-blocked-draft-path')) {
        throw new TypeError('Failed to fetch');
      }
      return fetch(input, init);
    };
  });
  const [chatId] = await setup(page);
  const originalAppearance = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
  const changeTheme = async (theme: typeof originalAppearance.settings.theme) => {
    const current = appearanceStatusSchema.parse(await page.request.get('/api/application/appearance').then(response => response.json()));
    const response = await page.request.put('/api/application/appearance', {
      headers: { Origin: 'http://127.0.0.1:4173' }, data: { revision: current.revision, settings: { ...current.settings, theme } },
    });
    expect(response.ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  };
  const draftPath = `/api/chats/${chatId}/draft`;
  const savedDraft = () => page.request.get(draftPath).then(response => response.json());
  await page.evaluate(path => sessionStorage.setItem('test-blocked-draft-path', path), draftPath);
  try {
    const draft = 'Keep this until the server is reachable.';
    const englishComposer = page.getByLabel('Your next turn');
    await englishComposer.fill(draft);
    const englishNotice = page.getByRole('alert').filter({ has: page.getByRole('button', { name: 'Retry draft sync', exact: true }) });
    await englishNotice.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await page.reload();
    await expect(englishComposer).toHaveValue(draft);
    expect(await savedDraft()).toMatchObject({ revision: 0, text: '' });
    const more = page.getByRole('button', { name: 'Composer actions', exact: true });
    await expect(more).toHaveAccessibleDescription('Show composer notices');
    await expect(englishNotice).toHaveCount(0);
    await more.click();
    await page.getByRole('menuitem', { name: 'Show composer notices', exact: true }).click();
    await expect(englishNotice).toBeVisible();
    await navigateWorkspace(page, 'Settings');
    await page.getByRole('button', { name: 'Interface', exact: true }).click();
    await page.getByRole('combobox', { name: 'Interface language', exact: true }).click();
    await page.getByRole('option', { name: 'Русский', exact: true }).click();
    await navigateWorkspace(page, 'История');

    const composer = page.getByLabel('Ваш следующий ход');
    await expect(composer).toHaveValue(draft);
    const notice = page.getByRole('alert').filter({ hasText: 'Не удалось синхронизировать черновик с сервером.' });
    const retry = notice.getByRole('button', { name: 'Повторить', exact: true });
    const close = notice.getByRole('button', { name: 'Закрыть', exact: true });
    for (const theme of ['dark', 'light', 'midnight-black', 'porcelain'] as const) {
      await changeTheme(theme);
      for (const width of [320, 390, 800, 801, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(retry).toBeInViewport();
        await expect(close).toBeInViewport({ ratio: 1 });
        await close.focus();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.locator('.composer-notices').screenshot({ path: testInfo.outputPath(`${theme}-${width}.png`) });
      }
    }
    await close.click();
    await expect(notice).toHaveCount(0);
    await expect(composer).toHaveValue(draft);
    await page.getByRole('button', { name: 'Действия с черновиком', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Показать уведомления у поля ввода', exact: true }).click();
    await page.evaluate(() => sessionStorage.removeItem('test-blocked-draft-path'));
    await retry.click();
    await expect.poll(savedDraft).toMatchObject({ revision: 1, text: draft });
    await expect(composer).toHaveValue(draft);
    await expect(notice).toHaveCount(0);
  } finally { await changeTheme(originalAppearance.settings.theme); }
});


test('storage failure warns without discarding the in-memory draft', async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith('roleplay-draft:')) throw new DOMException('Storage full', 'QuotaExceededError');
      original.call(this, key, value);
    };
  });
  await page.getByLabel('Your next turn').fill('Keep this even when storage is full.');
  await expect(page.getByRole('alert')).toContainText('Draft could not be saved');
  await open(page, 'Draft story B');
  await open(page, 'Draft story A');
  await expect(page.getByLabel('Your next turn')).toHaveValue('Keep this even when storage is full.');
  await expect(page.getByRole('alert')).toContainText('Draft could not be saved');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/phone-draft-storage-warning.png', fullPage: true });
});


test('a rejected command keeps its draft and permits a corrected explicit retry', async ({ page }) => {
  const [chatId] = await setup(page);
  await page.getByLabel('Your next turn').fill('Mira keeps her unsent response.');
  let rejectedId = '';
  await page.route(`**/api/chats/${chatId}/turns`, async route => {
    rejectedId = route.request().postDataJSON().requestId;
    await route.fulfill({ status: 422, json: { message: 'Synthetic command rejection' } });
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic command rejection');
  await expect(page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button')).toHaveCount(1);
  await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Your next turn')).toHaveValue('Mira keeps her unsent response.');
  await page.reload();
  await expect(page.getByLabel('Your next turn')).toHaveValue('Mira keeps her unsent response.');
  await page.unroute(`**/api/chats/${chatId}/turns`);
  const sent = page.waitForRequest(request => request.url().endsWith(`/api/chats/${chatId}/turns`) && request.method() === 'POST');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  expect((await sent).postDataJSON().requestId).not.toBe(rejectedId);
  await expect(page.getByLabel('Your next turn')).toHaveValue('');
  await expect(page.getByRole('article')).toHaveCount(1);
});

for (const width of [1440, 390]) test(`typed double dashes become em dashes and a third preserves Markdown at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const [chatId] = await setup(page);
  const composer = page.getByLabel('Your next turn');
  await composer.pressSequentially('Wait--please - stay');
  await expect(composer).toHaveValue('Wait—please - stay');
  await page.reload();
  await expect(composer).toHaveValue('Wait—please - stay');

  // Replacing selected text in the middle must keep subsequent typing at the edit.
  // Existing double dashes elsewhere are left literal.
  await composer.fill('old--text / -X end');
  await composer.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(13, 14));
  await composer.pressSequentially('-here');
  await expect(composer).toHaveValue('old--text / —here end');
  expect(await composer.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(17);

  await composer.fill('Before\n\nAfter');
  await composer.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(7, 7));
  await composer.pressSequentially('--');
  await expect(composer).toHaveValue('Before\n—\nAfter');
  await page.keyboard.insertText('-');
  await expect(composer).toHaveValue('Before\n---\nAfter');
  expect(await composer.evaluate((field: HTMLTextAreaElement) => field.selectionStart)).toBe(10);
  await composer.press('-');
  await expect(composer).toHaveValue('Before\n----\nAfter');

  await composer.fill('Literal —');
  await composer.press('End');
  await composer.press('-');
  await expect(composer).toHaveValue('Literal —-');

  // Composition input is left to the IME, and deletion must not trigger substitution.
  await composer.fill('--');
  await composer.evaluate((field: HTMLTextAreaElement) => {
    field.value = '---';
    field.setSelectionRange(3, 3);
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '-', isComposing: true }));
  });
  await expect(composer).toHaveValue('---');
  await composer.press('Backspace');
  await expect(composer).toHaveValue('--');

  await composer.fill('');
  await composer.pressSequentially('I wait--quietly.');
  await composer.press('Shift+Enter');
  await composer.press('Shift+Enter');
  await composer.pressSequentially('---');
  await expect(composer).toHaveValue('I wait—quietly.\n\n---');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const turn = page.getByRole('article', { name: 'Turn 1', exact: true });
  await expect(turn.locator('.part.user').getByRole('separator')).toBeVisible();
  await expect(turn.getByRole('button', { name: 'Edit response', exact: true })).toBeEnabled();
  for (const [button, label, text] of [
    ['Edit input', 'Edit user text', 'Input—changed.'],
    ['Edit response', 'Edit assistant text', 'Response—changed.'],
  ]) {
    await turn.getByRole('button', { name: button, exact: true }).click();
    const editor = page.getByLabel(label);
    await editor.fill('');
    await editor.pressSequentially(text.replace('—', '--'));
    await expect(editor).toHaveValue(text);
    await page.getByRole('button', { name: 'Save edit', exact: true }).click();
    await expect(editor).toHaveCount(0);
  }
  await page.reload();
  const saved = await page.request.get(`/api/chats/${chatId}`).then(response => response.json());
  expect(saved.turns[0].user.text).toBe('Input—changed.');
  expect(saved.turns[0].assistant.text).toBe('Response—changed.');
  await turn.getByRole('button', { name: 'Edit response', exact: true }).click();
  const responseEditor = page.getByLabel('Edit assistant text');
  await responseEditor.fill('Leon remembers the corridor.\nThe door is locked.');
  await expect.poll(() => responseEditor.evaluate(field => field.scrollHeight <= field.clientHeight + 1)).toBe(true);
  await responseEditor.fill('Response—changed.');
  await responseEditor.press('End');
  await responseEditor.pressSequentially('---discard');
  await expect(responseEditor).toHaveValue('Response—changed.---discard');
  await page.getByRole('button', { name: 'Cancel edit', exact: true }).click();
  await turn.getByRole('button', { name: 'Edit response', exact: true }).click();
  await expect(page.getByLabel('Edit assistant text')).toHaveValue('Response—changed.');
  const longResponse = 'Leon remembers the corridor and the locked door. '.repeat(100);
  await responseEditor.fill(longResponse);
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await turn.getByRole('button', { name: 'Edit response', exact: true }).click();
  await expect(responseEditor).toHaveValue(longResponse);
  await expect.poll(() => responseEditor.evaluate(field => field.scrollHeight > field.clientHeight)).toBe(true);
});

test('an unanswered Send keeps the text selectable and releases the composer even if reconciliation stalls', async ({ page }) => {
  const [id] = await setup(page);
  const composer = page.getByLabel('Your next turn');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const original = 'She pockets the last key.';
  await composer.fill(original);
  const commands: unknown[] = [];
  await page.route(`**/api/chats/${id}/turns`, route => { commands.push(route.request().postDataJSON()); });
  await page.route('**/api/library?*', () => {});
  await expect(send).toBeEnabled();
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  await send.press('Enter');
  await expect.poll(() => commands.length).toBe(1);
  const waiting = page.getByRole('status').filter({ hasText: 'Awaiting confirmation…' });
  const unconfirmed = page.getByRole('status').filter({ hasText: 'Send unconfirmed.' });
  await expect(send).toBeDisabled();
  await expect(composer).not.toBeEditable();
  await page.clock.runFor(999);
  await expect(waiting).toHaveCount(0);
  await expect(unconfirmed).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(waiting).toBeVisible();
  await page.clock.resume();
  await expect(composer).toBeEnabled();
  await composer.focus();
  await composer.press('ControlOrMeta+a');
  expect(await composer.evaluate((field: HTMLTextAreaElement) => field.value.slice(field.selectionStart, field.selectionEnd))).toBe(original);
  await waiting.getByRole('button', { name: 'Dismiss', exact: true }).press('Enter');
  await expect(waiting).toHaveCount(0);
  await expect(send).toBeDisabled();
  await expect(composer).not.toBeEditable();
  await expect(composer).toBeFocused();
  const more = page.getByRole('button', { name: 'Composer actions', exact: true });
  await expect(more).toBeDisabled();
  await expect(more).not.toHaveAccessibleDescription('Show composer notices');
  await expect(composer).toBeEditable({ timeout: 12_000 });
  await dismissWarning(page, 'Confirmation timed out.');
  await unconfirmed.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(more).toHaveAccessibleDescription('Show composer notices');
  await more.click();
  await page.getByRole('menuitem', { name: 'Show composer notices', exact: true }).click();
  await expect(unconfirmed).toBeVisible();
  await expect(composer).toHaveValue(original);
  await composer.fill('She pockets both keys.');
  await expect(composer).toHaveValue('She pockets both keys.');
  expect(commands).toHaveLength(1);
});

test('keeps edits made after an uncertain Send when the reconnect reveals a committed turn', async ({ page }) => {
  const [id] = await setup(page);
  const composer = page.getByLabel('Your next turn');
  const path = `/api/chats/${id}/draft`;
  const saved = () => page.request.get(path).then(response => response.json());
  const original = 'She pockets the last key.';
  const edited = 'The other key is still on the table.';
  await composer.fill(original);
  await expect.poll(async () => (await saved()).text).toBe(original);
  await page.route(`**${path}`, route => route.abort('connectionrefused'));
  let submissions = 0;
  await page.route(`**/api/chats/${id}/turns`, async route => {
    submissions++;
    await route.fetch();
    await route.abort('failed');
  });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await dismissWarning(page, 'Could not reach the server. Check your connection and try again.');
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(composer).toBeEditable();
  await composer.fill(edited);
  await expect(composer).toHaveValue(edited);
  await page.unroute(`**${path}`);
  await page.reload();
  const keep = page.getByRole('button', { name: 'Use recovered draft' });
  await expect(keep).toBeVisible();
  await expect(composer).toHaveValue(edited);
  expect((await saved()).text).toBe('');
  const close = page.locator('.composer-notices').getByRole('button', { name: 'Dismiss', exact: true });
  await close.press('Enter');
  await expect(keep).toHaveCount(0);
  await expect(composer).toHaveValue(edited);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  const more = page.getByRole('button', { name: 'Composer actions', exact: true });
  await expect(more).toHaveAccessibleDescription('Show composer notices');
  await expect(more).toBeFocused();
  await page.reload();
  await expect(composer).toHaveValue(edited);
  await expect(more).toHaveAccessibleDescription('Show composer notices');
  await expect(keep).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await more.press('Enter');
  await page.getByRole('menuitem', { name: 'Show composer notices', exact: true }).press('Enter');
  await expect(close).toBeFocused();
  await keep.click();
  await expect.poll(async () => (await saved()).text).toBe(edited);
  await expect(page.getByRole('article')).toHaveCount(1);
  expect(submissions).toBe(1);
});

test('keeps the offline composer editable without a notice and waits for an explicit Send on recovery', async ({ page }, testInfo) => {
  const [id] = await setup(page);
  const composer = page.getByLabel('Your next turn');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  let sent = 0;
  page.on('request', request => { if (request.url().endsWith(`/api/chats/${id}/turns`) && request.method() === 'POST') sent++; });
  await page.route('**/api/**', route => route.abort('internetdisconnected'));
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.getByRole('dialog', { name: 'Warning' }).getByRole('button', { name: 'Dismiss' }).click();
  const header = page.getByRole('banner');
  const outage = header.getByRole('status');
  const notices = page.locator('.composer-notices').getByRole('status');
  const more = page.getByRole('button', { name: 'Composer actions', exact: true });
  await expect(notices).toHaveCount(0, { timeout: 1_000 });
  await expect(composer).toBeEditable();
  await composer.fill('Keep the lantern lit.');
  await expect(send).toBeDisabled();
  await composer.press('Control+Enter');
  for (const theme of ['dark', 'midnight-black', 'light', 'porcelain']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 820 });
      await expect(composer).toBeInViewport();
      await expect(send).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(more).not.toHaveAccessibleDescription('Show composer notices');
      await expect(outage).toHaveText('Server unreachable');
      await expect(outage).toBeInViewport({ ratio: 1 });
      if (width === 390) {
        const title = header.getByRole('button', { name: /Chat details/ });
        await expect(title).toBeInViewport({ ratio: 1 });
        await title.click({ trial: true });
      }
      await header.screenshot({ path: testInfo.outputPath(`${theme}-${width}-offline-header.png`) });
      await page.locator('.composer').screenshot({ path: testInfo.outputPath(`${theme}-${width}-offline-composer.png`) });
    }
  }
  await expect(send).toBeDisabled();
  await page.unroute('**/api/**');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(notices).toHaveCount(0);
  await expect(send).toBeEnabled();
  await expect(outage).toHaveCount(0);
  await expect(more).not.toHaveAccessibleDescription('Show composer notices');
  await expect(composer).toHaveValue('Keep the lantern lit.');
  expect(sent).toBe(0);
  await send.click();
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(composer).toHaveValue('');
  expect(sent).toBe(1);
});

test('reconnect syncs the edited draft even when the old save fails late', async ({ page }) => {
  const [id] = await setup(page);
  const path = `/api/chats/${id}/draft`;
  const composer = page.getByLabel('Your next turn');
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  let dropRead = true;
  await page.clock.install();
  await page.route(`**${path}`, async route => {
    if (route.request().method() === 'PUT' && ++writes === 1) {
      await held;
      await route.abort('connectionreset');
    } else if (route.request().method() === 'GET' && dropRead) await route.abort('connectionreset');
    else await route.continue();
  });
  try {
    await composer.fill('The lighthouse is dark.');
    await expect.poll(() => writes).toBe(1);
    const resume = () => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    await resume();
    const failed = page.getByRole('button', { name: 'Retry draft sync' });
    await expect(failed).toBeVisible();
    dropRead = false;
    await resume();
    await expect(failed).toHaveCount(0);
    // Let the debounce elapse while the old PUT still owns the write slot.
    await page.clock.runFor(1_000);
  } finally { release(); }
  await expect.poll(async () => (await page.request.get(path).then(response => response.json())).text).toBe('The lighthouse is dark.');
  await expect(composer).toHaveValue('The lighthouse is dark.');
  await expect(page.getByRole('article')).toHaveCount(0);
});
