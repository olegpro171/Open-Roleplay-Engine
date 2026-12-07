import { devices, expect, type Locator } from '@playwright/test';
import { appearanceStatusSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';
import { setupScene } from './scene-fixture';
import { composerTextBounds, expectComposerInk } from './composer-paint';
import { openChatTool } from './chat-tools';

const { userAgent, viewport, isMobile, hasTouch, deviceScaleFactor } = devices['iPhone 13 Pro Max'];
test.use({ browserName: 'webkit' });

// Keep the boundary relative to the installed font. Only the extra character
// pushes the last word onto another line.
async function fitFinalWord(field: Locator, line: string, extra: string) {
  await field.evaluate((node, { line, extra }) => {
    const css = getComputedStyle(node);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = css.font;
    const width = (context.measureText(line).width + context.measureText(line + extra).width) / 2;
    node.parentElement!.style.width = `${width + parseFloat(css.paddingLeft) + parseFloat(css.paddingRight)}px`;
  }, { line, extra });
}

async function expectAlignedScroll(editor: Locator) {
  await editor.evaluate(field => { field.scrollTop = 0; });
  const firstSpeechOffset = async () => {
    const rect = await editor.evaluate(composerTextBounds, '"First step."');
    return rect.y - (await editor.boundingBox())!.y;
  };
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

test('keeps narration glyphs filled when another paragraph becomes dialogue', async ({ page }) => {
  await setupScene(page);
  const field = page.getByLabel('Your next turn');
  await field.fill('test\n\ntest');
  const firstLine = async () => {
    const bounds = (await field.boundingBox())!;
    const clip = { x: bounds.x + 12, y: bounds.y + 4, width: 40, height: 22 };
    return page.screenshot({ clip, scale: 'css', caret: 'hide' });
  };
  const ordinary = await firstLine();
  await field.fill('test\n\n— test');
  await expectComposerInk(field, '— test', 'rgb(168, 201, 240)');
  expect((await firstLine()).equals(ordinary)).toBe(true);
});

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
    const text = '"First step."\n' + 'I wait at the edge of the platform. "One more step," she says, looking over her shoulder.\n'.repeat(60);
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
    const text = '"Start here."\n' + 'She says "Until tomorrow."\n'.repeat(90);
    await draft.fill(text);
    const offsets = async () => {
      const speech = await draft.evaluate(composerTextBounds, '"Start here."');
      return scrollport.evaluate((port, y) => {
        const field = port.querySelector('textarea')!;
        return { text: y - field.getBoundingClientRect().top,
          field: field.getBoundingClientRect().top - port.getBoundingClientRect().top,
          internalScroll: field.scrollTop, range: field.scrollHeight - field.clientHeight };
      }, speech.y);
    };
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

  test('unwraps the visible word and native caret together after Backspace', async ({ page }) => {
    await setupScene(page);
    const field = page.getByLabel('Your next turn');
    for (const [prefix, line, extra] of [
      ['«У вокзала горел фонарь». ', 'Там стоял вагон номер 123', '4'],
      ['An answer followed.\n', '— We waited for the lantern', 's'],
    ]) {
      await fitFinalWord(field, line, extra);
      await field.fill(prefix + line);
      await field.pressSequentially(extra);
      const tailLine = () => field.evaluate((node: HTMLTextAreaElement) => {
        const overlay = node.parentElement!.querySelector('.composer-speech-text')!;
        const range = document.createRange();
        range.selectNodeContents(overlay);
        const lines = range.getClientRects();
        return lines[lines.length - 1].top - overlay.getBoundingClientRect().top;
      });
      const wrapped = await tailLine();
      await field.press('Backspace');
      await expect(field).toHaveValue(prefix + line);
      const lineHeight = await field.evaluate(node => parseFloat(getComputedStyle(node).lineHeight));
      expect(wrapped - await tailLine()).toBeCloseTo(lineHeight, 0);
      // Ask the native editor which text shares the caret's visual line.
      const selected = await field.evaluate((node: HTMLTextAreaElement) => {
        window.getSelection()!.modify('extend', 'backward', 'lineboundary');
        return node.value.slice(node.selectionStart, node.selectionEnd);
      });
      expect(selected).toBe(line);
    }
  });

  test('shrinks a plain draft after Backspace moves a word back to the preceding line', async ({ page }) => {
    await setupScene(page);
    const field = page.getByLabel('Your next turn');
    const line = 'Там стоял вагон номер 123';
    await fitFinalWord(field, line, '4');
    const draft = 'Поезд пришёл.\n' + line;
    await field.fill(draft);
    const height = () => field.evaluate(n => n.clientHeight);
    const original = await height();
    await field.press('4');
    expect(await height()).toBeGreaterThan(original);
    await field.press('Backspace');
    await expect(field).toHaveValue(draft);
    expect(await height()).toBe(original);
    const selected = await field.evaluate((n: HTMLTextAreaElement) => {
      window.getSelection()!.modify('extend', 'backward', 'lineboundary');
      return n.value.slice(n.selectionStart, n.selectionEnd);
    });
    expect(selected).toBe(line);
  });

  for (const nativePaint of [true, false]) test(`keeps speech colored across resizing and composition with ${nativePaint ? 'default' : 'fallback'} painting`, async ({ page }) => {
    if (!nativePaint) await page.addInitScript(() => Object.defineProperty(CSS, 'highlights', { value: undefined }));
    await setupScene(page);
    const field = page.getByLabel('Your next turn');
    await field.fill('She waited for the ferry. "Come aboard." A bell rang.');
    const mirror = page.locator('.composer-speech');
    const prose = await mirror.evaluate(el => getComputedStyle(el).color);
    const speechColor = 'rgb(168, 201, 240)'; // The seeded Dark persona color.
    for (const [width, direction] of [[393, 'ltr'], [375, 'ltr'], [375, 'rtl']] as const) {
      await page.setViewportSize({ width, height: 812 });
      await page.evaluate(dir => { document.documentElement.dir = dir; }, direction);
      await expectComposerInk(field, 'aboard', speechColor);
      await expectComposerInk(field, 'bell', prose);
    }
    await field.dispatchEvent('compositionstart');
    await expect(mirror).toHaveCount(0);
    await expect(field).toHaveCSS('color', prose);
    await field.dispatchEvent('compositionend');
    await expectComposerInk(field, 'aboard', speechColor);
  });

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

for (const browserName of ['webkit', 'chromium'] as const) {
  test(`lays out highlighted dialogue and narration on the native soft lines in ${browserName}`, async ({ playwright, browserApp }) => {
    const browser = await playwright[browserName].launch();
    try {
      const page = await browser.newPage({ baseURL: browserApp.url, locale: 'en-US', userAgent, viewport, isMobile, hasTouch, deviceScaleFactor });
      await setupScene(page);
      const field = page.getByLabel('Your next turn');
      for (const [source, scale, width] of [
        ['— Я иду. — сказала она, поднимаясь по лестнице. Там стоял вагон номер 123 и мигал фонарь.', 1.2, 191],
        ['"No." She watched the old station. "We should go." They waited in silence.', 1.1, 289],
      ] as const) {
        await field.fill(source);
        await expect(page.locator('.composer-speech')).toHaveText(source);
        const lines = await field.evaluate((node: HTMLTextAreaElement, { scale, width }) => {
          const editor = node.parentElement!;
          editor.style.setProperty('--chat-text-scale', String(scale));
          editor.style.width = `${width}px`;
          // Native hard-wrap serialization exposes the visual lines without editing the value.
          node.wrap = 'hard';
          node.name = 'wrapped-text';
          const native = String(new FormData(node.form!).get(node.name)).split('\n');
          const walker = document.createTreeWalker(editor.querySelector('.composer-speech-text')!, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          const painted: string[] = [];
          let lastTop = -Infinity;
          while (walker.nextNode()) {
            const text = walker.currentNode as Text;
            for (let i = 0; i < text.length; i++) {
              range.setStart(text, i);
              range.setEnd(text, i + 1);
              const top = range.getBoundingClientRect().top;
              if (top !== lastTop) painted.push('');
              painted[painted.length - 1] += text.data[i];
              lastTop = top;
            }
          }
          return { native: native.map(line => line.trimEnd()), painted: painted.map(line => line.trimEnd()) };
        }, { scale, width });
        expect(lines.painted).toEqual(lines.native);
      }
    } finally { await browser.close(); }
  });
}
