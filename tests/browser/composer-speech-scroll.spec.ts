import { devices, expect, type Locator } from '@playwright/test';
import { appearanceStatusSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { openChatTool } from './chat-tools';

const { userAgent, viewport, isMobile, hasTouch, deviceScaleFactor } = devices['iPhone 13 Pro Max'];
test.use({ browserName: 'webkit' });

async function expectAlignedScroll(editor: Locator) {
  await editor.evaluate(field => { field.scrollTop = 0; });
  const firstSpeechOffset = () => editor.evaluate(field => {
    const speech = field.parentElement?.querySelector('.composer-speech .direct-speech');
    if (!speech) throw new Error('Dialogue must be visible in the composer');
    return speech.getBoundingClientRect().top - field.getBoundingClientRect().top;
  });
  await expect.poll(firstSpeechOffset).toBeGreaterThanOrEqual(0);
  const initialOffset = await firstSpeechOffset();
  for (const fraction of [0.5, 1]) {
    const position = await editor.evaluate((field, fraction) => {
      field.scrollTop = (field.scrollHeight - field.clientHeight) * fraction;
      return field.scrollTop;
    }, fraction);
    expect(position).toBeGreaterThan(0);
    await expect.poll(async () => Math.abs(await firstSpeechOffset() - initialOffset + position)).toBeLessThan(1);
  }
}

for (const mode of ['native timeline', 'fallback'] as const) {
  test(`keeps composer speech aligned during ${mode} scrolling`, async ({ page }) => {
    if (mode === 'fallback') {
      await page.addInitScript(() => {
        const supports = CSS.supports.bind(CSS);
        CSS.supports = (property: string, value?: string) => {
          if (property.includes('--composer-scroll')) return false;
          return value === undefined ? supports(property) : supports(property, value);
        };
      });
    }
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    const draft = page.getByRole('textbox', { name: 'Your next turn' });
    const text = 'I wait at the edge of the platform. "One more step," she says, looking over her shoulder.\n'.repeat(60);
    await draft.fill(text);
    await expectAlignedScroll(draft);

    await page.setViewportSize({ width: 375, height: 420 });
    await draft.fill(text + '— Стой, — сказала она.\n'.repeat(20));
    await expectAlignedScroll(draft);

    const cappedHeight = await draft.evaluate(field => field.clientHeight);
    const appearance = '/api/application/appearance';
    const current = appearanceStatusSchema.parse(await page.request.get(appearance).then(response => response.json()));
    const saved = await page.request.put(appearance, {
      headers: { Origin: new URL(page.url()).origin },
      data: { revision: current.revision, settings: { ...current.settings, chatTextScale: 120 } },
    });
    expect(saved.ok()).toBe(true);
    await expect.poll(() => draft.evaluate(field => parseFloat(getComputedStyle(field).fontSize))).toBeCloseTo(19.2);
    expect(await draft.evaluate(field => field.clientHeight)).toBe(cappedHeight);
    await expectAlignedScroll(draft);

    // Stay inside the same editor size and separate steady scrolling from resize work.
    const reads = await draft.evaluate(async field => {
      const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
      await nextFrame();
      await nextFrame();
      const properties = [
        [HTMLElement.prototype, 'offsetWidth'], [Element.prototype, 'clientWidth'],
        [Element.prototype, 'scrollHeight'], [Element.prototype, 'clientHeight'],
      ] as const;
      let geometry = 0;
      let scroll = 0;
      let events = 0;
      let styleWrites = 0;
      const overlay = field.parentElement?.querySelector('.composer-speech');
      if (!overlay) throw new Error('Dialogue must be visible in the composer');
      const countEvent = () => { events++; };
      const observer = new MutationObserver(records => { styleWrites += records.length; });
      for (const [prototype, property] of properties) {
        const original = Object.getOwnPropertyDescriptor(prototype, property)!;
        Object.defineProperty(field, property, { configurable: true, get() {
          geometry++;
          return original.get!.call(field);
        } });
      }
      const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
      Object.defineProperty(field, 'scrollTop', { configurable: true, get() {
        scroll++;
        return scrollTop.get!.call(field);
      }, set(value) { scrollTop.set!.call(field, value); } });
      observer.observe(overlay, { attributes: true, attributeFilter: ['style'], subtree: true });
      field.addEventListener('scroll', countEvent);
      try {
        for (const offset of [40, 160, 320, 80]) {
          field.scrollTop = offset;
          await nextFrame();
        }
        await nextFrame();
        return { geometry, scroll, events, styleWrites };
      } finally {
        field.removeEventListener('scroll', countEvent);
        observer.disconnect();
        for (const [, property] of properties) Reflect.deleteProperty(field, property);
        Reflect.deleteProperty(field, 'scrollTop');
      }
    });
    expect(reads.geometry).toBe(0);
    expect(reads.styleWrites).toBe(0);
    expect(reads.events).toBeGreaterThan(0);
    expect(reads.scroll).toBe(mode === 'fallback' ? reads.events : 0);
  });
}

test.describe('iPhone composer', () => {
  test.use({ userAgent, viewport, isMobile, hasTouch, deviceScaleFactor });
  for (const sizing of ['native', 'fallback'] as const) test(`keeps both paragraphs visible after deleting a character with ${sizing} sizing`, async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    const draft = page.getByRole('textbox', { name: 'Your next turn' });
    const text = 'I walked over to the empty shelf and looked at the little gray lamp testtt\n\nTesting test test test test and she said it';
    const changed = text.replace('testtt', 'testt');
    if (sizing === 'fallback') {
      await draft.evaluate(node => node.style.setProperty('field-sizing', 'fixed'));
      await page.evaluate(changed => {
        const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!;
        // Model a stale copy reporting one fewer wrapped line than the editable control.
        Object.defineProperty(Element.prototype, 'scrollHeight', {
          ...original,
          get() {
            const size = original.get!.call(this);
            return this instanceof HTMLTextAreaElement && this.getAttribute('aria-hidden') === 'true'
              && this.value === changed ? size - 22 : size;
          },
        });
      }, changed);
    }
    await draft.fill(text);
    const start = text.indexOf('\n');
    await draft.evaluate((node: HTMLTextAreaElement, offset) => node.setSelectionRange(offset, offset), start);
    const geometry = () => draft.evaluate((node: HTMLTextAreaElement) => {
      const port = node.closest('.composer-scrollport')!;
      return { height: port.clientHeight, hidden: node.scrollHeight - node.clientHeight,
        offset: node.selectionStart, scrollTop: node.scrollTop };
    });
    const before = await geometry();
    await draft.press('Backspace');
    await expect(draft).toHaveValue(changed);
    await expect(draft).toBeFocused();
    expect(await geometry()).toEqual({ height: before.height, hidden: 0, offset: start - 1, scrollTop: 0 });
    // Resize while a native selection is active. Highlighting and sizing must not replace the field or collapse selection.
    await draft.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 8));
    await page.setViewportSize({ width: 375, height: 812 });
    expect(await draft.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([2, 8]);
  });

  test('scrolls the native editor and highlighted lines together and keeps typing in view', async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Owner password').fill('browser-synthetic-password');
    await page.getByRole('button', { name: 'Create owner account', exact: true }).click();
    const draft = page.getByRole('textbox', { name: 'Your next turn' });
    const scrollport = page.locator('.composer-scrollport');
    const text = 'She says "Until tomorrow."\n'.repeat(90);
    await draft.fill(text);
    const offsets = () => scrollport.evaluate(port => {
      const field = port.querySelector('textarea')!;
      const speech = port.querySelector('.direct-speech')!;
      return { text: speech.getBoundingClientRect().top - field.getBoundingClientRect().top,
        field: field.getBoundingClientRect().top - port.getBoundingClientRect().top,
        internalScroll: field.scrollTop, range: field.scrollHeight - field.clientHeight };
    });
    await scrollport.evaluate(port => { port.scrollTop = 0; });
    const start = await offsets();
    for (const fraction of [0.4, 1, 0]) {
      const moved = await scrollport.evaluate((port, fraction) => {
        port.scrollTop = fraction * (port.scrollHeight - port.clientHeight);
        return port.scrollTop;
      }, fraction);
      if (fraction) expect(moved).toBeGreaterThan(0);
      const current = await offsets();
      expect(current.text).toBeCloseTo(start.text, 1);
      expect(current.field).toBeCloseTo(start.field - moved, 1);
      expect(current.internalScroll).toBe(0);
      expect(current.range).toBeLessThanOrEqual(1);
    }
    await draft.press('Meta+ArrowDown');
    await draft.press('Enter');
    const ending = 'Fin.';
    await draft.pressSequentially(ending);
    await expect(draft).toHaveValue(text + '\n' + ending);
    // WebKit can leave bottom padding below visible text. Allow one CSS pixel for layout rounding.
    await expect.poll(() => scrollport.evaluate((port, ending) => {
      const tail = port.querySelector('.composer-speech-text')?.lastChild;
      if (!(tail instanceof Text) || !tail.data.endsWith(ending)) return Infinity;
      const range = document.createRange();
      range.setStart(tail, tail.length - ending.length);
      range.setEnd(tail, tail.length);
      const line = range.getBoundingClientRect();
      const top = port.getBoundingClientRect().top + port.clientTop;
      const bottom = top + port.clientHeight;
      return line.height > 0 ? Math.max(0, top - line.top, line.bottom - bottom) : Infinity;
    }, ending), { message: 'The newly typed text is visible in the composer scrollport' }).toBeLessThanOrEqual(1);
    await expect(draft).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
});

test.describe('iPhone native text editing', () => {
  test.use({ userAgent, viewport, isMobile, hasTouch, deviceScaleFactor });

  test('restores a draft selection and scroll after visiting chat settings during an edit', async ({ page }) => {
    await setupScene(page, 'The keeper waits.');
    const draft = page.getByLabel('Your next turn');
    const text = 'I hold the lantern.\n'.repeat(60);
    await draft.fill(text);
    await draft.evaluate((field: HTMLTextAreaElement) => {
      field.focus();
      field.setSelectionRange(70, 76, 'backward');
      field.closest('.composer-scrollport')!.scrollTop = 90;
    });
    const position = () => draft.evaluate((field: HTMLTextAreaElement) => [
      field.selectionStart, field.selectionEnd, field.selectionDirection, field.closest('.composer-scrollport')!.scrollTop,
    ]);
    await expect.poll(position).toEqual([70, 76, 'backward', 90]);
    await page.getByRole('button', { name: 'Edit response', exact: true }).tap();
    await openChatTool(page, 'Chat settings');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Cancel edit', exact: true }).tap();
    await expect(draft).toHaveValue(text);
    await expect.poll(position).toEqual([70, 76, 'backward', 90]);
  });

  test('undo restores the word replaced by a typed em dash in both composer modes', async ({ page }) => {
    const original = 'Before. After.';
    const firstHyphen = 'Before. -.';
    const emDash = 'Before. —.';
    await setupScene(page, original);
    const draft = page.getByLabel('Your next turn');
    await draft.fill(original);
    await page.reload();
    for (const mode of ['draft', 'edit'] as const) {
      if (mode === 'edit') await page.getByRole('button', { name: 'Edit response', exact: true }).tap();
      const field = mode === 'edit' ? page.getByLabel('Edit assistant text') : draft;
      const applyHistory = async (command: 'undo' | 'redo') => {
        // Invoke the native edit command independently of the host keyboard shortcut.
        expect(await field.evaluate((node, action) => node.ownerDocument.execCommand(action), command)).toBe(true);
      };
      await expect(field).toHaveValue(original);
      await field.focus();
      await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(8, 13));
      await field.pressSequentially('--');
      await expect(field).toHaveValue(emDash);
      await applyHistory('undo');
      // Some browser ports record the first hyphen and its substitution as separate edits.
      const separateEdits = await field.inputValue() === firstHyphen;
      if (separateEdits) await applyHistory('undo');
      await expect(field).toHaveValue(original);
      expect(await field.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([8, 13]);
      await applyHistory('redo');
      if (separateEdits) {
        await expect(field).toHaveValue(firstHyphen);
        await applyHistory('redo');
      }
      await expect(field).toHaveValue(emDash);
    }
  });

  test('paints mixed-direction paragraphs at the native glyph positions', async ({ page }) => {
    await setupScene(page);
    const field = page.getByLabel('Your next turn');
    for (const [direction, paragraph] of [['ltr', '12. סוף. ABC'], ['rtl', 'They waited.']]) {
      await page.evaluate(dir => { document.documentElement.dir = dir; }, direction);
      await field.fill('"Go."\n\n' + paragraph);
      await field.blur();
      const bounds = await field.boundingBox();
      if (!bounds) throw new Error('Expected the multiline composer');
      const lineHeight = await field.evaluate(node => parseFloat(getComputedStyle(node).lineHeight));
      // Compare the uncolored last line with the real textarea, including neutral punctuation.
      const clip = { x: bounds.x, y: bounds.y + bounds.height - lineHeight - 4, width: bounds.width, height: lineHeight };
      const layer = page.locator('.composer-speech');
      await expect(layer).toContainText(paragraph);
      const painted = await page.screenshot({ clip, scale: 'css' });
      await field.evaluate(node => {
        const overlay = node.parentElement!.querySelector<HTMLElement>('.composer-speech')!;
        node.style.color = getComputedStyle(overlay).color;
        overlay.style.visibility = 'hidden';
      });
      const native = await page.screenshot({ clip, scale: 'css' });
      expect(painted.equals(native), 'Native and highlighted paragraph glyphs coincide').toBe(true);
      await field.evaluate(node => {
        node.style.removeProperty('color');
        node.parentElement!.querySelector<HTMLElement>('.composer-speech')!.style.removeProperty('visibility');
      });
    }
  });
});
