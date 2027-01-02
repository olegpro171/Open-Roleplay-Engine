import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { libraryKindSchema, type LibrarySnapshot } from '../src/shared/library.js';
import { newLorebook, newLoreEntry } from '../src/shared/lorebook.js';
import { createStoryApp } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';

test('workspace index omits record bodies and a requested section retains complete editable data', async () => {
  const { app, store } = await createStoryApp({ database: ':memory:' });
  try {
    const host = { host: 'localhost', origin: 'http://localhost' };
    const session = await app.inject({ method: 'POST', url: '/api/session', headers: host, payload: {} });
    const headers = { ...host, cookie: String(session.headers['set-cookie']).split(';')[0] };
    const description = 'Private synthetic story '.repeat(400);
    store.saveLibrary(store.libraryRevision(), 'characters', {
      name: 'Caretaker', description, personality: '', scenario: '', first_mes: 'Welcome', mes_example: '',
    });
    const persona = { name: 'Sailor', description: 'Private synthetic persona' };
    const personaId = store.saveLibrary(store.libraryRevision(), 'personas', { ...persona, speechColor: '#123abc' });
    store.saveLibrary(store.libraryRevision(), 'lorebooks', {
      ...newLorebook(), entries: [{ ...newLoreEntry('harbor'), content: 'Private synthetic lore' }],
    });
    store.saveLibrary(store.libraryRevision(), 'connections', {
      name: 'Mock', endpoint: 'http://localhost:1234/v1', model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 100, customParameters: {},
    }, undefined, 'synthetic-saved-key');
    const get = (url: string, encoding = 'identity') => app.inject({ method: 'GET', url, headers: { ...headers, 'accept-encoding': encoding } });
    const index = await get('/api/library?view=index');
    expect(index.statusCode).toBe(200);
    expect(index.json().characters[0]).toMatchObject({ name: 'Caretaker' });
    expect(index.body).not.toContain('Private synthetic');
    expect(index.body).not.toContain('"blocks"');
    expect(index.body).not.toContain('localhost:1234');
    expect(index.json().characters[0]).not.toHaveProperty('speechColor');
    expect(index.json().personas[0].speechColor).toBe('#123abc');
    const full: LibrarySnapshot = (await get('/api/library')).json();
    expect(index.rawPayload.length).toBeLessThan(JSON.stringify(full).length / 2);
    for (const kind of libraryKindSchema.options) {
      const response = await get('/api/library?view=' + kind);
      expect(response.body).not.toContain('synthetic-saved-key');
      const section = response.json();
      expect(section.records).toEqual({ [kind]: full[kind] });
      expect(section.dates).toEqual(full.dates);
      expect(section.builtinPresets).toEqual(full.builtinPresets);
      if (kind === 'characters' || kind === 'personas') {
        expect(section.participantTextTokens).toEqual(Object.fromEntries(full[kind].map(({ id }) => [id, full.participantTextTokens?.[id]])));
      } else expect(section).not.toHaveProperty('participantTextTokens');
      if (kind === 'prompts') expect(section.promptTextTokens).toEqual(full.promptTextTokens);
      else expect(section).not.toHaveProperty('promptTextTokens');
    }
    const cached = await get('/api/library?view=index&knownRevision=' + full.revision, 'gzip');
    expect(cached.json()).toMatchObject({ unchanged: true, chats: full.chats });
    expect(cached.headers['content-encoding']).toBeUndefined();
    expect((await get('/api/library?view=participants')).json().characters[0].description).toBe(description);
    expect((await get('/api/library?view=unknown')).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/library?view=index', headers: host })).statusCode).toBe(401);

    // Null is a command to clear a color. The saved field is then absent.
    store.saveLibrary(full.revision, 'personas', { ...persona, speechColor: null }, personaId);
    const changed = await get('/api/library?view=index&knownRevision=' + full.revision);
    expect(changed.json().personas[0]).not.toHaveProperty('speechColor');
    seedTranscript(store, store.chatHeader().revision, 'main', [{ user: 'Hello', assistant: description, complete: true }]);
    for (const url of ['/api/library?view=characters', '/api/chats/main/story']) {
      const plain = await get(url, 'gzip;q=0, *;q=1');
      expect(plain.headers['content-encoding']).toBeUndefined();
      const compressed = await get(url, 'br, gzip');
      expect(compressed.headers['content-encoding']).toBe('gzip');
      expect(compressed.headers.vary).toContain('Accept-Encoding');
      expect(compressed.rawPayload.length).toBeLessThan(plain.rawPayload.length);
      expect(gunzipSync(compressed.rawPayload).toString()).toBe(plain.body);
    }
  } finally { await app.close(); }
});
