import { createStoryApp } from './support/story-fixture.js';
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Provider } from '../src/provider/openai.js';
import type { RequestPreview } from '../src/shared/contracts.js';
import { newLorebook, newLoreEntry } from '../src/shared/lorebook.js';
import fixtures from './fixtures/lorebooks.json';
import { cardPng, quadrantPicture } from './support/pictures.js';

const disposers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of disposers.splice(0)) await dispose(); });
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Expected a synthetic fixture record.');
  return value;
}
const idResponse = z.object({ id: z.string() });
const errorResponse = z.object({ code: z.string(), message: z.string() });
const connection = { name: 'Synthetic API', endpoint: 'http://localhost:1234/v1', model: 'synthetic-api', contextWindow: 100_000, maxOutputTokens: 100, customParameters: {} };
const characterFields = { name: 'API keeper', description: 'Keeper of the tower.', personality: '', scenario: '', first_mes: '', mes_example: '' };
const syntheticSecret = 'SYNTHETIC-LORE-API-CREDENTIAL-NEVER-EXPOSE';

async function fixture() {
  const calls: RequestPreview[] = [];
  const provider: Provider = { async stream(request, _key, _signal, onText) {
    calls.push(structuredClone(request));
    onText('The synthetic keeper responds.');
    return { finishReason: 'stop' };
  } };
  const instance = await createStoryApp({ database: ':memory:', provider });
  disposers.push(() => instance.app.close());
  const setup = await instance.app.inject({ method: 'POST', url: '/api/setup', headers: { host: 'localhost', origin: 'http://localhost' }, payload: { password: 'synthetic-lore-api-password' } });
  expect(setup.statusCode).toBe(200);
  const cookie = String(setup.headers['set-cookie']).split(';')[0];
  const headers = { host: 'localhost', origin: 'http://localhost', cookie };
  const request = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) => instance.app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
  return { ...instance, request, headers, calls };
}

describe('authenticated lorebook API', () => {
  it('reviews the exact downloadable snapshot without restoring foreign controls or local identities', async () => {
    const f = await fixture();
    const source = { spec: 'chara_card_v3', data: { ...characterFields, extensions: { secret_extension: syntheticSecret },
      character_book: { entries: [
        { keys: ['tower'], enabled: true, insertion_order: 2, content: '@@activate_only_after 3\nA tower.', position: '10' },
        { keys: ['gate'], enabled: true, insertion_order: 1, content: '@@position scenario\nThe gate.', extensions: { group: 'foreign' } },
      ] },
    } };
    const base64 = cardPng(await quadrantPicture(), source).toString('base64');
    const saved = await f.request('POST', '/api/library/import', {
      kind: 'characters', revision: f.store.libraryRevision(), requestId: randomUUID(), base64,
    });
    const { ids: [characterId], books: [{ id: bookId }] } = z.object({ ids: z.array(z.string()), books: z.array(idResponse) }).parse(saved.json());
    const before = f.store.libraryRevision();
    for (const [kind, id] of [['characters', characterId], ['lorebooks', bookId]]) {
      const url = `/api/library/${kind}/${id}/export`;
      const response = await f.request('GET', url + '?review=true');
      const review = z.object({ value: z.unknown(), diagnostics: z.array(z.object({ code: z.string() })) }).parse(response.json());
      expect(review.value).toEqual((await f.request('GET', url)).json());
      const codes = review.diagnostics.map(d => d.code);
      expect(codes).toEqual(expect.arrayContaining(['archive_omitted', 'export_directives', 'export_placement', 'export_unplaced']));
      expect(codes.includes('picture_omitted')).toBe(kind === 'characters');
      expect(response.body).not.toContain(syntheticSecret);
      expect(response.body).not.toContain('foreign');
      expect(JSON.stringify(review.value)).not.toContain(bookId);
      expect(JSON.stringify(review.value)).not.toContain(characterId);
    }
    expect(f.store.libraryRevision()).toBe(before);
    expect(f.calls).toEqual([]);
  });

  it('reviews, saves and replays only the first of two different embedded books', async () => {
    const f = await fixture();
    const entries = Array.from({ length: 212 }, (_, i) => ({
      keys: ['tower'], content: 'Tower', enabled: true, insertion_order: i, selective: true, secondary_keys: [], position: i < 150 ? '1' : '',
    }));
    const source = { spec: 'chara_card_v2', data: { ...characterFields, character_book: { entries } } };
    const other = { ...source, data: { ...source.data, character_book: { entries: [{ ...entries[0], content: 'Other version' }] } } };
    const base64 = cardPng(cardPng(await quadrantPicture(), source), other).toString('base64');
    const before = f.store.libraries();
    const review = await f.request('POST', '/api/library/characters/preview', { base64 });
    expect(review.statusCode, review.body).toBe(200);
    expect(review.json()).toMatchObject({ book: { entries: 212 }, diagnostics: [
      { code: 'duplicate_card_metadata', localized: { params: { keyword: 'chara' } } },
      { code: 'default_entry_position', localized: { params: { count: 212 } } },
    ] });
    expect(f.store.libraries()).toEqual(before);
    const command = { kind: 'characters', revision: before.revision, requestId: randomUUID(), base64 };
    const saved = await f.request('POST', '/api/library/import', command);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().diagnostics).toEqual(review.json().diagnostics);
    expect((await f.request('POST', '/api/library/import', command)).json()).toEqual(saved.json());
    const library = f.store.libraries();
    expect(library.characters).toMatchObject([{ source }]);
    expect(library.lorebooks).toHaveLength(1);
    expect(library.lorebooks[0].entries).toHaveLength(212);
    expect(library.lorebooks[0].entries.every(e => e.placement === 'after_char' && e.selective && e.secondaryKeys.length === 0)).toBe(true);
    expect(library.characterPictures).toHaveLength(1);
    const exported = await f.request('GET', `/api/library/characters/${library.characters[0].id}/export`);
    expect(exported.json().data.character_book.entries).toMatchObject(entries.map(entry => ({
      ...entry, position: 'after_char', extensions: { position: 1 },
    })));
    expect(f.calls).toEqual([]);
  });

  it('prefers ccv3 and warns only about differing records under the same keyword', async () => {
    const f = await fixture();
    const v2 = { spec: 'chara_card_v2', data: { name: 'Older' } };
    const v3 = { spec: 'chara_card_v3', data: { name: 'Selected' } };
    const pair = cardPng(cardPng(await quadrantPicture(), v2), v3, 'ccv3');
    const preview = async (bytes: Buffer) => (await f.request('POST', '/api/library/characters/preview', { base64: bytes.toString('base64') })).json();
    expect(await preview(pair)).toMatchObject({ name: 'Selected', diagnostics: [] });
    const identical = cardPng(pair, v3, 'ccv3');
    expect(await preview(identical)).toMatchObject({ name: 'Selected', diagnostics: [] });
    const conflict = cardPng(identical, { ...v3, data: { name: 'Ignored' } }, 'ccv3');
    expect(await preview(conflict)).toMatchObject({ name: 'Selected', diagnostics: [
      { code: 'duplicate_card_metadata', localized: { params: { keyword: 'ccv3' } } },
    ] });
  });

  it.each([
    ['chara_card_v2', 'json'], ['chara_card_v2', 'png'],
    ['chara_card_v3', 'json'], ['chara_card_v3', 'png'],
  ])('previews and imports %s %s cards with a null book', async (spec, format) => {
    const f = await fixture();
    const source = { spec, data: { ...characterFields, first_mes: 'Primary greeting.', alternate_greetings: ['Alternate greeting.'], character_book: null, extensions: { preserved: true } } };
    const bytes = format === 'png' ? cardPng(await quadrantPicture(), source) : Buffer.from(JSON.stringify(source));
    const base64 = bytes.toString('base64'), before = f.store.libraries();
    const preview = await f.request('POST', '/api/library/characters/preview', { base64 });
    expect(preview.statusCode).toBe(200);
    expect(preview.json<unknown>()).toMatchObject({ name: source.data.name, book: null, diagnostics: [{ code: 'unsupported_card_fields' }], picture: { status: format === 'png' ? 'ready' : 'none' } });
    expect(f.store.libraries()).toEqual(before);
    const payload = { kind: 'characters', revision: before.revision, requestId: randomUUID(), base64 };
    const imported = await f.request('POST', '/api/library/import', payload);
    expect(imported.statusCode).toBe(200);
    const result = z.object({ ids: z.array(z.string()).length(1), books: z.array(z.unknown()).length(0) }).parse(imported.json<unknown>());
    const id = required(result.ids[0]);
    const saved = f.store.libraries();
    expect(saved.characters.find(card => card.id === id)).toMatchObject({ ...characterFields, first_mes: source.data.first_mes, alternate_greetings: source.data.alternate_greetings, lorebookId: null, source });
    expect(saved.lorebooks).toEqual([]);
    expect(saved.characterPictures.some(picture => picture.characterId === id)).toBe(format === 'png');
    expect((await f.request('POST', '/api/library/import', payload)).json<unknown>()).toEqual(imported.json<unknown>());
    expect(f.store.libraries()).toEqual(saved);
    const exported = await f.request('GET', `/api/library/characters/${id}/export`);
    expect(exported.statusCode).toBe(200);
    expect(exported.json<unknown>()).toMatchObject({ spec: 'chara_card_v2', data: { alternate_greetings: source.data.alternate_greetings } });
    expect(exported.body).not.toContain('preserved');
    expect(exported.body).not.toContain('character_book');
    expect(f.calls).toEqual([]);
  });

  it.each(['v2', 'v3'] as const)('exports the current linked %s book as V2 and honors explicit unlinking', async format => {
    const f = await fixture();
    const sourceBook = format === 'v2' ? fixtures.v2 : fixtures.v3.data;
    const source = { spec: format === 'v2' ? 'chara_card_v2' : 'chara_card_v3', spec_version: format === 'v2' ? '2.0' : '3.0',
      data: { ...characterFields, character_book: sourceBook, extensions: { preserved_card_extension: true } },
    };
    const imported = await f.request('POST', '/api/library/import', { kind: 'characters', revision: f.store.libraries().revision,
      requestId: randomUUID(), base64: Buffer.from(JSON.stringify(source)).toString('base64'),
    });
    expect(imported.statusCode).toBe(200);
    const result = z.object({ ids: z.array(z.string()).length(1), books: z.array(z.object({ id: z.string() })).length(1) }).parse(imported.json<unknown>());
    const characterId = required(result.ids[0]), bookId = required(result.books[0]).id;
    const original = required(f.store.libraries().lorebooks.find(book => book.id === bookId));
    const { id: _id, revision: _revision, ...book } = original;
    const save = await f.request('PUT', `/api/library/${bookId}`, { kind: 'lorebooks', revision: f.store.libraries().revision,
      data: { ...book, name: 'Edited linked book', entries: book.entries.map((entry, index) => index ? entry : { ...entry, name: 'Edited entry', keys: ['updated key'], content: 'The current linked lore.', enabled: false }) },
    });
    expect(save.statusCode).toBe(200);
    const exported = await f.request('GET', `/api/library/characters/${characterId}/export`);
    expect(exported.statusCode).toBe(200);
    expect(exported.body).not.toContain('preserved_card_extension');
    expect(exported.json<unknown>()).toMatchObject({ spec: 'chara_card_v2', data: { character_book: {
      name: 'Edited linked book', entries: expect.arrayContaining([expect.objectContaining({ name: 'Edited entry', keys: ['updated key'], content: 'The current linked lore.', enabled: false })]),
    } } });
    const metadata = z.object({ data: z.object({ character_book: z.object({ entries: z.array(z.record(z.string(), z.unknown())) }) }) }).parse(exported.json<unknown>());
    expect(metadata.data.character_book.entries).toHaveLength(sourceBook.entries.length);
    if (format === 'v3') {
      expect(metadata.data.character_book.entries[1]).toMatchObject({ content: 'The city is called Lumen.', extensions: { ore: { version: 1 } } });
      expect(exported.body).not.toContain('external-entry-id');
    }
    expect(metadata.data.character_book.entries[0]).toMatchObject({ id: 0, extensions: { position: format === 'v2' ? 1 : 4 } });
    expect(exported.body).not.toContain('foreign_entry_setting');
    expect(exported.body).not.toContain(original.entries[0]?.id);
    expect(exported.body).not.toContain('activationRevision');
    const currentCharacter = required(f.store.libraries().characters.find(card => card.id === characterId));
    const { id: _characterId, revision: _characterRevision, ...editableCharacter } = currentCharacter;
    expect((await f.request('PUT', `/api/library/${characterId}`, { kind: 'characters', revision: f.store.libraries().revision, data: { ...editableCharacter, lorebookId: null } })).statusCode).toBe(200);
    const unlinked = await f.request('GET', `/api/library/characters/${characterId}/export`);
    expect(unlinked.statusCode).toBe(200);
    expect(unlinked.body).not.toContain('character_book');
    expect(f.store.libraries().lorebooks).toHaveLength(1);
    expect(f.calls).toEqual([]);
  });

  it('groups repeated errors by source position without exposing map keys or committing partial imports', async () => {
    const f = await fixture();
    const before = f.store.libraries();
    const entries = Array.from({ length: 150 }, (_, i) => ({
      content: syntheticSecret, enabled: i === 2 ? true : 'false', keys: [], insertion_order: i,
    }));
    const value = { spec: 'lorebook_v3', data: { entries } };
    const base64 = Buffer.from(JSON.stringify({ spec: 'chara_card_v3', data: { name: 'Keeper', character_book: value.data } })).toString('base64');
    for (const response of [
      await f.request('POST', '/api/library/characters/preview', { base64 }),
      await f.request('POST', '/api/library/import', { base64, revision: before.revision, kind: 'characters' }),
      await f.request('POST', '/api/library/lorebooks/preview', { value }),
      await f.request('POST', '/api/library/lorebooks/import', { value, revision: before.revision, requestId: randomUUID() }),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain(syntheticSecret);
      expect(response.json<unknown>()).toMatchObject({ issues: [
        { location: { params: { positions: '1–2, 4–150' } }, localized: { key: 'importErrors.boolean' } },
      ] });
    }
    const item = { content: 'Secret', constant: true, enabled: false };
    const mixed = await f.request('POST', '/api/library/lorebooks/import', {
      value: { entries: { [syntheticSecret]: item, second: item } }, revision: before.revision, requestId: randomUUID(),
    });
    expect(mixed.statusCode).toBe(400);
    expect(mixed.body).not.toContain(syntheticSecret);
    expect(mixed.json<unknown>()).toMatchObject({ issues: [{ location: { params: { positions: '1–2' } } }] });
    const personas = { personas: { valid: 'First', [syntheticSecret]: 'Second' }, persona_descriptions: { [syntheticSecret]: false } };
    const invalid = await f.request('POST', '/api/library/import', {
      kind: 'personas', revision: before.revision, base64: Buffer.from(JSON.stringify(personas)).toString('base64'),
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).not.toContain(syntheticSecret);
    expect(invalid.json<unknown>()).toMatchObject({ issues: [{ location: { params: { positions: '2' } } }] });
    expect(f.store.libraries()).toEqual(before);
    expect(f.calls).toEqual([]);
  });

  it('returns useful invalid-import errors without mutation and preserves unexpected write failures as 500', async () => {
    const f = await fixture();
    const before = f.store.libraries(), chatBefore = f.store.snapshot();
    for (const value of [fixtures.malformedV3, { spec: 'lorebook_v3', entries: [], data: { entries: [], extensions: {} } }, { entries: [], scan_depth: -1 }]) {
      const preview = await f.request('POST', '/api/library/lorebooks/preview', { value });
      const imported = await f.request('POST', '/api/library/lorebooks/import', { revision: before.revision, requestId: randomUUID(), value });
      for (const response of [preview, imported]) {
        expect(response.statusCode).toBe(400);
        expect(errorResponse.parse(response.json<unknown>()).message).not.toBe('The request could not be completed.');
      }
      expect(f.store.libraries()).toEqual(before);
      expect(f.store.snapshot()).toEqual(chatBefore);
    }
    const validPreview = await f.request('POST', '/api/library/lorebooks/preview', { value: fixtures.worldInfo });
    expect(validPreview.statusCode).toBe(200);
    expect(validPreview.json<unknown>()).toMatchObject({ format: 'world_info', book: { entries: [{ externalId: 17 }] }, diagnostics: expect.any(Array) });
    expect(f.store.libraries()).toEqual(before);
    f.store.sqlite.exec("CREATE TRIGGER reject_api_import BEFORE INSERT ON lore_commands BEGIN SELECT RAISE(ABORT, 'SYNTHETIC-PRIVATE-DATABASE-DETAIL'); END");
    const failure = await f.request('POST', '/api/library/lorebooks/import', { revision: before.revision, requestId: randomUUID(), value: fixtures.v2 });
    expect(failure.statusCode).toBe(500);
    expect(failure.body).not.toContain('SYNTHETIC-PRIVATE-DATABASE-DETAIL');
    expect(f.store.libraries()).toEqual(before);
    expect(f.store.sqlite.prepare('SELECT * FROM lore_commands').all()).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it('enforces authentication, origin, one-book input and credential exclusion through public boundaries', async () => {
    const f = await fixture();
    const unauthorized = await f.app.inject({ method: 'POST', url: '/api/library/lorebooks/preview', headers: { host: 'localhost', origin: 'http://localhost' }, payload: { value: fixtures.v2 } });
    expect(unauthorized.statusCode).toBe(401);
    const wrongOrigin = await f.app.inject({ method: 'POST', url: '/api/library/lorebooks/preview', headers: { ...f.headers, origin: 'https://untrusted.invalid' }, payload: { value: fixtures.v2 } });
    expect(wrongOrigin.statusCode).toBe(403);
    const savedConnection = await f.request('POST', '/api/library', { kind: 'connections', revision: f.store.libraries().revision, data: connection, apiKey: syntheticSecret });
    expect(savedConnection.statusCode).toBe(200);
    const connectionId = idResponse.parse(savedConnection.json<unknown>()).id;
    const imported = await f.request('POST', '/api/library/lorebooks/import', { revision: f.store.libraries().revision, requestId: randomUUID(), value: fixtures.v2 });
    expect(imported.statusCode).toBe(200);
    const bookId = idResponse.parse(imported.json<unknown>()).id;
    const characterId = f.store.saveLibrary(f.store.libraries().revision, 'characters', { name: 'Keeper', description: 'The tower keeper.', personality: '', scenario: '', first_mes: '', mes_example: '' });
    const selections = { title: 'API lore selection', targetInputTokens: 90_000, connectionId, promptId: 'default', characterId, personaId: null, lorebookId: bookId };
    const before = f.store.libraries();
    expect((await f.request('POST', '/api/chats', { ...selections, lorebookId: [bookId, bookId] })).statusCode).toBe(400);
    expect((await f.request('POST', '/api/chats', { ...selections, lorebookIds: [bookId] })).statusCode).toBe(400);
    expect(f.store.libraries()).toEqual(before);
    const created = await f.request('POST', '/api/chats', selections);
    expect(created.statusCode).toBe(200);
    const chatId = idResponse.parse(created.json<unknown>()).id;
    const snapshot = f.store.snapshot(chatId);
    const invalidUpdate = await f.request('PUT', `/api/chats/${chatId}/selections`, { revision: snapshot.revision, settings: { ...selections, lorebookId: [bookId] } });
    expect(invalidUpdate.statusCode).toBe(400);
    expect(f.store.snapshot(chatId)).toEqual(snapshot);
    const preview = await f.request('POST', `/api/chats/${chatId}/preview`, { revision: snapshot.revision, text: 'I bring the tower key.' });
    expect(preview.statusCode).toBe(200);
    expect(preview.json<unknown>()).toMatchObject({ lore: { outcomes: [{ status: 'admitted', text: 'The tower door opens with a silver key.' }] } });
    for (const response of [await f.request('GET', '/api/library'), await f.request('GET', `/api/chats/${chatId}`), await f.request('GET', `/api/library/lorebooks/${bookId}/export`), preview]) {
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain(syntheticSecret);
    }
    expect(f.store.snapshot(chatId)).toEqual(snapshot);
    expect(f.calls).toEqual([]);
  });

  it('fails regex timeouts before transport and cancels a retry without committing activation state', async () => {
    const f = await fixture();
    const connectionId = f.store.saveLibrary(f.store.libraries().revision, 'connections', connection, undefined, syntheticSecret);
    const bookId = f.store.saveLibrary(f.store.libraries().revision, 'lorebooks', { ...newLorebook(), entries: [{ ...newLoreEntry(randomUUID()), placement: 'history', useRegex: true, keys: ['(a+)+$'], content: 'Regex lore.' }] });
    const chatId = f.store.createChat({ title: 'Regex API', targetInputTokens: 90_000, connectionId, promptId: 'default', characterId: null, personaId: null, lorebookId: bookId });
    const text = 'a'.repeat(40_000) + '!';
    const before = f.store.snapshot(chatId);
    const preview = await f.request('POST', `/api/chats/${chatId}/preview`, { revision: before.revision, text });
    expect(preview.statusCode).toBe(422);
    expect(errorResponse.parse(preview.json<unknown>())).toMatchObject({ code: 'lore_regex_timeout', message: expect.stringContaining('No model request was sent') });
    expect(f.store.snapshot(chatId)).toEqual(before);
    const submit = await f.request('POST', `/api/chats/${chatId}/turns`, { revision: before.revision, requestId: randomUUID(), text });
    expect(submit.statusCode).toBe(202);
    const generationId = z.object({ generationId: z.string() }).parse(submit.json<unknown>()).generationId;
    await expect.poll(() => f.store.generation(generationId)?.status).toBe('failed');
    expect(f.store.generation(generationId)).toMatchObject({ request: null, error: expect.stringContaining('No model request was sent') });
    const retry = await f.request('POST', `/api/chats/${chatId}/retry`, { revision: f.store.snapshot(chatId).revision, requestId: randomUUID() });
    expect(retry.statusCode).toBe(202);
    const retryId = z.object({ generationId: z.string() }).parse(retry.json<unknown>()).generationId;
    expect((await f.request('POST', `/api/generations/${retryId}/cancel`, {})).statusCode).toBe(200);
    await expect.poll(() => f.store.generation(retryId)?.status).toBe('cancelled');
    expect(f.store.snapshot(chatId).turns.at(-1)).toMatchObject({ complete: false, assistant: { text: '' } });
    expect(f.store.loreState(chatId, bookId).entries).toEqual({});
    expect(f.calls).toEqual([]);
  });
});
