import { afterEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.js';
import { Auth } from '../src/server/auth.js';
import { ChatDefaultsSettings } from '../src/server/chat-defaults.js';
import { Store } from '../src/persistence/store.js';
import { defaultPrompt } from '../src/shared/library.js';
import { defaultContextPreset } from '../src/shared/context.js';
import { defaultChatPolicy, initialChatDefaults, type ChatDefaultKind } from '../src/shared/chat-defaults.js';

vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync), renameSync: vi.fn(actual.renameSync) };
});
const folders: string[] = [];
afterEach(() => {
  vi.clearAllMocks();
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});
function directory() {
  const path = fs.mkdtempSync(join(tmpdir(), 'ore-chat-defaults-'));
  folders.push(path);
  return path;
}
const connection = { name: 'Synthetic', endpoint: 'http://localhost:1234/v1', model: 'synthetic', contextWindow: 100_000, maxOutputTokens: 100, customParameters: {} };
const newChat = { title: 'New story', targetInputTokens: 32000, characterId: null, personaId: null };

it('applies current authenticated defaults only to new chats, preserves overrides and survives restart', async () => {
  const database = join(directory(), 'test.sqlite');
  let instance = await createApp({ database });
  const headers = { host: 'localhost', origin: 'http://localhost' };
  try {
    const url = '/api/application/chat-defaults';
    expect((await instance.app.inject({ method: 'GET', url, headers })).statusCode).toBe(401);
    expect((await instance.app.inject({ method: 'PUT', url, headers, payload: {} })).statusCode).toBe(401);
    vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error('Synthetic rename failure'); });
    const failedSetup = await instance.app.inject({ method: 'POST', url: '/api/setup', headers, payload: { password: 'synthetic-defaults-password' } });
    expect(failedSetup.statusCode).toBe(500);
    expect(failedSetup.json().code).toBe('chat_defaults_save_failed');
    expect((await instance.app.inject({ url: '/api/session', headers })).json().setupRequired).toBe(true);
    const login = await instance.app.inject({ method: 'POST', url: '/api/setup', headers, payload: { password: 'synthetic-defaults-password' } });
    const cookie = login.headers['set-cookie']?.toString().split(';')[0];
    if (!cookie) throw new Error('Missing session cookie');
    const auth = { ...headers, cookie };
    expect((await instance.app.inject({ method: 'GET', url, headers: auth })).json()).toEqual({
      revision: 0, settings: { connections: null, targetInputTokens: 32_000, memoryMode: 'maximum' },
    });
    const cmd = (kind: ChatDefaultKind, id: string | null, revision: number, libraryRevision = instance.store.libraryRevision()) =>
      instance.app.inject({ method: 'PUT', url, headers: auth, payload: { kind, id, revision, libraryRevision } });
    const create = async (settings: object = newChat) => {
      const result = await instance.app.inject({ method: 'POST', url: '/api/chats', headers: auth, payload: settings });
      expect(result.statusCode, result.body).toBe(200);
      return instance.store.snapshot(result.json().id);
    };
    const first = instance.store.saveLibrary(instance.store.libraryRevision(), 'connections', connection);
    const selected = instance.store.saveLibrary(instance.store.libraryRevision(), 'connections', { ...connection, name: 'Chosen connection' }, undefined, 'synthetic-secret');
    const prompt = instance.store.saveLibrary(instance.store.libraryRevision(), 'prompts', { ...defaultPrompt, name: 'Chosen prompt' });
    const context = instance.store.saveLibrary(instance.store.libraryRevision(), 'contexts', { ...defaultContextPreset, name: 'Chosen context', connectionId: selected });
    const existing = await create();
    expect(existing.settings).toMatchObject({ promptId: 'default', connectionId: first, contextPresetId: 'default-context', memoryMode: 'maximum' });
    expect(existing.context.preset?.id).toBe('default-context');
    await instance.app.close();
    instance = await createApp({ database });
    expect((await create()).settings).toMatchObject({ promptId: 'default', connectionId: first, contextPresetId: 'default-context', memoryMode: 'maximum' });
    const libraryBefore = instance.store.libraries();
    expect((await cmd('prompts', prompt, 0)).statusCode).toBe(200);
    expect((await cmd('connections', selected, 1)).statusCode).toBe(200);
    expect((await cmd('contexts', context, 2)).statusCode).toBe(200);
    expect(JSON.parse(fs.readFileSync(`${database}.chat-defaults.json`, 'utf8'))).toEqual({
      version: 2, revision: 3, settings: { prompts: prompt, connections: selected, contexts: context, ...defaultChatPolicy },
    });
    expect(instance.store.libraries()).toEqual(libraryBefore);
    expect(instance.store.snapshot(existing.id)).toEqual(existing);
    const current = await instance.app.inject({ method: 'GET', url, headers: auth });
    expect(current.body).not.toContain('synthetic-secret');
    expect(current.json()).toEqual({ revision: 3, settings: { prompts: prompt, connections: selected, contexts: context, ...defaultChatPolicy } });
    expect((await cmd('prompts', 'default', 2)).statusCode).toBe(409);
    expect((await cmd('prompts', 'default', 3, libraryBefore.revision - 1)).statusCode).toBe(409);
    expect((await cmd('contexts', prompt, 3)).statusCode).toBe(404);
    expect((await cmd('connections', 'missing', 3)).statusCode).toBe(404);
    expect((await instance.app.inject({ method: 'PUT', url, headers: { ...auth, origin: 'http://other.example' }, payload: { kind: 'prompts', id: prompt, revision: 3, libraryRevision: libraryBefore.revision } })).statusCode).toBe(403);
    expect((await instance.app.inject({ method: 'PUT', url, headers: auth, payload: { kind: 'characters', id: prompt, revision: 3, libraryRevision: libraryBefore.revision } })).statusCode).toBe(400);
    await instance.app.close();
    instance = await createApp({ database });
    // No client-supplied defaults: even a tab opened earlier receives current choices.
    const created = await create();
    expect(created.settings).toMatchObject({ promptId: prompt, connectionId: selected, contextPresetId: context });
    expect(created.context.preset?.connectionId).toBe(selected);
    const overridden = await create({ ...newChat, promptId: 'default', connectionId: null, contextPresetId: null });
    expect(overridden.settings).toMatchObject({ promptId: 'default', connectionId: null, contextPresetId: null });
    expect((await cmd('contexts', null, 3)).statusCode).toBe(200);
    expect((await cmd('connections', null, 4)).statusCode).toBe(200);
    expect((await cmd('prompts', null, 5)).statusCode).toBe(200);
    expect((await create()).settings).toMatchObject({ promptId: 'default', connectionId: first, contextPresetId: null });
    expect(instance.store.snapshot(created.id)).toEqual(created);
    await instance.app.close();
    instance = await createApp({ database });
    expect((await instance.app.inject({ method: 'GET', url, headers: auth })).json()).toEqual({
      revision: 6, settings: { prompts: null, connections: null, contexts: null, ...defaultChatPolicy },
    });
    expect((await create()).settings).toMatchObject({ promptId: 'default', connectionId: first, contextPresetId: null });
  } finally { await instance.app.close(); }
});

it('applies saved input target and memory mode at creation without modifying existing chats or bookmarks', async () => {
  const database = join(directory(), 'test.sqlite');
  let instance = await createApp({ database });
  const url = '/api/application/chat-defaults';
  const base = { host: 'localhost', origin: 'http://localhost' };
  try {
    const login = await instance.app.inject({ method: 'POST', url: '/api/setup', headers: base,
      payload: { password: 'synthetic-defaults-password' } });
    const cookie = login.headers['set-cookie']?.toString().split(';')[0];
    if (!cookie) throw new Error('Missing session cookie');
    const headers = { ...base, cookie };
    const newSettings = { title: 'Inherit current defaults', characterId: null, personaId: null };
    const create = async (settings = {}) => {
      const result = await instance.app.inject({ method: 'POST', url: '/api/chats', headers, payload: { ...newSettings, ...settings } });
      expect(result.statusCode, result.body).toBe(200);
      return instance.store.snapshot(result.json().id);
    };
    const save = (revision: number, policy: unknown) => instance.app.inject({ method: 'PUT', url, headers, payload: { revision, policy } });
    const settings = { targetInputTokens: 24576, memoryMode: 'target' };
    const existing = await create();
    expect(existing.settings.targetInputTokens).toBe(defaultChatPolicy.targetInputTokens);
    expect(existing.settings.memoryMode).toBe('maximum');
    expect((await save(0, { ...settings, targetInputTokens: 0 })).statusCode).toBe(400);
    expect((await save(0, { ...settings, targetInputTokens: 2.5 })).statusCode).toBe(400);
    expect((await save(0, { ...settings, memoryMode: 'invalid' })).statusCode).toBe(400);
    const saved = await save(0, settings);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ revision: 1, settings: { ...initialChatDefaults.settings, ...settings } });
    expect(JSON.parse(fs.readFileSync(`${database}.chat-defaults.json`, 'utf8'))).toEqual({ version: 3, ...saved.json() });
    expect((await save(0, settings)).statusCode).toBe(409);
    expect((await save(1, settings)).json()).toEqual(saved.json());
    const bookmark = await instance.app.inject({ method: 'PUT', url, headers, payload: {
      revision: 1, libraryRevision: instance.store.libraryRevision(), kind: 'contexts', id: null,
    } });
    expect(bookmark.statusCode, bookmark.body).toBe(200);
    expect(bookmark.json()).toEqual({ revision: 2, settings: { ...initialChatDefaults.settings, ...settings, contexts: null } });
    await instance.app.close();
    instance = await createApp({ database });
    expect((await instance.app.inject({ url, headers })).json()).toEqual(bookmark.json());
    const inherited = await create();
    expect(inherited.settings).toMatchObject({ targetInputTokens: 24576, contextPresetId: null });
    expect(inherited.settings.memoryMode ?? 'target').toBe('target');
    expect((await create({ targetInputTokens: 12000, memoryMode: 'maximum' })).settings).toMatchObject({
      targetInputTokens: 12000, memoryMode: 'maximum',
    });
    expect(instance.store.snapshot(existing.id)).toEqual(existing);
    expect((await save(2, defaultChatPolicy)).statusCode).toBe(200);
    expect(JSON.parse(fs.readFileSync(`${database}.chat-defaults.json`, 'utf8'))).toEqual({
      version: 3, revision: 3, settings: { connections: null, contexts: null, ...defaultChatPolicy },
    });
  } finally { await instance.app.close(); }
});

it('retains the implicit target policy for an existing owner without a preferences file', async () => {
  const database = join(directory(), 'test.sqlite');
  const store = new Store(database);
  const password = 'synthetic-defaults-password';
  try { await new Auth(store).setup(password); }
  finally { store.close(); }
  const { app, store: reopened } = await createApp({ database });
  const base = { host: 'localhost', origin: 'http://localhost' };
  try {
    const setup = await app.inject({ method: 'POST', url: '/api/setup', headers: base, payload: { password } });
    expect(setup.statusCode).toBe(409);
    const login = await app.inject({ method: 'POST', url: '/api/login', headers: base, payload: { password } });
    expect(login.statusCode, login.body).toBe(200);
    const headers = { ...base, cookie: login.headers['set-cookie']!.toString().split(';')[0] };
    expect((await app.inject({ url: '/api/application/chat-defaults', headers })).json()).toEqual({
      revision: 0, settings: { connections: null, targetInputTokens: 32_000, memoryMode: 'target' },
    });
    const created = await app.inject({ method: 'POST', url: '/api/chats', headers, payload: newChat });
    expect(created.statusCode, created.body).toBe(200);
    expect(reopened.snapshot(created.json().id).settings.memoryMode ?? 'target').toBe('target');
    expect(fs.existsSync(`${database}.chat-defaults.json`)).toBe(false);
  } finally { await app.close(); }
});

it('retains committed defaults on write failure and rejects malformed settings without overwriting them', () => {
  const folder = directory();
  const file = join(folder, 'defaults.json');
  const store = new Store(join(folder, 'test.sqlite'));
  const settings = new ChatDefaultsSettings(file);
  const save = () => settings.save({ revision: settings.status().revision, libraryRevision: store.libraryRevision(), kind: 'contexts', id: null }, store);
  try {
    expect(settings.status()).toEqual({ revision: 0, settings: { connections: null, targetInputTokens: 32_000, memoryMode: 'target' } });
    fs.writeFileSync(file, JSON.stringify({
      version: 1, revision: 0, settings: { prompts: 'default', connections: null, contexts: 'default-context' },
    }));
    const before = fs.readFileSync(file);
    for (const operation of ['write', 'rename']) {
      if (operation === 'write') vi.mocked(fs.writeFileSync).mockImplementationOnce(() => { throw new Error('Synthetic disk full'); });
      else vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error('Synthetic rename failure'); });
      expect(save).toThrow('Previous defaults were retained');
      expect(fs.readFileSync(file)).toEqual(before);
      expect(fs.readdirSync(folder).filter(name => name.endsWith('.tmp'))).toEqual([]);
    }
    const committed = save();
    expect(new ChatDefaultsSettings(file).status()).toEqual(committed);
    expect(save()).toEqual(committed); // Repeated selection is idempotent.
    fs.writeFileSync(file, '{invalid json');
    expect(() => settings.status()).toThrow('could not be read');
    expect(save).toThrow('could not be read');
    expect(fs.readFileSync(file, 'utf8')).toBe('{invalid json');
  } finally { store.close(); }
});

it('preserves previously saved empty bookmarks rather than applying factory selections', async () => {
  const database = join(directory(), 'test.sqlite');
  const store = new Store(database);
  store.close();
  const saved = JSON.stringify({ version: 1, revision: 0, settings: { prompts: null, connections: null, contexts: null } });
  fs.writeFileSync(`${database}.chat-defaults.json`, saved);
  const instance = await createApp({ database });
  try {
    const setup = await instance.app.inject({ method: 'POST', url: '/api/setup', headers: { host: 'localhost', origin: 'http://localhost' },
      payload: { password: 'synthetic-defaults-password' } });
    expect(setup.statusCode, setup.body).toBe(200);
    const settings = new ChatDefaultsSettings(`${database}.chat-defaults.json`);
    expect(settings.status()).toEqual({
      revision: 0, settings: { prompts: null, connections: null, contexts: null, targetInputTokens: 32_000, memoryMode: 'target' },
    });
    expect(fs.readFileSync(`${database}.chat-defaults.json`, 'utf8')).toBe(saved);
  } finally { await instance.app.close(); }
});

it('falls back safely after unused defaults are deleted without changing other saved choices', async () => {
  const database = join(directory(), 'test.sqlite');
  const { app, store } = await createApp({ database });
  try {
    const settings = new ChatDefaultsSettings(`${database}.chat-defaults.json`);
    const first = store.saveLibrary(store.libraryRevision(), 'connections', connection);
    const selected = store.saveLibrary(store.libraryRevision(), 'connections', { ...connection, name: 'Default to delete' });
    const prompt = store.saveLibrary(store.libraryRevision(), 'prompts', { ...defaultPrompt, name: 'Default to delete' });
    const context = store.saveLibrary(store.libraryRevision(), 'contexts', { ...defaultContextPreset, name: 'Default to delete' });
    const choices = { prompts: prompt, connections: selected, contexts: context };
    for (const kind of ['prompts', 'connections', 'contexts'] as const) {
      settings.save({ revision: settings.status().revision, libraryRevision: store.libraryRevision(), kind, id: choices[kind] }, store);
      store.deleteLibrary(store.libraryRevision(), kind, choices[kind]);
    }
    const headers = { host: 'localhost', origin: 'http://localhost' };
    const login = await app.inject({ method: 'POST', url: '/api/setup', headers, payload: { password: 'synthetic-defaults-password' } });
    const cookie = login.headers['set-cookie']?.toString().split(';')[0];
    const result = await app.inject({ method: 'POST', url: '/api/chats', headers: { ...headers, cookie }, payload: newChat });
    expect(result.statusCode).toBe(200);
    expect(store.snapshot(result.json().id).settings).toMatchObject({ promptId: 'default', connectionId: first, contextPresetId: null });
  } finally { await app.close(); }
});

it('resolves language per category only on standalone creation, including transcript import', async () => {
  const database = join(directory(), 'locale.sqlite');
  const { app, store } = await createApp({ database });
  const base = { host: 'localhost', origin: 'http://localhost' };
  try {
    const login = await app.inject({ method: 'POST', url: '/api/setup', headers: base, payload: { password: 'synthetic-locale-owner' } });
    const headers = { ...base, cookie: login.headers['set-cookie']!.toString().split(';')[0] };
    const post = async (url: string, payload: object) => {
      const result = await app.inject({ method: 'POST', url, headers, payload });
      expect(result.statusCode, result.body).toBe(200);
      return store.snapshot(result.json().id);
    };
    const create = (interfaceLocale: string) => post('/api/chats', { ...newChat, interfaceLocale });
    const ru = await create('ru-RU');
    const en = await create('en-GB');
    const ruPair = { promptId: 'default', contextPresetId: 'default-context' };
    const enPair = { promptId: 'default-en', contextPresetId: 'default-context-en' };
    expect(ru.settings).toMatchObject(ruPair);
    expect(en.settings).toMatchObject(enPair);
    expect(store.libraries().prompts.find(preset => preset.id === ru.settings.promptId)?.name).toBe('GLM V2.8.8-RU-sfw');
    expect(store.libraries().prompts.find(preset => preset.id === en.settings.promptId)?.name).toBe('GLM V2.8.8-EN-sfw');
    expect((await create('de')).settings).toMatchObject(enPair);
    expect(ru.settings).not.toHaveProperty('interfaceLocale');

    const input = { title: 'Imported English', interfaceLocale: 'en', requestId: crypto.randomUUID(),
      turns: [{ user: 'Open the door.', assistant: 'The door opens.', complete: true }] };
    const imported = await post('/api/chats/import', input);
    expect(imported.settings).toMatchObject({ ...enPair, memoryMode: 'maximum' });
    const bookmark = await app.inject({ method: 'PUT', url: '/api/application/chat-defaults', headers,
      payload: { revision: 0, libraryRevision: store.libraryRevision(), kind: 'prompts', id: 'default' } });
    expect(bookmark.statusCode, bookmark.body).toBe(200);
    expect((await create('en')).settings).toMatchObject({ promptId: 'default', contextPresetId: 'default-context-en' });
    expect((await post('/api/chats/import', input)).id).toBe(imported.id);
    const copied = await post(`/api/chats/${en.id}/branches`, { name: 'Another path', requestId: crypto.randomUUID(), revision: en.revision });
    expect(copied.settings).toEqual(en.settings);
    const branch = await post(`/api/chat-groups/${en.id}/branches/import`, { name: 'Alternate ending', requestId: crypto.randomUUID(), turns: input.turns });
    expect(branch.settings).toEqual(en.settings);
    expect(store.snapshot(ru.id).settings).toEqual(ru.settings);
    expect(store.snapshot(en.id).settings).toEqual(en.settings);
  } finally { await app.close(); }
});

it('preserves explicit legacy bookmarks and requires a prompt when the matching standard preset was removed', async () => {
  const database = join(directory(), 'locale.sqlite');
  const { app, store } = await createApp({ database });
  try {
    const base = { host: 'localhost', origin: 'http://localhost' };
    const login = await app.inject({ method: 'POST', url: '/api/setup', headers: base, payload: { password: 'synthetic-locale-owner' } });
    const headers = { ...base, cookie: login.headers['set-cookie']!.toString().split(';')[0] };
    const create = (selections: object = {}) => app.inject({ method: 'POST', url: '/api/chats', headers,
      payload: { ...newChat, interfaceLocale: 'en', ...selections } });
    const old = { version: 1, revision: 7, settings: { connections: null, prompts: 'default', contexts: null } };
    fs.writeFileSync(`${database}.chat-defaults.json`, JSON.stringify(old));
    const retained = await create();
    expect(retained.statusCode, retained.body).toBe(200);
    expect(store.snapshot(retained.json().id).settings).toMatchObject({ promptId: 'default', contextPresetId: null });
    expect(JSON.parse(fs.readFileSync(`${database}.chat-defaults.json`, 'utf8'))).toEqual(old);

    fs.unlinkSync(`${database}.chat-defaults.json`);
    store.deleteLibrary(store.libraryRevision(), 'prompts', 'default-en');
    store.deleteLibrary(store.libraryRevision(), 'contexts', 'default-context-en');
    const missing = await create();
    expect(missing.statusCode).toBe(409);
    expect(missing.json().localized.key).toBe('new_chat.prompt_required');
    const explicit = await create({ promptId: 'default' });
    expect(explicit.statusCode, explicit.body).toBe(200);
    expect(store.snapshot(explicit.json().id).settings).toMatchObject({ promptId: 'default', contextPresetId: null });
  } finally { await app.close(); }
});
