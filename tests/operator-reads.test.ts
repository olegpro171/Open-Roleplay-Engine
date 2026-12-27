import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { summaryRequest } from '../src/core/context-plan.js';
import { sourceOf } from '../src/core/context.js';
import { defaultContextPreset, type SummaryNode, type SummaryRef } from '../src/shared/context.js';
import { newLorebook, newLoreEntry } from '../src/shared/lorebook.js';
import { operatorStatusSchema, standardOperatorPermissions } from '../src/shared/operator.js';
import { connectOperator } from './support/operator.js';
import { createStoryApp } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';

let folder: string;
let runtime: Awaited<ReturnType<typeof createStoryApp>>;
let client: Awaited<ReturnType<typeof connectOperator>>;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'ore-operator-reads-'));
  runtime = await createStoryApp({ database: join(folder, 'story.sqlite') });
  const origin = { host: 'localhost', origin: 'http://localhost' };
  const owner = await runtime.app.inject({ method: 'POST', url: '/api/setup', headers: origin, payload: { password: 'synthetic-owner' } });
  const headers = { ...origin, cookie: String(owner.headers['set-cookie']).split(';')[0] };
  const response = await runtime.app.inject({ method: 'PUT', url: '/api/application/operator', headers, payload: {
    revision: 0, settings: { enabled: true, permissions: { ...standardOperatorPermissions, edit: false } },
  } });
  const setup = operatorStatusSchema.parse(response.json()).setup;
  if (!setup) throw new Error('Missing setup');
  client = await connectOperator(setup);
});

afterEach(async () => {
  await runtime.app.close();
  await client?.close();
  rmSync(folder, { recursive: true, force: true });
});

const read = (action: string, input: object = {}, id?: string) => client.call('ore_read', { action, chatId: 'main', id, input });
const seed = (count: number) => seedTranscript(runtime.store, 0, 'main', Array.from({ length: count }, (_, i) => ({
  user: 'Player ' + (i + 1), assistant: 'Reply ' + (i + 1), complete: true,
})));

test('compact story counts surviving ordinals, reads alternative text on request and rejects stale or malformed windows', async () => {
  const { store } = runtime;
  seed(150);
  const [deleted, first] = store.readTurns('main');
  store.deleteTurn(1, deleted.id);
  const { revision, variantId } = store.writeManual('main', {
    turnId: first.id, select: false, text: 'Another possibility', requestId: randomUUID(), revision: 2,
  });
  const compact = await read('story', { fields: ['ordinal', 'user', 'assistant'], fromTurn: 1, toTurn: 2 });
  expect(compact.value).toMatchObject({ totalTurns: 149, revision, page: { hasOlder: false, hasNewer: true } });
  expect(compact.value).toHaveProperty('page.turns', [
    { ordinal: 1, user: 'Player 2', assistant: 'Reply 2' }, { ordinal: 2, user: 'Player 3', assistant: 'Reply 3' },
  ]);
  expect(JSON.stringify(compact)).not.toMatch(/Another possibility|settings|generations|variants|promptDiagnostics/);
  const selected = await read('story', { anchor: first.id, limit: 1, includeVariants: true });
  expect(selected.value).toMatchObject({ page: { turns: [{ assistant: { text: 'Reply 2' },
    variants: [{ text: 'Reply 2', manual: false }, { id: variantId, text: 'Another possibility', manual: true }] }] } });
  const alternatives = await read('story', { fromTurn: 1, toTurn: 1, fields: ['id'], includeVariants: true });
  expect(alternatives.value).toMatchObject({ page: { turns: [{ id: first.id, variants: [{ selected: true }, { selected: false }] }] } });
  const range = await read('story', { fromTurn: 80, toTurn: 100, fields: ['ordinal'] });
  expect(range.value).toHaveProperty('page.turns', Array.from({ length: 21 }, (_, i) => ({ ordinal: 80 + i })));
  expect((await read('story', { limit: 1 })).value).toMatchObject({ page: { turns: [{ ordinal: 149 }], hasNewer: false } });
  expect((await read('story', { toTurn: 11, limit: 1 })).value).toMatchObject({ page: { turns: [{ ordinal: 11 }] } });
  expect((await read('story', { fromTurn: 150 })).value).toMatchObject({ page: { turns: [], hasNewer: false } });
  expect((await read('story', { detail: 'full', limit: 1 })).value).toHaveProperty('settings.title');
  expect((await read('story', { revision: 2 })).isError).toBe(true);
  for (const input of [{ fromTurn: 4, toTurn: 2 }, { limit: 121 }, { fields: ['unknown'] }, { anchor: first.id, shift: 1 }]) {
    expect((await read('story', input)).isError).toBe(true);
  }
  expect(store.readTurns('main')[0].assistant.text).toBe('Reply 2');
  expect(store.chatHeader().revision).toBe(revision);
});

function seedMemory() {
  const { store } = runtime;
  seed(8);
  const snapshot = store.engineSnapshot();
  const refs = snapshot.turns.map(sourceOf);
  const node = (text: string, start: number, end: number, partial: Partial<SummaryNode> = {}): SummaryNode => ({
    id: randomUUID(), revision: 0, turns: refs.slice(start, end), text, level: 1, children: [], prior: [],
    approved: true, manual: false, createdAt: '', ...partial,
  });
  const ref = ({ id, revision }: SummaryRef) => ({ id, revision });
  const leaf = node('Original', 0, 2);
  const sibling = node('Sibling', 2, 4, { prior: [ref(leaf)] });
  const parent = node('Promoted', 0, 4, { level: 2, children: [ref(leaf), ref(sibling)] });
  const later = node('Later', 4, 6, { prior: [ref(parent)] });
  const candidate = node('Unapproved', 0, 2, { approved: false });
  const connection = { name: 'Local mock', model: 'story', endpoint: 'http://localhost:1/v1', contextWindow: 32000, maxOutputTokens: 500, customParameters: {} };
  const request = summaryRequest({ ...snapshot, context: {
    ...snapshot.context, preset: { ...defaultContextPreset, id: 'preset', revision: 0 },
  } }, { level: 1, turnIds: leaf.turns.map(t => t.turnId), children: [] }, connection).request;
  for (const item of [leaf, sibling, parent, later, candidate]) {
    store.sqlite.prepare('INSERT INTO summaries (id, revision, chat_id, data, fork_source_request) VALUES (?, ?, ?, ?, ?)').run(
      item.id, item.revision, 'main', JSON.stringify(item), item === leaf ? JSON.stringify(request) : null);
  }
  store.sqlite.prepare('INSERT INTO context_states VALUES (?, ?, ?)').run('main', 1, JSON.stringify({
    selected: [ref(parent), ref(later)], archivedTurnIds: refs.slice(0, 6).map(source => source.turnId),
  }));
  return { parent, leaf, later, sibling, candidate };
}

test('memory selects overlapping coverage and inspects approved versions with compact results and a full fallback', async () => {
  const { leaf, candidate } = seedMemory();
  const { store } = runtime;
  const edit = store.contexts.editSummary('main', 1, { id: leaf.id, revision: 0 }, 'Corrected');
  expect((await read('memory')).value).toMatchObject({ total: 2, staleCount: 2,
    summaries: [{ text: 'Promoted', stale: true }, { text: 'Later', stale: true }] });
  const slice = await read('memory', { fromTurn: 4, toTurn: 5, level: 2, fields: ['level', 'text', 'coverage'] });
  expect(slice.value).toHaveProperty('summaries', [{ level: 2, text: 'Promoted', coverage: { fromTurn: 1, toTurn: 4, count: 4 } }]);
  expect((await read('memory', { selectedOnly: false, limit: 1 })).value).toMatchObject({ total: 4, nextOffset: 1, summaries: [{ text: 'Corrected' }] });
  const historical = await read('memory', { includeHistorical: true, level: 1, offset: 1, limit: 1 });
  expect(historical.value).toMatchObject({ total: 4, summaries: [{ text: 'Original', latest: false }] });
  expect((await read('get_summary', {}, leaf.id)).value).toMatchObject({ summary: { ...edit, text: 'Corrected', manual: true } });
  expect((await read('get_summary', { summaryRevision: 0 }, leaf.id)).value).toMatchObject({ summary: { text: 'Original' } });
  expect((await read('get_summary', {}, candidate.id)).isError).toBe(true);
  const versions = await read('summary_versions', {}, leaf.id);
  expect(versions.value).toMatchObject({ versions: [{ revision: 1 }, { revision: 0 }] });
  expect(JSON.stringify(versions)).not.toMatch(/Corrected|Original/);
  const compared = await read('compare_summaries', { first: 0, second: 1 }, leaf.id);
  expect(compared.value).toMatchObject({ text: { first: 'Original', second: 'Corrected', changed: true } });
  expect((await read('memory', { detail: 'full' })).value).toHaveProperty('context.summaries');
  expect((await read('memory', { fromTurn: 5, toTurn: 2 })).isError).toBe(true);
});

test('knowledge lookup leaves story and lorebook searches in the language of the stored text', async () => {
  const { store } = runtime;
  const query = 'Чёрный маяк';
  seedTranscript(store, 0, 'main', [{ user: 'Где Чёрный маяк?', assistant: 'На скале.', complete: true }]);
  const id = store.saveLibrary(store.libraryRevision(), 'lorebooks', {
    ...newLorebook(), entries: [{ ...newLoreEntry('1'), keys: [query], content: 'На скале.' }],
  });
  const knowledge = await client.call('ore_help', { search: 'Lorebooks' });
  expect(knowledge.value).toMatchObject({ results: expect.arrayContaining([expect.objectContaining({ topic: 'lorebooks' })]) });
  expect((await read('search', { query })).value).toMatchObject({ total: 1, hits: [{ match: query, part: 'user' }] });
  const input = { query, kind: 'lorebooks' };
  expect(await read('search_library', input)).toMatchObject({ isError: true, value: { code: 'invalid_input', argument: 'chatId' } });
  expect((await client.call('ore_read', { action: 'search_library', input })).value).toMatchObject({
    total: 1, hits: [{ id, field: 'keys.0', excerpt: query }],
  });
});

test('a ranged search only returns summaries covering a surviving turn inside the range', async () => {
  const { leaf, sibling } = seedMemory();
  const retained = { ...leaf, id: randomUUID(), text: 'Separate journeys', turns: [leaf.turns[0], sibling.turns[0]] };
  runtime.store.sqlite.prepare('INSERT INTO summaries (id, revision, chat_id, data) VALUES (?, ?, ?, ?)')
    .run(retained.id, retained.revision, 'main', JSON.stringify(retained));
  const query = { query: 'journeys', scope: 'summaries', fromTurn: 2 };
  expect((await read('search', { ...query, toTurn: 3 })).value).toMatchObject({ total: 1 });
  expect((await read('search', { ...query, toTurn: 2 })).value).toMatchObject({ total: 0 });
});

test('summary inspection preserves historical sources, reports missing baselines and follows indirect earlier-context consumers', async () => {
  const { leaf, parent, sibling, later } = seedMemory();
  const { store } = runtime;
  store.contexts.editSummary('main', 1, { id: leaf.id, revision: 0 }, 'Amended');
  store.writeManual('main', { revision: 2, requestId: randomUUID(), text: 'A different reply', select: true, turnId: leaf.turns[0].turnId });
  const sources = await read('summary_sources', {}, leaf.id);
  expect(sources.value).toMatchObject({ turns: [
    { ordinal: 1, retained: { assistant: 'Reply 1' }, current: { assistant: 'A different reply' } },
    { ordinal: 2, retained: { assistant: 'Reply 2' }, currentMatches: true },
  ] });
  expect((await read('summary_sources', { limit: 1 }, sibling.id)).value).toMatchObject({
    turns: [{ retained: null, current: { assistant: 'Reply 3' } }], prior: [{ text: 'Original' }],
  });
  expect((await read('summary_sources', {}, parent.id)).value).toMatchObject({ children: [{ text: 'Original' }, { text: 'Sibling' }] });
  const graph = await read('summary_dependencies', { summaryRevision: 0 }, leaf.id);
  expect(graph.value).toMatchObject({ consumers: [
    { id: sibling.id, distance: 1 }, { id: parent.id, distance: 1 }, { id: later.id, distance: 2 },
  ] });
  const overview = await read('overview');
  expect(overview.value).toMatchObject({
    title: 'A new story', revision: 3, running: false, variantCount: 9, totalTurns: 8, staleCount: 2, archivedCount: 6, selectedCount: 2,
  });
  expect(JSON.stringify(overview)).not.toMatch(/Original|A different reply|Promoted|Player 1|instructions/);
  expect(store.chatHeader().revision).toBe(3);
});

test('large historical prose stays out of filtered memory, paging and overview reads', async () => {
  const { store } = runtime;
  seed(4);
  const turns = store.readTurnSources('main').slice(0, 2);
  const id = randomUUID();
  for (let revision = 0; revision < 4; revision++) {
    const node: SummaryNode = {
      id, revision, text: revision === 3 ? 'Selected' : 'Old private scene. '.repeat(22000),
      approved: true, createdAt: '', manual: revision > 0, turns, level: 1, children: [], prior: [],
    };
    store.sqlite.prepare('INSERT INTO summaries (id, revision, chat_id, data) VALUES (?, ?, ?, ?)').run(id, revision, 'main', JSON.stringify(node));
  }
  store.sqlite.prepare('INSERT INTO context_states VALUES (?, ?, ?)').run('main', 1, JSON.stringify({
    selected: [{ id, revision: 3 }], archivedTurnIds: turns.map(turn => turn.turnId),
  }));
  const selected = await read('memory');
  expect(selected.value).toMatchObject({ summaries: [{ text: 'Selected' }] });
  const metadata = await read('memory', { fields: ['id', 'revision'], includeHistorical: true });
  expect(metadata.value).toHaveProperty('summaries', [3, 2, 1, 0].map(revision => ({ id, revision })));
  expect((await read('overview')).value).toMatchObject({ totalTurns: 4, selectedCount: 1, archivedCount: 2 });
  expect((await read('memory', { detail: 'full' })).value).toHaveProperty('nextOffset');
  expect((await client.call('ore_help', { action: 'story' })).value).toMatchObject({ requiredArguments: ['chatId'] });
  expect((await client.call('ore_help', { action: 'summary_sources' })).value).toMatchObject({ requiredArguments: ['chatId', 'id'] });
});
