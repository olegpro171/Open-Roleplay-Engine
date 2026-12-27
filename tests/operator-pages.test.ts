import { expect, test } from 'vitest';
import { z } from 'zod';
import { operatorPages } from '../src/server/operator-pages.js';

const page = z.object({ cursor: z.uuid(), chunk: z.string(), nextOffset: z.number() });

test('each page can be encoded separately by a UTF-8 client without corrupting the story', () => {
  const { result, more } = operatorPages(() => 'initial');
  // The leading JSON quote puts the emoji across the 24,000-unit boundary.
  const story = 'a'.repeat(23_998) + '📚end';
  const first = page.parse(JSON.parse(result(story).content[0].text));
  const last = z.object({ chunk: z.string(), nextOffset: z.null() })
    .parse(JSON.parse(more(first.cursor, first.nextOffset).content[0].text));
  const bytes = Buffer.concat([Buffer.from(first.chunk), Buffer.from(last.chunk)]);
  expect(JSON.parse(bytes.toString()).slice(-5)).toBe('📚end');
  expect(JSON.parse(bytes.toString())).toBe(story);
});

test('large snapshots evict by total size while one oversized result remains readable', () => {
  const { result, more } = operatorPages(() => 'initial');
  const snapshot = (size: number) => page.parse(JSON.parse(result('a'.repeat(size)).content[0].text));
  const first = snapshot(4_500_000);
  const second = snapshot(4_500_000);
  expect(more(first.cursor, first.nextOffset).isError).toBe(true);
  expect(more(second.cursor, second.nextOffset).isError).toBe(false);
  const large = snapshot(9_000_000);
  expect(more(second.cursor, second.nextOffset).isError).toBe(true);
  expect(more(large.cursor, large.nextOffset).isError).toBe(false);
});
