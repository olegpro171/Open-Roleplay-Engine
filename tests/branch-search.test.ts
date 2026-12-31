import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { BranchRegexSearch } from '../src/server/branch-search-work.js';
import { branchSearchPageSize, branchSearchQuerySchema, type BranchSearchPage } from '../src/shared/branch-search.js';
import { defaultContextPreset } from '../src/shared/context.js';
import type { SummaryFile } from '../src/shared/summary-file.js';
import { createStoryApp } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'ore-branch-search-'));
  const { app, store } = await createStoryApp({ database: join(directory, 'state.sqlite') });
  cleanup.push(async () => { try { await app.close(); } finally { rmSync(directory, { recursive: true, force: true }); } });
  const origin = { host: 'localhost', origin: 'http://localhost' };
  const setup = await app.inject({ method: 'POST', url: '/api/setup', headers: origin, payload: { password: 'synthetic-search-password' } });
  const headers = { ...origin, cookie: String(setup.headers['set-cookie']).split(';')[0] };
  const contextPresetId = store.saveLibrary(store.libraryRevision(), 'contexts', defaultContextPreset);
  const branch = store.createChat({ title: 'The ferry', targetInputTokens: 10_000, connectionId: null,
    promptId: 'default', characterId: null, personaId: null, contextPresetId });
  const request = (payload: object, target: string = branch) => app.inject({ method: 'POST', url: `/api/chats/${target}/search`, headers, payload });
  const search = async (payload: object, target: string = branch) => {
    const response = await request(payload, target);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<BranchSearchPage>();
  };
  return { app, store, branch, request, search };
}

it('finds literal occurrences in exact branch text and approved summary revisions with their saved authority', async () => {
  const { store, branch, search } = await fixture();
  seedTranscript(store, store.chatHeader(branch).revision, branch, [
    { user: '🗝 КЛЮЧ[.*] and ключ[.*].', assistant: 'A traveler waits.', complete: true },
    { user: '', assistant: 'Another crossing.', complete: true },
    { user: 'Have you seen the key?', assistant: 'Take this Ключ[.*].', complete: true },
  ]);
  const [first, second, third] = store.readTurnSources(branch);
  const revision = store.chatHeader(branch).revision;
  const file = store.contexts.exportSummaries(branch, revision).file;
  const node = (text: string, turns: typeof file.summaries[number]['turns']): SummaryFile['summaries'][number] => ({
    id: randomUUID(), revision: 0, level: 1, children: [], prior: [], text, turns, manual: false,
  });
  const leaf = node('Ключ[.*] was red.', [first]);
  const nextLeaf = { ...leaf, revision: 1, text: 'Ключ[.*] was amber.', manual: true };
  const otherLeaf = node('Another clue.', [second]);
  const earlier = node('Prior Ключ[.*].', [first]);
  const correction = node('Reviewed Ключ[.*].', [first]);
  const root = { ...node('Ключ[.*] crossed the river.', [first, second]), level: 2,
    children: [nextLeaf, otherLeaf], prior: [earlier], corrections: [correction] };
  const unplaced = node('Lost source Ключ[.*].', [{ ...third, turnId: 'deleted-original' }]);
  file.summaries = [leaf, nextLeaf, otherLeaf, root, earlier, correction, unplaced];
  file.selected = [{ id: root.id, revision: root.revision }];
  file.archivedTurnIds = [first.turnId, second.turnId];
  const preview = store.contexts.importSummaries(branch, revision, file);
  store.contexts.importSummaries(branch, revision, file, preview.token);

  // The matcher must never inspect unselected swipes, unapproved review candidates or another branch.
  store.sqlite.prepare('INSERT INTO response_variants (id, turn_id, text, source_revision, generation_id, created_at) VALUES (?, ?, ?, 1, NULL, ?)').run(randomUUID(), third.turnId, 'OTHER CONTENT KEY', '');
  const candidate = { ...nextLeaf, id: randomUUID(), text: 'OTHER CONTENT KEY', createdAt: '', approved: false };
  store.sqlite.prepare('INSERT INTO summaries (id, revision, chat_id, data) VALUES (?, ?, ?, ?)').run(candidate.id, 1, branch, JSON.stringify(candidate));
  seedTranscript(store, store.chatHeader('main').revision, 'main', [{ user: 'OTHER CONTENT KEY', assistant: '', complete: false }]);
  const unchangedRevision = store.chatHeader(branch).revision;
  const query = 'ключ[.*]';
  const latest = await search({ query });
  expect(latest.hits.map(hit => hit.kind === 'turn' ? hit.firstTurn : `L${hit.level}`)).toEqual([1, 1, 3, 'L1', 'L1', 'L1', 'L1', 'L2']);
  expect(latest.hits.some(hit => hit.kind === 'summary' && !hit.latest)).toBe(false);
  const page = await search({ query, includeHistorical: true });
  expect(page.totalTurns).toBe(3);
  expect(page.total).toBe(9);
  expect(page.hits.filter(hit => hit.kind === 'turn')).toMatchObject([
    { id: first.turnId, part: 'user', status: 'archived', firstTurn: 1, match: 'КЛЮЧ[.*]', start: 3, end: 11 },
    { id: first.turnId, part: 'user', status: 'archived', firstTurn: 1, match: 'ключ[.*]', start: 16, end: 24 },
    { id: third.turnId, part: 'assistant', status: 'active', firstTurn: 3, match: 'Ключ[.*]' },
  ]);
  const summaries = page.hits.filter(hit => hit.kind === 'summary');
  expect(summaries).toHaveLength(6);
  expect(summaries.find(hit => hit.after.includes('red'))).toMatchObject({ status: 'retained', latest: false, revision: 0 });
  expect(summaries.find(hit => hit.after.includes('amber'))).toMatchObject({ status: 'archived', latest: true, revision: 1 });
  expect(summaries.find(hit => hit.before.includes('Reviewed'))).toMatchObject({ status: 'archived' });
  expect(summaries.find(hit => hit.before.includes('Prior'))).toMatchObject({ status: 'retained' });
  expect(summaries.find(hit => hit.level === 2)).toMatchObject({ status: 'active', firstTurn: 1, lastTurn: 2 });
  expect(summaries.at(-2)).toMatchObject({ status: 'retained', firstTurn: 0, lastTurn: 0 });
  expect(page.summarySpans.filter(span => span.level === 2)).toMatchObject([{ firstTurn: 1, lastTurn: 2, count: 1 }]);
  expect(page.summarySpans.find(span => !span.firstTurn)).toMatchObject({ firstResult: 7, count: 1 });
  const overview = await search({ query: '', scope: 'turns' });
  expect(overview.total).toBe(0);
  expect(overview.totalTurns).toBe(3);
  expect(overview.summarySpans).toHaveLength(6);
  expect(overview.summarySpans.every(span => span.count === 0)).toBe(true);
  expect((await search({ query, matchCase: true })).hits).toEqual([page.hits[1]]);
  const expression = 'ключ\\[\\.\\*\\]';
  expect(await search({ query: expression, regex: true, wholeWord: true, includeHistorical: true })).toEqual(page);
  expect((await search({ query: expression, regex: true, matchCase: true })).hits).toEqual([page.hits[1]]);
  expect((await search({ query, scope: 'summaries', status: 'archived' })).hits).toEqual(summaries.filter(hit => hit.status === 'archived'));
  expect((await search({ query: 'OTHER CONTENT KEY' })).total).toBe(0);
  expect((await search({ query: 'OTHER CONTENT KEY' }, 'main')).hits).toMatchObject([{ kind: 'turn', part: 'user' }]);
  expect(store.chatHeader(branch).revision).toBe(unchangedRevision);
});

it('matches whole words using Unicode boundaries on both sides of the match', async () => {
  const { branch, store, search } = await fixture();
  seedTranscript(store, store.chatHeader(branch).revision, branch, [
    { user: 'КЛЮЧ, ключ! ключик сверхключ ключ_2', assistant: 'Mira, admiral, Mira2, Mira’s key.', complete: true },
    { user: 'Café café cafe. 🪶bar — foobar, barista, bar.', assistant: '', complete: true },
  ]);
  expect((await search({ query: 'ключ' })).total).toBe(5);
  expect((await search({ query: 'ключ', wholeWord: true })).hits.map(hit => hit.match)).toEqual(['КЛЮЧ', 'ключ']);
  expect((await search({ query: 'mira', wholeWord: true })).hits.map(hit => hit.match)).toEqual(['Mira', 'Mira']);
  expect((await search({ query: 'cafe', wholeWord: true })).hits.map(hit => hit.after)).toEqual(['. 🪶bar — foobar, barista, bar.']);
  expect((await search({ query: 'bar', wholeWord: true })).hits.map(hit => hit.start)).toEqual([19, 42]);
});

it('finds regex text ranges and skips empty matches', async () => {
  const { branch, store, search } = await fixture();
  seedTranscript(store, store.chatHeader(branch).revision, branch, [
    { user: '🪶Mira took Key7, key42, and monkey2.', assistant: 'She checked KEYS and the key\\d+ label.', complete: true },
  ]);
  const query = 'key\\d+';
  expect((await search({ query })).hits.map(hit => hit.match)).toEqual([query]);
  const matches = await search({ query, regex: true });
  expect(matches.hits.map(({ match, start, end }) => ({ match, start, end }))).toEqual([
    { match: 'Key7', start: 12, end: 16 },
    { match: 'key42', start: 18, end: 23 },
    { match: 'key2', start: 32, end: 36 },
  ]);
  expect((await search({ query, regex: true, wholeWord: true, matchCase: true })).hits).toEqual([matches.hits[1]]);
  const alternatives = await search({ query: 'Mira|key42', regex: true, wholeWord: true });
  expect(alternatives.hits.map(hit => hit.match)).toEqual(['Mira', 'key42']);
  expect((await search({ query: '^|Key7|$', regex: true, matchCase: true })).hits).toEqual([matches.hits[0]]);
  expect((await search({ query: '(?=.)', regex: true })).total).toBe(0);
  expect((await search({ query: '', regex: true })).total).toBe(0);
});

it('validates regex syntax and match flags at the search endpoint', async () => {
  const { request } = await fixture();
  for (const query of ['[', 'key)|(?:Mira']) {
    const response = await request({ query, regex: true, wholeWord: true });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_search_regex', localized: { key: 'search.invalid_regex' } });
  }
  expect((await request({ query: 'key', regex: 'yes' })).statusCode).toBe(400);
  expect((await request({ query: 'key', wholeWord: 1 })).statusCode).toBe(400);
});

it('bounds dense matches and the full-branch map, pages exact offsets and rejects old revisions', async () => {
  const { branch, store, search, request, app } = await fixture();
  const turnCount = 180, repeats = 50;
  seedTranscript(store, store.chatHeader(branch).revision, branch, Array.from({ length: turnCount }, () => ({
    user: '🪶+'.repeat(repeats), assistant: '', complete: true,
  })));
  const query = { query: '+', mapBins: 6 };
  const page = await search(query);
  expect(page.total).toBe(turnCount * repeats);
  expect(page.hits).toHaveLength(branchSearchPageSize);
  expect(page.map).toHaveLength(6);
  expect(page.map.at(-1)).toMatchObject({ firstTurn: 151, lastTurn: 180, count: 1500, firstResult: 7500 });
  const mapJump = await search({ ...query, revision: page.revision, offset: page.map[5].firstResult });
  expect(mapJump.hits[0]).toMatchObject({ firstTurn: 151, start: 2, end: 3 });
  const next = await search({ ...query, revision: page.revision, offset: page.hits.length });
  expect(next.hits[0]).toMatchObject({ firstTurn: 1, start: 62, end: 63 });
  expect(await search({ ...query, query: '\\+', regex: true, revision: page.revision, offset: page.hits.length })).toEqual(next);
  const beyond = await search({ ...query, offset: 1_000_000 });
  expect(beyond.hits.at(-1)).toMatchObject({ firstTurn: 180, start: 149, end: 150 });
  expect((await request({ query: '', mapBins: 0 })).statusCode).toBe(400);
  expect((await request({ query: 'A'.repeat(257) })).statusCode).toBe(400);
  expect((await request({ query: '+', extra: 1 })).statusCode).toBe(400);
  expect((await request(query, 'missing')).statusCode).toBe(404);
  expect((await app.inject({ method: 'POST', url: `/api/chats/${branch}/search`,
    headers: { host: 'localhost', origin: 'http://localhost' }, payload: query })).statusCode).toBe(401);
  const [first] = store.readTurnSources(branch);
  store.editPart(page.revision, first.turnId, 'user', 'Waves break.', branch);
  expect((await request({ ...query, revision: page.revision, offset: 20 })).statusCode).toBe(409);
  expect((await request({ ...query, query: '\\+', regex: true, revision: page.revision, offset: 20 })).statusCode).toBe(409);
  expect((await search(query)).total).toBe(page.total - repeats);
});

it('stops disconnected and expired regex reads and frees their slots for the next search', async () => {
  const { branch, store } = await fixture();
  const revision = seedTranscript(store, store.chatHeader(branch).revision, branch, [
    { user: 'The keeper took key42.', assistant: '', complete: false },
  ]);
  const reader = new BranchRegexSearch();
  const controller = new AbortController();
  const query = branchSearchQuerySchema.parse({ query: 'key\\d+', regex: true, revision });
  const read = (signal = new AbortController().signal) => reader.read(store.sqlite, branch, query, signal);
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const cancelled = expect(read(controller.signal)).rejects.toMatchObject({ code: 'search_cancelled' });
      const expired = expect(read()).rejects.toMatchObject({ code: 'search_regex_timeout' });
      await expect(read()).rejects.toMatchObject({ code: 'search_regex_busy' });
      controller.abort();
      vi.runOnlyPendingTimers();
      await Promise.all([cancelled, expired]);
    } finally { vi.useRealTimers(); }
    await expect(read()).resolves.toMatchObject({ revision, total: 1, hits: [{ match: 'key42' }] });
  } finally { reader.close(); }
});

it('preserves disjoint locations within a crowded map slot and refuses inconsistent saved replies', async () => {
  const { branch, store, search, request } = await fixture();
  const turns = Array.from({ length: 64 }, (_, i) => ({
    user: '', assistant: [2, 29].includes(i) ? 'A bell rings.' : 'Quiet.', complete: true,
  }));
  seedTranscript(store, store.chatHeader(branch).revision, branch, turns);
  const query = { query: 'bell', mapBins: 2 };
  const page = await search(query);
  expect(page.map).toMatchObject([{ firstTurn: 3, lastTurn: 30, slotFirstTurn: 1, slotLastTurn: 32, runs: [{ first: 3, last: 3, firstResult: 0, count: 1 }, { first: 30, last: 30, firstResult: 1, count: 1 }] }]);
  const id = page.hits[0].id;
  store.sqlite.prepare("UPDATE turns SET assistant_text = 'Unsaved bell' WHERE id = ?").run(id);
  expect((await request(query)).json()).toMatchObject({ code: 'invalid_response_variant' });
  expect(() => store.readTurns(branch)).toThrow(expect.objectContaining({ code: 'invalid_response_variant' }));
});

it('keeps the final map target usable and its result address exact on uneven branch lengths', async () => {
  const { branch, store, search } = await fixture();
  seedTranscript(store, store.chatHeader(branch).revision, branch, Array.from({ length: 553 }, (_, index) => {
    const ordinal = index + 1;
    const user = ordinal === 1 ? '+'.repeat(21) : [530, 531, 553].includes(ordinal) ? '+' : '';
    return { user, assistant: 'Quiet.', complete: true };
  }));
  const query = { query: '+', mapBins: 24 };
  const page = await search(query);
  expect(page.map).toHaveLength(3);
  const last = page.map.at(-1)!;
  expect(last).toMatchObject({ firstTurn: 531, lastTurn: 553, slotFirstTurn: 531, slotLastTurn: 553,
    firstResult: 22, count: 2, runs: [{ first: 531, last: 531 }, { first: 553, last: 553 }] });
  expect(page.map.every(bin => [23, 24].includes(bin.slotLastTurn - bin.slotFirstTurn + 1))).toBe(true);
  const destination = await search({ ...query, revision: page.revision, offset: last.firstResult });
  expect(destination.hits.map(hit => hit.firstTurn)).toEqual([531, 553]);
});

it('locates each adjacent matching turn after several hits in both parts of the same turn', async () => {
  const { branch, store, search } = await fixture();
  seedTranscript(store, store.chatHeader(branch).revision, branch, [
    { user: 'bell bell', assistant: 'bell', complete: true },
    { user: 'a bell', assistant: 'bell again', complete: true },
    { user: '', assistant: 'last bell', complete: true },
  ]);
  const page = await search({ query: 'bell', mapBins: 1 });
  expect(page.map[0].runs).toEqual([{ first: 1, last: 3, count: 6, firstResult: 0, nextResults: [3, 5] }]);
  expect(page.map[0].runs[0].nextResults?.map(index => page.hits[index].firstTurn)).toEqual([2, 3]);
});
