import { expect, test } from 'vitest';
import { RecentReads } from '../src/web/workspace/sync/retained-reads';

test('recent reads bound entry count and drop superseded values that exceed the retention budget', () => {
  const cache = new RecentReads<{ text: string }>(2, 60);
  cache.save('one', { text: 'first' });
  cache.save('two', { text: 'second' });
  cache.save('three', { text: 'third' });
  expect(cache.get('one')).toBeUndefined();
  expect(cache.get('two')).toEqual({ text: 'second' });
  cache.save('two', { text: 'x'.repeat(100) });
  expect(cache.get('two')).toBeUndefined();
  expect(cache.get('three')).toEqual({ text: 'third' });
});
