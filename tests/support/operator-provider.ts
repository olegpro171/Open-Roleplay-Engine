import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect } from 'vitest';
import { defaultContextPreset } from '../../src/shared/context.js';
import { operatorStatusSchema, standardOperatorPermissions, type OperatorPermissions } from '../../src/shared/operator.js';
import { compactPrompt } from './compact-prompt.js';
import { startMockProvider } from './mock-provider.js';
import { connectOperator } from './operator.js';
import { createStoryApp } from './story-fixture.js';
import { seedTranscript } from './transcript-fixture.js';

export const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

export async function fixture(memoryTurns = 0) {
  const folder = mkdtempSync(join(tmpdir(), 'ore-operator-provider-'));
  cleanup.push(async () => rmSync(folder, { recursive: true, force: true }));
  const mock = await startMockProvider();
  cleanup.push(() => mock.close());
  const database = join(folder, 'story.sqlite');
  const { app, store, coordinator } = await createStoryApp({ database });
  cleanup.push(() => app.close());
  const host = { host: 'localhost', origin: 'http://localhost' };
  const owner = await app.inject({ method: 'POST', url: '/api/setup', headers: host, payload: { password: 'synthetic-owner-password' } });
  expect(owner.statusCode).toBe(200);
  const headers = { ...host, cookie: String(owner.headers['set-cookie']).split(';')[0] };
  const connection = { name: 'Story', model: 'story', endpoint: mock.url, contextWindow: 32_000, maxOutputTokens: 512, customParameters: {} };
  store.saveLibrary(store.libraryRevision(), 'prompts', compactPrompt, 'default');
  const revision = () => store.chatHeader('main').revision;
  store.saveSettings(revision(), connection, store.chatHeader('main').settings, 'synthetic-story-key');
  if (memoryTurns) {
    const memoryId = store.saveLibrary(store.libraryRevision(), 'connections',
      { ...connection, name: 'Memory', model: 'summary' }, undefined, 'synthetic-memory-key');
    const contextPresetId = store.saveLibrary(store.libraryRevision(), 'contexts',
      { ...defaultContextPreset, connectionId: memoryId, minTail: 2, batchSize: 2 });
    store.updateChat(revision(), 'main', {
      title: 'The gate', connectionId: 'main', promptId: 'default', characterId: null, personaId: null,
      contextPresetId, memoryMode: 'maximum', targetInputTokens: 20_000,
    });
    seedTranscript(store, revision(), 'main', Array.from({ length: memoryTurns }, (_, index) => ({
      user: `Visit ${index}. ` + 'I ask about the tower. '.repeat(12), assistant: 'The keeper waits. '.repeat(12), complete: true,
    })));
  }

  let settingsRevision = 0;
  async function configure(api: boolean, enabled = true, overrides: Partial<OperatorPermissions> = {}) {
    const response = await app.inject({
      method: 'PUT', url: '/api/application/operator', headers,
      payload: { revision: settingsRevision, settings: { enabled, permissions: { ...standardOperatorPermissions, api, ...overrides } } },
    });
    expect(response.statusCode, response.body).toBe(200);
    const status = operatorStatusSchema.parse(response.json());
    settingsRevision = status.revision;
    return status;
  }
  async function connect(api: boolean) {
    const { setup } = await configure(api);
    if (!setup) throw new Error('Missing operator setup');
    const client = await connectOperator(setup);
    cleanup.push(() => client.close());
    return client;
  }
  const idle = () => expect.poll(() => coordinator.hasActiveWork()).toBe(false);
  return { database, app, store, coordinator, mock, revision, connection, configure, connect, idle, headers };
}
