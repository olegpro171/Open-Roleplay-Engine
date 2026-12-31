import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import type { Store } from '../src/persistence/store.js';
import { openStoryStore } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';

type RequestFields = { recordedAt?: string; body?: string } | null;

function attempts(store: Store) {
  seedTranscript(store, 0, 'main', [
    { user: 'Arrival', assistant: 'The door opens.', complete: true },
    { user: 'Look inside', assistant: 'An empty room.', complete: true },
  ]);
  const [first, second] = store.readTurns('main');
  const db = store.sqlite;
  db.exec("INSERT INTO context_jobs VALUES ('job', 'main', 'job-request', '{}', '{}')");
  const story = db.prepare(`INSERT INTO generations
    (id, chat_id, request_id, command, turn_id, status, source_revision, request, partial_text, created_at, updated_at)
    VALUES (?, 'main', ?, '{}', ?, ?, 1, ?, '', ?, ?)`);
  const guidance = db.prepare(`INSERT INTO guidance_operations
    (chat_id, id, fingerprint, turn_id, ordinal, source_revision, guide_version, status, request)
    VALUES ('main', ?, 'edit', ?, 1, 1, 0, ?, ?)`);
  const memory = db.prepare("INSERT INTO context_steps (id, job_id, data) VALUES (?, 'job', ?)");
  return {
    story(id: string, createdAt: string, request: RequestFields) {
      story.run(id, id, second.id, request ? 'succeeded' : 'cancelled', request && JSON.stringify(request), createdAt, createdAt);
    },
    guidance(id: string, request: RequestFields) {
      guidance.run(id, first.id, request ? 'unchanged' : 'cancelled', request && JSON.stringify(request));
    },
    memory(id: string, createdAt: string, request: RequestFields) {
      memory.run(id, JSON.stringify({ createdAt, status: 'saved', operation: { level: 1 }, request }));
    },
  };
}

test('pages tied attempts across sources and resolves only visible requests in the selected branch', () => {
  const store = openStoryStore(':memory:');
  try {
    const add = attempts(store);
    const earlier = '2026-01-01T00:00:00.000Z';
    const tied = '2026-01-01T00:01:00.000Z';
    const later = '2026-01-01T00:02:00.000Z';
    add.story('z', tied, {}); // Legacy requests fall back to creation time.
    add.story('a', earlier, { recordedAt: tied });
    add.guidance('a', { recordedAt: tied });
    add.guidance('z', { recordedAt: tied });
    add.memory('z', tied, { recordedAt: later });
    add.memory('a', tied, { recordedAt: later });
    add.story('cancelled', later, null);
    add.guidance('undated', {});
    add.guidance('not-sent', null);
    add.memory('reused', later, null);

    const first = store.requestHistory('main', { page: 1, limit: 3, selected: 'memory:a' });
    expect(first).toMatchObject({
      page: 1, totalPages: 3,
      items: [
        { id: 'generation:cancelled', requestAvailable: false, status: 'cancelled' },
        { id: 'generation:a', createdAt: tied, turnOrdinal: 2 },
        { id: 'generation:z', createdAt: tied, turnOrdinal: 2 },
      ],
      selected: { id: 'memory:a', kind: 'extract', resultStatus: 'saved' },
    });
    const next = store.requestHistory('main', { page: 2, limit: 3, selected: 'guidance:a' });
    expect(next.items.map(item => item.id)).toEqual(['guidance:z', 'guidance:a', 'memory:a']);
    expect(next.selected).toEqual(next.items[1]);
    expect(next.selected).toMatchObject({ turnOrdinal: 1, resultStatus: 'unchanged' });
    expect(next.items[2]).toEqual(first.selected);
    expect(store.requestHistory('main', { page: 99, limit: 3, selected: 'memory:reused' })).toMatchObject({
      page: 3, totalPages: 3, selected: null,
      items: [{ id: 'memory:z', createdAt: tied }, { id: 'guidance:undated', createdAt: null }],
    });
    const { id } = store.importBranch('main', {
      requestId: 'sibling', name: 'Other', turns: [{ user: 'Elsewhere', assistant: 'Quiet.', complete: true }],
    });
    for (const selected of ['generation:a', 'memory:a', 'guidance:a']) {
      expect(store.requestHistory(id, { page: 3, limit: 3, selected })).toEqual({
        page: 1, totalPages: 1, items: [], selected: null,
      });
    }
  } finally { store.close(); }
});

test.each([false, true])('decodes only page and selection payloads (query statistics: %s)', analyze => {
  const store = openStoryStore(':memory:');
  const native = new Database(':memory:');
  try {
    const add = attempts(store);
    for (let i = 0; i < 30; i++) {
      const id = String(i);
      const recordedAt = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
      add.story(id, recordedAt, { recordedAt, body: 'story' });
      add.guidance(id, { recordedAt, body: 'guidance' });
      add.memory(id, recordedAt, { recordedAt });
    }

    // Delegate to SQLite on a second connection so we can observe which JSON documents
    // the real queries decode, independent of timings or the wording of query plans.
    const decoded = new Set<string>();
    for (const name of ['json_extract', 'json_type']) {
      const read = native.prepare(`SELECT ${name}(?, ?)`).pluck();
      store.sqlite.function(name, { deterministic: true }, (data: string | null, path: string) => {
        if (data !== null) decoded.add(data);
        return read.get(data, path);
      });
    }
    if (analyze) store.sqlite.exec('ANALYZE');
    for (const selected of ['generation:0', 'guidance:0', 'memory:0']) {
      decoded.clear();
      const page = store.requestHistory('main', { page: 10, limit: 3, selected });
      expect(page.items.map(item => item.id)).toEqual(['generation:20', 'guidance:20', 'memory:20']);
      expect(page.selected?.id).toBe(selected);
      expect(decoded.size).toBeLessThanOrEqual(4);
    }
  } finally {
    store.close();
    native.close();
  }
});
