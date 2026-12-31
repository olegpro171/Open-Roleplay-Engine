import { expect, test } from 'vitest';
import { fullRefresh } from '../src/web/workspace/sync/refresh-queue';
import { StoryReadCoordinator, type PageRequest } from '../src/web/workspace/sync/story-read-coordinator';

function fixture() {
  const visible: (PageRequest['kind'] | null)[] = [];
  const reads = new StoryReadCoordinator(page => visible.push(page?.kind ?? null));
  return { visible, reads };
}

test('only the latest page can release pending changes, including resume and settings reads', () => {
  const { reads, visible } = fixture();
  const initial = reads.beginRefresh({ scope: { library: true } });
  if (!initial) throw new Error('Expected initial refresh');
  const older = reads.beginPage('history');
  expect(reads.isCurrent(initial)).toBe(false);
  expect(reads.beginRefresh({ scope: { appearance: true }, resume: 'initial' })).toBeNull();
  const latest = reads.beginPage('latest');
  expect(older.controller.signal.aborted).toBe(true);
  expect(reads.finishPage(older)).toBeNull();
  expect(reads.isCurrent(latest)).toBe(true);
  expect(reads.refreshPending).toBe(true);
  expect(reads.beginRefresh({ scope: { story: true, tools: true } })).toBeNull();
  expect(reads.finishPage(latest)).toEqual({ scope: { story: true, appearance: true, tools: true }, resume: 'initial' });
  expect(reads.refreshPending).toBe(false);
  expect(visible).toEqual(['history', 'latest', null]);
});

test('cancelling a search discards its result but drains deferred updates once', () => {
  const { reads } = fixture();
  const search = reads.beginPage('search');
  reads.beginRefresh({ scope: { 'chat-defaults': true } });
  search.controller.abort();
  expect(reads.isCurrent(search)).toBe(false);
  expect(reads.finishPage(search)?.scope).toEqual({ 'chat-defaults': true });
  expect(reads.finishPage(search)).toBeNull();
  expect(reads.finishPage(reads.beginPage('history'), true)?.scope).toEqual(fullRefresh);
});

test('a page conflict reconciles Story even when only an unrelated setting was queued', () => {
  const { reads } = fixture();
  const page = reads.beginPage('history');
  reads.beginRefresh({ scope: { appearance: true }, resume: 'initial' });
  const next = reads.finishPage(page, true);
  expect(next).toMatchObject({ scope: { story: true, library: true, appearance: true }, resume: 'initial' });
  expect(reads.refreshPending).toBe(false);
  expect(reads.finishPage(page, true)).toBeNull();
});

test('a command can supersede paging or a refresh without the late response reclaiming the screen', () => {
  const { reads, visible } = fixture();
  const history = reads.beginPage('history');
  reads.beginRefresh({ scope: { library: true }, resume: 'retry' });
  const pending = reads.retire();
  expect(pending).toEqual({ scope: { library: true }, resume: 'retry' });
  expect(history.controller.signal.aborted).toBe(true);
  const next = pending && reads.beginRefresh(pending);
  if (!next) throw new Error('Expected follow-up read');
  expect(reads.finishPage(history, true)).toBeNull();
  expect(reads.isCurrent(next)).toBe(true);
  reads.retire();
  expect(reads.isCurrent(next)).toBe(false);
  expect(visible).toEqual(['history', null]);
});
