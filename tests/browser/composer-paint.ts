import { expect, type Locator } from '@playwright/test';
import sharp from 'sharp';

export type MeasurableTextarea = HTMLTextAreaElement & {
  createValueRange?(start: number, end: number): { getBoundingClientRect(): DOMRect; disconnect(): void };
};

/** Runs in the page. A quote may wrap or sit inside a scrolled textarea. */
export function composerTextBounds(field: MeasurableTextarea, phrase: string) {
  const start = field.value.lastIndexOf(phrase);
  if (start < 0) throw new Error(`Missing composer text: ${phrase}`);
  let bounds: DOMRect;
  if (field.createValueRange) {
    const range = field.createValueRange(start, start + phrase.length);
    bounds = range.getBoundingClientRect();
    range.disconnect();
  } else {
    const text = field.parentElement?.querySelector('.composer-speech-text')?.firstChild;
    if (!(text instanceof Text) || text.data !== field.value) throw new Error('Expected matching composer text');
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + phrase.length);
    bounds = range.getBoundingClientRect();
  }
  const port = field.getBoundingClientRect();
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    visible: bounds.top >= port.top && bounds.bottom <= port.bottom };
}

/** Verify the color of visible glyphs, including speech clipped on a scrolled line. */
export async function expectComposerInk(field: Locator, phrase: string, color: string) {
  const rgb = color.match(/\d+/g)!.map(Number);
  await expect.poll(async () => {
    const { visible, ...clip } = await field.evaluate(composerTextBounds, phrase);
    if (!visible) return false;
    const screenshot = await field.page().screenshot({ clip, scale: 'css', caret: 'hide' });
    const pixels = await sharp(screenshot).removeAlpha().raw().toBuffer();
    for (let i = 0; i < pixels.length; i += 3) {
      if (rgb.every((channel, c) => Math.abs(pixels[i + c] - channel) <= 2)) return true;
    }
    return false;
  }, { message: `Expected ${phrase} to be visible in ${color}` }).toBe(true);
}
