import { devices, expect } from '@playwright/test';
import { appearanceStatusSchema } from '../../src/shared/appearance';
import { composerTextBounds, expectComposerInk } from './composer-paint';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';

const lines = Array.from({ length: 70 }, (_, i) => `${i + 1}. "Wait." I listen.`);
const draft = lines.join('\n');

test('distinguishes selection from dialogue in forced colors', async ({ page }) => {
  await setupScene(page);
  const field = page.getByLabel('Your next turn');
  const text = 'She says "Keep going."';
  await field.fill(text);
  await expectComposerInk(field, 'Keep going', 'rgb(168, 201, 240)');
  await page.emulateMedia({ forcedColors: 'active' });
  // Composition always uses plain system text. A custom highlight must not
  // acquire the system selection background in high contrast mode.
  await field.dispatchEvent('compositionstart');
  const plain = await field.screenshot({ caret: 'hide' });
  await field.dispatchEvent('compositionend');
  expect((await field.screenshot({ caret: 'hide' })).equals(plain)).toBe(true);
  await page.emulateMedia({ forcedColors: 'none' });
  await expectComposerInk(field, 'Keep going', 'rgb(168, 201, 240)');
  await expect(field).toHaveValue(text);
});

for (const browserName of ['chromium', 'webkit'] as const) test.describe(`${browserName} composer selection`, () => {
  test.use({ page: async ({ playwright, baseURL, storageState, userAgent, viewport, isMobile, hasTouch, deviceScaleFactor }, use) => {
    const browser = await playwright[browserName].launch();
    try {
      await use(await browser.newPage({ baseURL, storageState, userAgent, viewport, isMobile, hasTouch, deviceScaleFactor }));
    } finally { await browser.close(); }
  } });

  test('moves the visible text with a multiline selection even with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setupScene(page);
    const field = page.getByLabel('Your next turn');
    // A quote above the viewport must not change the selected or surrounding
    // glyphs. Compare the visible lines to the identical plain textarea.
    const plain = lines.map(line => line.replace('"Wait."', 'I wait.')).join('\n');
    const sample = async (text: string) => {
      await field.fill(text);
      const selection = await field.evaluate((node: HTMLTextAreaElement) => {
        const start = node.value.indexOf('24.');
        const end = node.value.indexOf('27.') + 2;
        node.setSelectionRange(start, end, 'backward');
        node.scrollTop = 20 * parseFloat(getComputedStyle(node).lineHeight);
        return { start, end, top: node.scrollTop };
      });
      expect(selection.top).toBeGreaterThan(0);
      const bounds = (await field.boundingBox())!;
      const image = await page.screenshot({ caret: 'hide', scale: 'css', clip: { ...bounds, width: 160 } });
      expect(await field.evaluate((node: HTMLTextAreaElement) => ({
        start: node.selectionStart, end: node.selectionEnd, top: node.scrollTop,
      }))).toEqual(selection);
      return image;
    };
    const native = await sample(plain);
    const highlighted = await sample(plain.replace('I wait.', '"Wait."'));
    expect(highlighted.equals(native)).toBe(true);
  });

  test('keeps selection and dialogue readable across scrolling, refocus, replacement and Undo', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setupScene(page);
    const field = page.getByLabel('Your next turn');
    const text = lines.slice(0, 24).join('\n') + '\nI turn.\n"Stay close."\nI wave.\nHe nods.';
    const start = text.indexOf('I wave.');
    const end = text.length;
    await field.fill(text);
    const speech = 'rgb(168, 201, 240)';
    const prose = await field.evaluate(node => getComputedStyle(node.parentElement!).color);
    const nativeHighlights = await field.evaluate(node => 'createValueRange' in node);
    await field.evaluate((node: HTMLTextAreaElement) => { node.scrollTop = node.scrollHeight; });
    await expectComposerInk(field, 'Stay close', speech);
    await field.evaluate((node: HTMLTextAreaElement, { start, end }) => {
      node.setSelectionRange(start, end, 'backward');
    }, { start, end });
    const checkRange = async () => {
      await expectComposerInk(field, 'Stay close', nativeHighlights ? speech : prose);
      expect(await field.evaluate((node: HTMLTextAreaElement) => [
        node.selectionStart, node.selectionEnd, node.selectionDirection,
      ])).toEqual([start, end, 'backward']);
    };
    await checkRange();
    await field.evaluate(node => { node.scrollTop -= 40; });
    await checkRange();
    await field.blur();
    await expectComposerInk(field, 'Stay close', speech);
    await field.focus();
    await checkRange();
    await page.keyboard.insertText('I wait.');
    await expect(field).toHaveValue(text.slice(0, start) + 'I wait.');
    await expectComposerInk(field, 'Stay close', speech);
    await field.press('ControlOrMeta+z');
    await expect(field).toHaveValue(text);
    await checkRange();
    await field.press('ArrowRight');
    await expectComposerInk(field, 'Stay close', speech);
  });

  test('uses the system selection foreground even for custom dialogue colors', async ({ page }) => {
    const scene = await setupScene(page);
    const field = page.getByLabel('Your next turn');
    const path = '/api/application/appearance';
    const appearance = appearanceStatusSchema.parse(await page.request.get(path).then(response => response.json()));
    await scene.write(path, {
      revision: appearance.revision,
      settings: { ...appearance.settings, theme: 'light', personaSpeechColor: '#ff00ff' },
    }, 'PUT');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const text = 'I say "Please wait." Then I turn.';
    await field.fill(text);
    await expectComposerInk(field, 'Please wait', 'rgb(255, 0, 255)');
    const selectedColor = await field.evaluate((node: HTMLTextAreaElement) => {
      const probe = document.createElement('span');
      probe.style.color = 'HighlightText';
      node.after(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      node.setSelectionRange(2, node.value.length);
      return color;
    });
    await expectComposerInk(field, 'Please wait', selectedColor);
    await expectComposerInk(field, 'Then I turn', selectedColor);
    await field.press('ArrowRight');
    await expectComposerInk(field, 'Please wait', 'rgb(255, 0, 255)');
    await expect(field).toHaveValue(text);
  });

  test('reveals a restored selection and caret after scrolling away before Undo and Redo', async ({ page }) => {
    await setupScene(page);
    const field = page.getByLabel('Your next turn');
    await field.fill(draft);
    const first = '23. "Wait."';
    const last = '27. "Wait."';
    const start = draft.indexOf(first);
    const end = draft.indexOf(last) + last.length;
    await field.evaluate((node: HTMLTextAreaElement, { start, end }) => {
      node.setSelectionRange(start, end, 'backward');
      node.scrollTop = 20 * parseFloat(getComputedStyle(node).lineHeight);
    }, { start, end });
    await page.keyboard.insertText('I wave.');
    const replaced = draft.slice(0, start) + 'I wave.' + draft.slice(end);
    await expect(field).toHaveValue(replaced);
    await field.evaluate(node => { node.scrollTop = 0; });
    await field.press('ControlOrMeta+z');
    await expect(field).toHaveValue(draft);
    expect(await field.evaluate((node: HTMLTextAreaElement) => [
      node.selectionStart, node.selectionEnd, node.selectionDirection,
    ])).toEqual([start, end, 'backward']);
    for (const phrase of [first, last]) {
      await expect.poll(async () => (await field.evaluate(composerTextBounds, phrase)).visible).toBe(true);
    }
    await field.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await field.press('ControlOrMeta+Shift+z');
    await expect(field).toHaveValue(replaced);
    await expect.poll(async () => (await field.evaluate(composerTextBounds, 'I wave.')).visible).toBe(true);
    expect(await field.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]))
      .toEqual([start + 'I wave.'.length, start + 'I wave.'.length]);
    await expect(field).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('keeps the active end of an oversized selection in view without moving a visible line', async ({ page }) => {
    await setupScene(page);
    const field = page.getByLabel('Your next turn');
    await field.fill(draft);
    const first = '23. "Wait."';
    const last = '48. "Wait."';
    const start = draft.indexOf(first);
    const end = draft.indexOf(last) + last.length;
    for (const direction of ['backward', 'forward'] as const) {
      await field.evaluate((node: HTMLTextAreaElement, args) => {
        node.setSelectionRange(args.start, args.end, args.direction);
      }, { start, end, direction });
      await page.keyboard.insertText('I wait.');
      const top = await field.evaluate(node => {
        node.scrollTop = 20 * parseFloat(getComputedStyle(node).lineHeight);
        return node.scrollTop;
      });
      await field.press('ControlOrMeta+z');
      await expect(field).toHaveValue(draft);
      if (direction === 'backward') expect(await field.evaluate(node => node.scrollTop)).toBe(top);
      const active = direction === 'backward' ? first : last;
      await expect.poll(async () => (await field.evaluate(composerTextBounds, active)).visible).toBe(true);
      expect(await field.evaluate((node: HTMLTextAreaElement) => [
        node.selectionStart, node.selectionEnd, node.selectionDirection,
      ])).toEqual([start, end, direction]);
    }
  });

  test('keeps the correct words colored when edits move, widen and remove dialogue', async ({ page }) => {
    await setupScene(page);
    const field = page.getByLabel('Your next turn');
    const speech = 'rgb(168, 201, 240)';
    const prose = await field.evaluate(node => getComputedStyle(node.parentElement!).color);
    const text = 'She says "Keep going." Outside, the rain stops.';
    await field.fill(text);
    const insert = async (offset: number, value: string) => {
      await field.evaluate((node: HTMLTextAreaElement, offset) => node.setSelectionRange(offset, offset), offset);
      await page.keyboard.insertText(value);
    };
    await insert(text.indexOf('going'), 'on ');
    const prefix = '🕯️ У причала.\n';
    await insert(0, prefix);
    await expectComposerInk(field, 'Keep on going', speech);
    await expectComposerInk(field, 'Outside', prose);
    // Same number of quotes, at different offsets, in the same field.
    const replacement = prefix + 'Keep on going. "Outside," she says.';
    await field.fill(replacement);
    await expectComposerInk(field, 'Keep on going', prose);
    await expectComposerInk(field, 'Outside', speech);
    await field.fill(prefix + 'Keep on going. "Outside, she says.');
    await expect(field).toHaveCSS('color', prose);
    await field.press('ControlOrMeta+z');
    await expect(field).toHaveValue(replacement);
    // Undo of a whole-field replacement restores the range being replaced.
    expect(await field.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]))
      .toEqual([0, replacement.length]);
    await field.press('ArrowRight');
    await expectComposerInk(field, 'Outside', speech);
  });

  test.describe('phone layout', () => {
    const { userAgent, viewport, isMobile, hasTouch, deviceScaleFactor } = devices['iPhone 13'];
    test.use({ userAgent, viewport, isMobile, hasTouch, deviceScaleFactor });

    test('switches from a selected draft to an unselected turn and back', async ({ page }) => {
      await setupScene(page, 'I look around. "Stop!"');
      const field = page.getByLabel('Your next turn');
      await field.fill('At the gate. "Wait!"');
      await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 8, 'backward'));
      await page.getByRole('button', { name: 'Edit response', exact: true }).tap();
      const edit = page.getByLabel('Edit assistant text');
      await expect(edit).toBeFocused();
      await expectComposerInk(edit, 'Stop!', 'rgb(228, 170, 127)');
      await page.getByRole('button', { name: 'Cancel edit', exact: true }).tap();
      await expect(field).toHaveValue('At the gate. "Wait!"');
      await expectComposerInk(field, 'Wait!', 'rgb(168, 201, 240)');
      expect(await field.evaluate((node: HTMLTextAreaElement) => [
        node.selectionStart, node.selectionEnd, node.selectionDirection,
      ])).toEqual([2, 8, 'backward']);
    });

    test('extends a selection across both visible edges in the same native field', async ({ page }) => {
      await setupScene(page);
      const field = page.getByLabel('Your next turn');
      await field.fill(draft);
      const bounds = (await field.boundingBox())!;
      const { x, y, height } = bounds;
      expect(y).toBeGreaterThan(0);
      expect(y + height).toBeLessThanOrEqual(viewport.height);
      const read = () => field.evaluate((node: HTMLTextAreaElement) => ({
        start: node.selectionStart, end: node.selectionEnd, top: node.scrollTop,
      }));
      const anchor = draft.indexOf('35.');
      for (const direction of ['down', 'up'] as const) {
        const down = direction === 'down';
        await field.evaluate((node: HTMLTextAreaElement, anchor) => {
          node.setSelectionRange(anchor, anchor);
          node.scrollTop = (node.scrollHeight - node.clientHeight) / 2;
        }, anchor);
        const initial = await read();
        expect(initial.top).toBeGreaterThan(0);
        await page.mouse.move(x + 16, y + height / 2);
        await page.mouse.down();
        try {
          await page.mouse.move(x + 60, down ? y + height + 24 : y - 24, { steps: 12 });
          await expect.poll(async () => {
            const { top, start, end } = await read();
            return start < end && (down ? top > initial.top && end > anchor : top < initial.top && start < anchor);
          }).toBe(true);
        } finally { await page.mouse.up(); }
        await expect(field).toBeFocused();
        await expect(field).toHaveValue(draft);
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      }
    });
  });
});
