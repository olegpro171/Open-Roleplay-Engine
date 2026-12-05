import { openStoryStore, createStoryApp } from './support/story-fixture.js';
import { afterEach, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/persistence/store.js';
import { legacyContextPreset } from '../src/persistence/context-prompt-upgrade.js';
import { defaultPrompt, promptSchema } from '../src/shared/library.js';
import { contextPresetSchema, defaultContextPreset } from '../src/shared/context.js';
import { englishPrompt } from '../src/shared/default-prompt-en.js';
import { defaultRegenerationInstructions } from '../src/shared/default-prompt.js';
import { englishContextPreset, russianContextPreset } from '../src/shared/default-context-preset.js';
import { GenerationCoordinator } from '../src/server/coordinator.js';
import type { RequestPreview } from '../src/shared/contracts.js';
import { compactPrompt } from './support/compact-prompt.js';
import { assembleRequest } from '../src/core/prompt.js';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function database() {
  const directory = mkdtempSync(join(tmpdir(), 'ore-default-prompt-'));
  directories.push(directory);
  return join(directory, 'chat.sqlite');
}

it('seeds the supplied prompt exactly and uses it in request assembly', () => {
  expect(defaultPrompt.name).toBe('GLM V2.8.8-RU-sfw');
  expect(englishPrompt.name).toBe('GLM V2.8.8-EN-sfw');
  expect(createHash('sha256').update(JSON.stringify(defaultPrompt)).digest('hex'))
    .toBe('9126bc7a0824fb7d4bff3ed030036f9942f83fa54843743132fe8f6faa7a924d');
  expect(createHash('sha256').update(JSON.stringify(englishPrompt)).digest('hex'))
    .toBe('325b3da5be86c4ee9c62e059487e938d4da966402876bd024e0bdd338e045741');
  expect(promptSchema.parse(defaultPrompt)).toEqual(defaultPrompt);
  const store = openStoryStore(database());
  try {
    expect(promptSchema.parse(englishPrompt)).toEqual(englishPrompt);
    expect(store.libraries().prompts).toEqual([
      { ...defaultPrompt, id: 'default', revision: 0 }, { ...englishPrompt, id: 'default-en', revision: 0 },
    ]);
    const chatId = store.createChat({ title: 'New story', targetInputTokens: 32000, connectionId: null, promptId: 'default', characterId: null, personaId: null });
    const snapshot = store.engineSnapshot(chatId);
    const request = assembleRequest({ name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'synthetic', contextWindow: 64000, maxOutputTokens: 1000, customParameters: {} }, snapshot.settings, snapshot.turns, snapshot.sources, snapshot.context);
    const expectedText = defaultPrompt.blocks.flatMap(block => block.kind === 'text' ? [{ role: block.role, content: block.text.replaceAll('{{char}}', 'Character').replaceAll('{{user}}', 'You') }] : []);
    expect(request.body.messages).toEqual(expectedText);
  } finally { store.close(); }
});

it('seeds the supplied memory preset with the chat Connection', () => {
  const { summaryPercent, ...originalPreset } = defaultContextPreset;
  expect(summaryPercent).toEqual({ extraction: 30, promotion: 50 });
  expect(createHash('sha256').update(JSON.stringify(originalPreset)).digest('hex'))
    .toBe('d41c077237ee21cf7cb72e4187d03d6816cf133324a90699b002fb3d0dbb666b');
  expect(contextPresetSchema.parse(defaultContextPreset)).toEqual(defaultContextPreset);
  const store = new Store(database());
  try {
    expect(contextPresetSchema.parse(englishContextPreset)).toEqual(englishContextPreset);
    expect(store.libraries().contexts).toEqual([
      { ...russianContextPreset, id: 'default-context', revision: 0 }, { ...englishContextPreset, id: 'default-context-en', revision: 0 },
    ]);
  } finally { store.close(); }
});

it.each([compactPrompt, { name: 'Owner edited prompt', blocks: [{ id: 'owner', name: 'Owner instructions', kind: 'text' as const, enabled: true, role: 'system' as const, text: 'Keep this saved text.' }] }])('preserves saved $name across restart', saved => {
  const path = database();
  let store = openStoryStore(path);
  try {
    store.saveLibrary(store.libraryRevision(), 'prompts', { ...saved, impersonateInstruction: undefined }, 'default');
    store.saveLibrary(store.libraryRevision(), 'contexts', legacyContextPreset, 'default-context');
    const before = store.libraries();
    store.close();
    store = new Store(path);
    expect(store.libraries()).toEqual(before);
  } finally { store.close(); }
});

it('restores the current factory preset only through an explicit revision-checked command', async () => {
  const { app, store } = await createStoryApp({ database: database() });
  try {
    const setup = await app.inject({ method: 'POST', url: '/api/setup', headers: { host: 'localhost', origin: 'http://localhost' }, payload: { password: 'synthetic-default-password' } });
    expect(setup.statusCode).toBe(200);
    const headers = { host: 'localhost', origin: 'http://localhost', cookie: String(setup.headers['set-cookie']).split(';')[0] };
    store.saveLibrary(store.libraryRevision(), 'prompts', { ...compactPrompt, impersonateInstruction: 'Write a short player reply.' }, 'default');
    const revision = store.libraryRevision();
    const before = store.libraries();
    const restore = (value: number, catalog = before.builtinPresetCatalog) =>
      app.inject({ method: 'POST', url: '/api/library/builtin/restore', headers, payload: { revision: value, catalog } });
    expect((await restore(revision - 1)).statusCode).toBe(409);
    expect((await restore(revision, '0'.repeat(64))).statusCode).toBe(409);
    const legacy = await app.inject({ method: 'POST', url: '/api/library/default/restore', headers, payload: { revision } });
    expect(legacy.statusCode).toBe(409);
    expect(store.libraries()).toEqual(before);
    expect((await restore(revision)).statusCode).toBe(200);
    expect(store.libraries().prompts).toEqual([
      { ...defaultPrompt, id: 'default', revision: 2 }, { ...englishPrompt, id: 'default-en', revision: 0 },
    ]);
  } finally { await app.close(); }
});

it('sends English story and action instructions to the provider when the English preset is selected', async () => {
  const store = new Store(database());
  const calls: RequestPreview[] = [];
  const coordinator = new GenerationCoordinator(store, { async stream(request, key, _signal, onText) {
    expect(key).toBe('synthetic-story-key');
    calls.push(request);
    onText('The lamp is burning.');
    return { finishReason: 'stop' };
  } });
  try {
    const connectionId = store.saveLibrary(store.libraryRevision(), 'connections', { name: 'Story', endpoint: 'http://localhost/v1',
      model: 'synthetic', contextWindow: 64_000, maxOutputTokens: 1_000, customParameters: {} }, undefined, 'synthetic-story-key');
    const chat = store.createChat({ title: 'The lamp', connectionId, promptId: 'default-en', contextPresetId: null,
      targetInputTokens: 32_000, personaId: null, characterId: null });
    const state = () => store.engineSnapshot(chat);
    const sent = async ({ generationId }: { generationId: string }) => {
      await expect.poll(() => store.generation(generationId)?.status).toBe('succeeded');
      const request = calls.at(-1)!;
      expect(store.generation(generationId)?.request?.body).toEqual(request.body);
      // The supplied EN instructions deliberately document the Cyrillic OOC spelling.
      expect(JSON.stringify(request.body).replaceAll('ООС', '')).not.toMatch(/[А-Яа-яЁё]|synthetic-story-key/u);
      return request.body.messages;
    };
    const opening = await sent(coordinator.generateOpening(state().revision, randomUUID(), chat));
    expect(opening).toContainEqual({ role: 'user', content: englishPrompt.openingInstruction!.replaceAll('{{user}}', 'You') });
    expect(opening).toContainEqual({ role: 'system', content: expect.stringContaining('Do all private planning in English') });
    expect(opening).toContainEqual({ role: 'system', content: expect.stringContaining('natural, fluent English') });

    const response = await sent(coordinator.start(state().revision, randomUUID(), 'I look at the lamp.', chat));
    expect(response).toContainEqual({ role: 'user', content: 'I look at the lamp.' });
    const turn = state().turns.at(-1)!;
    const regenerate = await sent(coordinator.regenerate(state().revision, randomUUID(), turn.id, chat,
      { includePreviousSwipes: true, guidance: 'Keep the lamp lit.' }));
    expect(regenerate).toContainEqual({ role: 'user', content: [
      defaultRegenerationInstructions.before, '1. The lamp is burning.', englishPrompt.regenerationInstructions!.after,
      defaultRegenerationInstructions.guidance.replace('{{guidance}}', 'Keep the lamp lit.'),
    ].join('\n\n') });
    const continuation = await sent(coordinator.continueResponse(state().revision, randomUUID(), turn.id, chat));
    expect(continuation).toContainEqual({ role: 'user', content: englishPrompt.continuationInstruction!.replaceAll('{{user}}', 'You') });
    const suggestion = await sent(coordinator.impersonate(state().revision, randomUUID(), chat, randomUUID(), 'Ask about the lamp.'));
    expect(suggestion).toContainEqual({ role: 'system', content: englishPrompt.impersonateInstruction!
      .replaceAll('{{user}}', 'You').replace('{{draft}}', 'Ask about the lamp.') });
    expect(calls).toHaveLength(5);
  } finally { await coordinator.shutdown(); store.close(); }
});

it('can save settings of a legacy inline story after deleting the Russian preset', async () => {
  const { app, store } = await createStoryApp({ database: database() });
  try {
    const origin = { host: 'localhost', origin: 'http://localhost' };
    const setup = await app.inject({ method: 'POST', url: '/api/setup', headers: origin, payload: { password: 'synthetic-inline-password' } });
    const headers = { ...origin, cookie: String(setup.headers['set-cookie']).split(';')[0] };
    const connection = { name: 'Story', endpoint: 'http://localhost/v1', model: 'synthetic',
      customParameters: {}, contextWindow: 64_000, maxOutputTokens: 1_000 };
    const inline = { title: 'The tower', instructions: 'Narrate as a chronicler.', character: 'A tower keeper.',
      persona: 'A visitor.', targetInputTokens: 8_000 };
    store.saveSettings(0, connection, inline);
    const remove = await app.inject({ method: 'DELETE', url: '/api/library/default', headers,
      payload: { revision: store.libraryRevision(), kind: 'prompts' } });
    expect(remove.statusCode).toBe(200);
    const modelInput = () => {
      const current = store.engineSnapshot('main');
      return assembleRequest(connection, current.settings, current.turns, current.sources).body.messages;
    };
    const original = modelInput();
    expect(original.map(message => message.content)).toEqual([
      inline.instructions, 'Character profile:\n' + inline.character, 'Player persona:\n' + inline.persona,
    ]);
    const update = (settings: object) => app.inject({ method: 'PUT', url: '/api/chats/main/selections', headers,
      payload: { revision: store.chatHeader().revision, settings } });
    const selection = { title: 'Renamed tower', targetInputTokens: 4_000, connectionId: 'main', characterId: null, personaId: null,
      contextPresetId: 'default-context-en' };
    const saved = await update(selection);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(store.chatHeader().settings).toMatchObject({ ...inline, ...selection });
    expect(store.chatHeader().settings.promptId).toBeUndefined();
    expect(modelInput()).toEqual(original);

    expect((await update({ ...selection, promptId: 'default-en' })).statusCode).toBe(200);
    expect((await update({ ...selection, targetInputTokens: 5_000 })).statusCode).toBe(200);
    expect(store.chatHeader().settings.promptId).toBe('default-en');
    expect(modelInput()).toContainEqual({ role: 'system', content: 'Player persona:\n' + inline.persona });
    expect(modelInput().map(message => message.content)).not.toContain(inline.instructions);
  } finally { await app.close(); }
});

it('keeps legacy inline-settings input independent of factory prose', () => {
  const request = assembleRequest(
    { name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'synthetic', contextWindow: 10000, maxOutputTokens: 100, customParameters: {} },
    { title: 'Legacy story', instructions: 'Owner inline instructions.', character: 'A tower keeper.', persona: 'A visitor.', targetInputTokens: 1000 },
    [],
  );
  expect(request.body.messages).toEqual([
    { role: 'system', content: 'Owner inline instructions.' },
    { role: 'system', content: 'Character profile:\nA tower keeper.' },
    { role: 'system', content: 'Player persona:\nA visitor.' },
  ]);
});
