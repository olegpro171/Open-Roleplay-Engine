import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/server/app.js';
import { defaultContextPreset } from '../src/shared/context.js';
import { newLorebook, newLoreEntry } from '../src/shared/lorebook.js';
import { operatorStatusSchema, standardOperatorPermissions, type OperatorPermissions } from '../src/shared/operator.js';
import { completeResult, connectOperator } from './support/operator.js';

let directory: string;
let runtime: Awaited<ReturnType<typeof createApp>>;
let client: Awaited<ReturnType<typeof connectOperator>>;
let headers: Record<string, string>;

async function permissions(overrides: Partial<OperatorPermissions>) {
  const url = '/api/application/operator';
  const { revision } = operatorStatusSchema.parse((await runtime.app.inject({ url, headers })).json());
  const response = await runtime.app.inject({ url, method: 'PUT', headers, payload: {
    revision, settings: { enabled: true, permissions: { ...standardOperatorPermissions, ...overrides } },
  } });
  return operatorStatusSchema.parse(response.json()).setup;
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'ore-operator-library-'));
  runtime = await createApp({ database: join(directory, 'story.sqlite') });
  const origin = { host: 'localhost', origin: 'http://localhost' };
  const setup = await runtime.app.inject({ method: 'POST', url: '/api/setup', headers: origin, payload: { password: 'synthetic-owner' } });
  headers = { ...origin, cookie: String(setup.headers['set-cookie']).split(';')[0] };
  const launch = await permissions({});
  if (!launch) throw new Error('Operator not configured');
  client = await connectOperator(launch);
});
afterEach(async () => {
  await runtime.app.close();
  await client?.close();
  rmSync(directory, { recursive: true, force: true });
});

const revision = () => runtime.store.libraryRevision();
const call = (action: string, id: string, input: object = {}) => client.call(
  action.startsWith('list_') || action.startsWith('get_') ? 'ore_read' : action.startsWith('delete_') ? 'ore_delete' : 'ore_edit',
  { action, id, input },
);
const entry = z.object({ id: z.string(), revision: z.string() });

test.each(['prompts', 'contexts'] as const)('moving the new-chat bookmark for %s requires Settings and Delete, including on the permission check', async kind => {
  const { store, app } = runtime;
  const id = kind === 'prompts' ? 'default' : 'default-context';
  const replacementId = id + '-en';
  const bookmark = await app.inject({ method: 'PUT', url: '/api/application/chat-defaults', headers,
    payload: { revision: 0, libraryRevision: revision(), kind, id } });
  expect(bookmark.statusCode).toBe(200);
  const read = async () => (await client.call('ore_read', { action: 'chat_defaults' })).value;
  const before = await read();
  const version = revision();
  const preview = await client.call('ore_read', { action: 'library_deletion', id, input: { kind, replacementId } });
  const { action } = z.object({ action: z.object({ token: z.string(), choice: z.object({ mode: z.literal('replace'), replacementId: z.string() }) }) }).parse(preview.value);
  const input = { kind, requestId: randomUUID(), ...action };
  const check = () => client.call('ore_help', { action: 'delete_record', check: { id, input } });
  const remove = () => call('delete_record', id, input);
  await permissions({ delete: true });
  expect(await remove()).toMatchObject({ isError: true, value: { code: 'permission_denied', missing: ['settings'] } });
  expect(await check()).toMatchObject({ value: { permissionCheck: { allowed: false, requiredPermissions: ['delete', 'settings'], missing: ['settings'] } } });
  expect(preview.value).toMatchObject({ bookmarkChange: { from: id, to: replacementId, requires: 'settings' } });
  await permissions({ settings: true });
  expect(await remove()).toMatchObject({ isError: true, value: { missing: ['delete'] } });
  expect(await read()).toEqual(before);
  expect(revision()).toBe(version);
  expect(store.libraries()[kind].some(record => record.id === id)).toBe(true);
  await permissions({ settings: true, delete: true });
  expect(await check()).toMatchObject({ value: { permissionCheck: { allowed: true, missing: [] } } });
  expect((await remove()).isError).toBe(false);
  expect(await read()).toMatchObject({ settings: { [kind]: replacementId } });
  expect(store.libraries()[kind].some(record => record.id === id)).toBe(false);
  await permissions({ delete: true });
  expect((await remove()).isError).toBe(false);
  expect(revision()).toBe(version + 1);
});

test('a replacement that only updates a chat does not require Settings', async () => {
  const { store } = runtime;
  const id = store.saveLibrary(revision(), 'prompts', { name: 'Unbookmarked', blocks: [] });
  const chatId = store.createChat({ title: 'Test', promptId: id, contextPresetId: null, characterId: null, personaId: null,
    connectionId: null, targetInputTokens: 2500 });
  const choice = { mode: 'replace', replacementId: 'default' };
  const kind = 'prompts';
  const preview = await client.call('ore_read', { action: 'library_deletion', id, input: { kind, replacementId: choice.replacementId } });
  expect(preview.value).not.toHaveProperty('bookmarkChange');
  const { action: { token } } = z.object({ action: z.object({ token: z.string() }) }).parse(preview.value);
  await permissions({ delete: true });
  expect((await call('delete_record', id, { kind, requestId: randomUUID(), choice, token })).isError).toBe(false);
  expect(store.chatHeader(chatId).settings.promptId).toBe(choice.replacementId);
});

test('scoped library reads match the public snapshot across records, links and metadata without exposing saved keys', async () => {
  const { store } = runtime;
  const book = store.saveLibrary(revision(), 'lorebooks', newLorebook());
  const tag = store.tags.create(revision(), 'Coast');
  const character = store.saveLibrary(revision(), 'characters', {
    name: 'Keeper', titleComment: 'Tower', description: 'Fog', personality: '', scenario: '', first_mes: '', mes_example: '', lorebookId: book,
  });
  store.tags.setAssignments(revision(), character, [tag]);
  const other = store.saveLibrary(revision(), 'characters', {
    name: 'Other', description: 'A hidden path', personality: '', scenario: '', first_mes: '', mes_example: '',
  });
  const key = 'synthetic-key-for-library-projection';
  const connection = store.saveLibrary(revision(), 'connections', {
    name: 'A', model: 'test', endpoint: 'http://localhost:1/v1', contextWindow: 8000, maxOutputTokens: 300, customParameters: {},
  }, undefined, key);
  const snapshot = store.libraries();
  const read = async (kind: string, id?: string) => {
    const response = await client.call('ore_read', { action: 'library', input: { kind, id, detail: 'full' } });
    expect(response.isError, kind).toBe(false);
    const value = await completeResult(client, response.value);
    expect(JSON.stringify(value)).not.toContain(key);
    return value;
  };
  for (const kind of ['prompts', 'contexts', 'characters', 'personas', 'lorebooks', 'connections', 'characterTags',
    'tags', 'dates', 'builtinPresets', 'lorebookUses', 'characterPictures'] as const) {
    expect(await read(kind)).toEqual({ revision: revision(), [kind]: snapshot[kind] });
  }
  expect(await read('characters', character)).toMatchObject({ characters: [{ id: character, titleComment: 'Tower' }] });
  expect(await read('lorebookUses', book)).toMatchObject({ lorebookUses: [{ bookId: book, characters: [{ id: character }] }] });
  expect(await read('characterTags', other)).toMatchObject({ characterTags: [] });
  expect(await read('tags', tag)).toMatchObject({ tags: [{ id: tag, usageCount: 1 }] });
  expect(await read('connections', connection)).toMatchObject({ connections: [{ id: connection, hasApiKey: true }] });
  expect(await read('dates', connection)).toEqual({ revision: revision(), dates: snapshot.dates[connection] });
  expect(await read('prompts', other)).toMatchObject({ prompts: [] });
  const names = (await client.call('ore_read', { action: 'list_library' })).value;
  expect(names).toMatchObject({ characters: [{ id: character, name: 'Keeper' }, { id: other, name: 'Other' }] });
  expect(JSON.stringify(names)).not.toContain('A hidden path');
  expect(JSON.stringify(names)).not.toContain(key);
});

test('partial regeneration changes keep the instructions around the response', async () => {
  const instructions = { before: 'Before', after: 'After', guidance: 'Initial' };
  const id = runtime.store.saveLibrary(revision(), 'prompts', { name: 'Storm', blocks: [], regenerationInstructions: instructions });
  const update = (changes: object) => call('patch_record', id, {
    kind: 'prompts', revision: revision(), changes: { regenerationInstructions: changes },
  });
  expect((await update({ guidance: 'New guidance' })).isError).toBe(false);
  expect((await update({ after: '' })).isError).toBe(false);
  const saved = await client.call('ore_read', { action: 'library', input: { kind: 'prompts', id, detail: 'full' } });
  expect(saved.value).toMatchObject({ prompts: [{ id, regenerationInstructions: { before: 'Before', after: '', guidance: 'New guidance' } }] });
});

test('an alternate greeting search hit can be used directly to edit the matching position', async () => {
  const id = runtime.store.saveLibrary(revision(), 'characters', {
    name: 'Voice', description: '', personality: '', scenario: '', first_mes: 'Hello', mes_example: '', alternate_greetings: ['Fog', 'Fire'],
  });
  const result = await client.call('ore_read', { action: 'search_library', input: { kind: 'characters', id, query: 'Fire' } });
  const { hits: [hit] } = z.object({ hits: z.array(z.object({ position: z.number() })) }).parse(result.value);
  expect(hit.position).toBe(2);
  expect((await call('update_alternate_greeting', id, { position: hit.position, revision: revision(), text: 'Smoke' })).isError).toBe(false);
  expect(runtime.store.libraries().characters[0].alternate_greetings).toEqual(['Fog', 'Smoke']);
});

test('entry revisions reject stale editorial changes independently while preserving unrelated imported data', async () => {
  const text = 'The envelope';
  const source = { raw: { private_extension: 'untouched' } };
  const id = runtime.store.saveLibrary(revision(), 'lorebooks', {
    ...newLorebook(), entries: [
      { ...newLoreEntry('1'), name: 'Secret', keys: ['Letter'], content: text, source },
      { ...newLoreEntry('2'), name: 'Ordinary', content: 'hallway', source },
    ],
  });
  const initial = await call('list_lorebook_entries', id);
  const found = await client.call('ore_read', { action: 'search_library', input: { query: 'envelope', kind: 'lorebooks' } });
  expect(found.value).toMatchObject({ total: 1, hits: [{ id, name: 'Secret', field: 'content' }] });
  expect(JSON.stringify(initial)).not.toContain(text);
  const [first, second] = z.object({ entries: z.array(entry) }).parse(initial.value).entries;
  const query = await call('list_lorebook_entries', id, { query: 'ENVELOPE', detail: 'full' });
  expect(query.value).toMatchObject({ total: 1, entries: [{ id: first.id, content: text }] });
  expect(await call('get_lorebook_entry', id, { entryId: first.id })).toMatchObject({ value: { entry: { ...first, keys: ['Letter'] } } });
  const rename = { entryId: first.id, revision: first.revision, changes: { name: 'Later reveal', comment: 'Do not spoil' } };
  const updated = await call('update_lorebook_entry', id, rename);
  expect(updated.value).toMatchObject({ id, entryId: first.id, revision: revision() });
  const { entryRevision } = z.object({ entryRevision: z.string() }).parse(updated.value);
  expect(entryRevision).not.toBe(first.revision);
  expect(await call('update_lorebook_entry', id, rename)).toMatchObject({ isError: true, value: { code: 'revision_conflict' } });
  expect(await call('update_lorebook_entry', id, {
    entryId: second.id, revision: second.revision, changes: { content: 'stairs' },
  })).toMatchObject({ isError: false });
  const book = runtime.store.libraries().lorebooks[0];
  expect(book.entries).toMatchObject([
    { id: first.id, name: 'Later reveal', content: text, activationRevision: 0, source },
    { id: second.id, content: 'stairs', activationRevision: 1, source },
  ]);
  const create = { revision: revision(), entry: { name: 'Weather', content: 'rain' } };
  const added = await call('create_lorebook_entry', id, create);
  const { entryId } = z.object({ entryId: z.string() }).parse(added.value);
  expect((await call('create_lorebook_entry', id, create)).isError).toBe(true);
  expect(runtime.store.libraries().lorebooks[0].entries).toHaveLength(3);
  const remove = { entryId: first.id, revision: entryRevision };
  expect(await call('delete_lorebook_entry', id, remove)).toMatchObject({ isError: true, value: { missing: ['delete'] } });
  expect(await call('update_record', id, { revision: revision(), kind: 'lorebooks', data: newLorebook() }))
    .toMatchObject({ isError: true, value: { missing: ['delete'] } });
  expect((await call('patch_record', id, { revision: revision(), kind: 'lorebooks', changes: { entries: [] } })).isError).toBe(true);
  await permissions({ delete: true });
  expect((await call('delete_lorebook_entry', id, { entryId: first.id, revision: first.revision })).isError).toBe(true);
  expect((await call('delete_lorebook_entry', id, remove)).isError).toBe(false);
  expect(runtime.store.libraries().lorebooks[0].entries.map(item => item.id)).toEqual([second.id, entryId]);
});

test('prompt block edits and moves preserve shared constraints, order and original instructions', async () => {
  const marker = { id: 'original', kind: 'marker' as const, marker: 'messages' as const, role: 'system' as const, name: 'Story', enabled: true };
  const id = runtime.store.saveLibrary(revision(), 'prompts', { name: 'Draft', blocks: [marker], openingInstruction: 'Open' });
  const add = { revision: revision(), block: { kind: 'text', role: 'system', enabled: true, name: 'Style', text: 'Write simply' } };
  const result = await call('create_prompt_block', id, add);
  const { blockId } = z.object({ blockId: z.string() }).parse(result.value);
  expect((await call('list_prompt_blocks', id)).value).toMatchObject({ blocks: [{ id: 'original' }, { id: blockId, position: 2 }] });
  expect((await call('move_prompt_block', id, { blockId, position: 1, revision: revision() })).value).toMatchObject({ position: 1 });
  expect((await call('update_prompt_block', id, { blockId, revision: revision(), changes: { enabled: false, text: 'Use short sentences' } })).isError).toBe(false);
  expect((await call('get_prompt_block', id, { blockId })).value).toMatchObject({ block: { text: 'Use short sentences', enabled: false } });
  const before = revision();
  const { id: _id, ...duplicateMarker } = marker;
  expect((await call('create_prompt_block', id, { revision: before, block: duplicateMarker })).isError).toBe(true);
  expect((await call('move_prompt_block', id, { blockId, revision: before, position: 9 })).isError).toBe(true);
  expect((await call('update_prompt_block', id, { blockId, revision: add.revision, changes: { text: 'stale' } })).isError).toBe(true);
  expect(await call('update_record', id, { kind: 'prompts', revision: before, data: { name: 'X', blocks: [] } }))
    .toMatchObject({ isError: true, value: { missing: ['delete'] } });
  expect(revision()).toBe(before);
  await permissions({ delete: true });
  expect((await call('delete_prompt_block', id, { revision: before, blockId })).isError).toBe(false);
  expect(runtime.store.libraries().prompts.find(prompt => prompt.id === id)).toMatchObject({ openingInstruction: 'Open', blocks: [marker] });
});

test('partial card and preset edits preserve omitted fields and alternate greetings including older imports', async () => {
  const card = { name: 'Keeper', description: 'Fog', personality: '', scenario: 'Old', first_mes: 'Hi', mes_example: '',
    source: { alternate_greetings: ['Hello', 'Again'], some_meta: 'kept' } };
  const id = runtime.store.saveLibrary(revision(), 'characters', card);
  const patch = { kind: 'characters', revision: revision(), changes: { scenario: 'New' } };
  expect((await call('patch_record', id, patch)).value).toMatchObject({ id, revision: patch.revision + 1 });
  expect((await call('patch_record', id, patch)).isError).toBe(true);
  expect((await call('append_alternate_greeting', id, { revision: revision(), text: 'Hey' })).value).toMatchObject({ position: 3 });
  expect((await call('update_alternate_greeting', id, { revision: revision(), position: 2, text: 'Welcome' })).isError).toBe(false);
  expect((await call('list_alternate_greetings', id, { offset: 1, limit: 1 })).value)
    .toMatchObject({ total: 3, nextOffset: 2, greetings: [{ position: 2, text: 'Welcome' }] });
  expect(await call('update_record', id, { kind: 'characters', revision: revision(), data: { ...card, alternate_greetings: [] } }))
    .toMatchObject({ isError: true, value: { missing: ['delete'] } });
  expect(runtime.store.libraries().characters[0]).toMatchObject({ ...card, scenario: 'New', alternate_greetings: ['Hello', 'Welcome', 'Hey'] });
  const { source, ...editable } = card;
  const whole = { kind: 'characters', revision: revision(), data: { ...editable, name: 'New name' } };
  expect((await call('update_record', id, whole)).isError).toBe(false);
  expect(runtime.store.libraries().characters[0].source).toEqual(source);
  const context = runtime.store.saveLibrary(revision(), 'contexts', { ...defaultContextPreset, repairPrompt: 'Custom repair' });
  const change = { kind: 'contexts', revision: revision(), changes: { name: 'Production' } };
  expect((await call('patch_record', context, { ...change, memoryImpactToken: '0'.repeat(64) })).value).toMatchObject({ missing: ['delete'] });
  expect((await call('patch_record', context, change)).isError).toBe(false);
  expect(runtime.store.libraries().contexts.find(item => item.id === context)).toMatchObject({ name: 'Production', repairPrompt: 'Custom repair' });
  await permissions({ delete: true });
  expect((await call('delete_alternate_greeting', id, { revision: revision(), position: 2 })).isError).toBe(false);
  expect(runtime.store.libraries().characters[0].alternate_greetings).toEqual(['Hello', 'Hey']);
});

test('partial persona edits are discoverable and reject stale dataset and library revisions', async () => {
  const id = runtime.store.saveLibrary(revision(), 'personas', { name: 'Ari', titleComment: 'Main', description: 'Before' });
  const input = { kind: 'personas', revision: revision(), changes: { description: 'After' } };
  expect((await client.call('ore_help', { action: 'patch_record', kind: input.kind })).value).toMatchObject({
    input: { properties: { changes: { properties: { description: { type: 'string' } } } } },
  });
  expect((await client.call('ore_edit', { action: 'patch_record', id, input, epoch: 'stale' })).value)
    .toMatchObject({ code: 'dataset_changed' });
  expect((await call('patch_record', id, input)).value).toMatchObject({ id, recordRevision: 1, libraryRevision: input.revision + 1 });
  expect((await call('patch_record', id, { ...input, changes: { description: 'Late' } })).value).toMatchObject({ code: 'revision_conflict' });
  expect(runtime.store.libraries().personas.find(item => item.id === id)).toMatchObject({ name: 'Ari', titleComment: 'Main', description: 'After' });
});

test('Connection patches require permission and retain the credential binding to the original endpoint', async () => {
  const key = 'synthetic-test-provider-key';
  const settings = { name: 'A', model: 'demo', contextWindow: 8000, maxOutputTokens: 200, endpoint: 'https://example.invalid/v1', customParameters: {} };
  const id = runtime.store.saveLibrary(revision(), 'connections', settings, undefined, key);
  const patch = { kind: 'connections', revision: revision(), changes: { name: 'B' } };
  expect(await call('patch_record', id, patch)).toMatchObject({ isError: true, value: { missing: ['connections'] } });
  await permissions({ connections: true });
  expect((await call('patch_record', id, patch)).isError).toBe(false);
  const failed = await call('patch_record', id, { ...patch, revision: revision(), changes: { endpoint: 'https://different.invalid/v1' } });
  expect(failed.isError).toBe(true);
  expect(JSON.stringify(failed)).not.toContain(key);
  expect(runtime.store.connection(id)).toMatchObject({ ...settings, name: 'B' });
  expect(runtime.store.connectionApiKey(id)).toBe(key);
});

test('Connection parameter patches preserve omitted siblings and only remove explicitly named keys', async () => {
  const initial = { temperature: 0.3, top_p: 0.8, response_format: { type: 'text', nested: { enabled: true } }, optional: null };
  const id = runtime.store.saveLibrary(revision(), 'connections', {
    name: 'Story', model: 'demo', contextWindow: 8000, maxOutputTokens: 200, endpoint: 'https://example.invalid/v1', customParameters: initial,
  }, undefined, 'synthetic-test-key');
  const patch = (customParameters: object, removeCustomParameters?: string[]) => call('patch_record', id, {
    kind: 'connections', revision: revision(), changes: { customParameters }, removeCustomParameters,
  });
  await permissions({ connections: true });
  expect((await patch({ temperature: 0.7 })).isError).toBe(false);
  expect(runtime.store.connection(id)?.customParameters).toEqual({ ...initial, temperature: 0.7 });
  const before = revision();
  const invalid: [object, string[]?][] = [
    [{ top_p: 0.5 }, ['top_p']], [{ temperature: -1 }], [{ n: 2 }], [{}, ['constructor']],
    [{}, ['api_key']], [{}, ['top_p', 'top_p']],
  ];
  for (const [changes, remove] of invalid) {
    expect(await patch(changes, remove)).toMatchObject({ isError: true, value: { code: 'invalid_input' } });
  }
  expect(revision()).toBe(before);
  expect((await patch({ response_format: { type: 'json_object' } }, ['top_p', 'optional'])).isError).toBe(false);
  expect(runtime.store.connection(id)?.customParameters).toEqual({ temperature: 0.7, response_format: { type: 'json_object' } });
  expect((await call('patch_record', id, { kind: 'connections', revision: revision(), changes: {}, removeCustomParameters: ['temperature'] })).isError).toBe(false);
  expect(runtime.store.connection(id)?.customParameters).toEqual({ response_format: { type: 'json_object' } });
  expect(runtime.store.connectionApiKey(id)).toBe('synthetic-test-key');
});
