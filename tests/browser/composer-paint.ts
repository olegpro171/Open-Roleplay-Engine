import { expect, type Locator } from '@playwright/test';
import sharp from 'sharp';

/** Runs in the page. A quote may wrap or sit inside a scrolled textarea. */
export function composerTextBounds(field: Element, phrase: string) {
  const text = field.parentElement?.querySelector('.composer-speech-text')?.firstChild;
  if (!(text instanceof Text)) throw new Error('Expected highlighted composer text');
  const start = text.data.lastIndexOf(phrase);
  if (start < 0) throw new Error(`Missing composer text: ${phrase}`);
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, start + phrase.length);
  const bounds = range.getBoundingClientRect();
  const port = (field.closest('.composer-scrollport') ?? field).getBoundingClientRect();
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
