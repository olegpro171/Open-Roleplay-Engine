import { devices, expect, type Locator } from '@playwright/test';
import { appearanceStatusSchema } from '../../src/shared/appearance';
import { test } from './isolated-app';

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
