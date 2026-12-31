import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { cacheStatisticsSchema } from '../src/shared/cache-statistics.js';
import { createStoryApp } from './support/story-fixture.js';

it('limits statistics and safe resets to the authenticated owner and the reviewed Connection state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ore-cache-api-'));
  const { app, store } = await createStoryApp({ database: join(dir, 'test.sqlite') });
  try {
    const headers = { host: 'localhost', origin: 'http://localhost' };
    const setup = await app.inject({ method: 'POST', url: '/api/setup', headers, payload: { password: 'synthetic-owner-password' } });
    const auth = { ...headers, cookie: String(setup.headers['set-cookie']).split(';')[0] };
    const profile = { name: 'Private profile', endpoint: 'http://localhost:1234/v1', model: 'mock',
      contextWindow: 32000, maxOutputTokens: 1000, customParameters: {} };
    const pricing = { model: profile.model, endpoint: profile.endpoint, input: 2, output: 4, cached: 0.1 };
    store.saveSettings(store.snapshot().revision, { ...profile, pricing }, store.snapshot().settings, 'synthetic-secret');
    const url = '/api/library/connections/main/cache-statistics';
    const read = async () => {
      const response = await app.inject({ method: 'GET', url, headers: auth });
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toMatch(/synthetic-secret|Private profile|localhost|mock|synthetic-attempt/);
      return cacheStatisticsSchema.parse(response.json());
    };
    const reset = (token: string) => app.inject({ method: 'POST', url: url + '/reset', headers: auth, payload: { token } });
    expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: url.replace('main', 'missing'), headers: auth })).statusCode).toBe(404);
    const empty = await read();
    expect(empty).toMatchObject({ attempts: 0, canReset: false });
    expect((await reset('invalid')).statusCode).toBe(400);
    const record = (prefix: number, reads: number) => {
      const observation = { at: Date.now(), delayMs: 1000, prefix, reads, kind: 'story', previous: 'story', intervening: [] };
      store.sqlite.prepare(`INSERT INTO cache_events(connection_id,chat_id,source,attempt_id,kind,started,finished,facts)
        VALUES ('main','main','generation',?,'story',100,200,?)`)
        .run('synthetic-attempt-' + randomUUID(), JSON.stringify({ observation }));
    };
    for (let i = 0; i < 4; i++) record(150, 0);
    for (const size of [256, 256, 256, 384, 512]) record(size + 20, size);
    const learned = await read();
    expect(learned).toMatchObject({ attempts: 9, observations: 5, minimum: 256, block: 128, canReset: true });
    expect(learned.accuracy).toBeUndefined();
    expect((await reset(empty.token)).json().code).toBe('revision_conflict');
    expect((await app.inject({ method: 'POST', url: url + '/reset', headers, payload: { token: learned.token } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: url + '/reset', headers: { ...auth, origin: 'https://foreign.test' },
      payload: { token: learned.token } })).statusCode).toBe(403);
    const operation = store.begin(store.snapshot().revision, randomUUID(), 'Take the map.');
    expect((await reset(learned.token)).json().code).toBe('generation_running');
    store.finish(operation.id, 'cancelled', '');
    expect(await read()).toEqual(learned);

    store.saveLibrary(store.libraryRevision(), 'connections', { ...profile, pricing: { ...pricing, minimum: 0, block: 64 } }, 'main');
    const configured = await read();
    expect(configured.block).toBeUndefined();
    expect(configured.minimum).toBeUndefined();
    expect(configured.attempts).toBe(9);
    expect((await reset(learned.token)).json().code).toBe('revision_conflict');
    store.sqlite.exec("CREATE TEMP TRIGGER fail_reset BEFORE INSERT ON cache_resets BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END;");
    expect((await reset(configured.token)).statusCode).toBe(500);
    expect(await read()).toEqual(configured);
    store.sqlite.exec('DROP TRIGGER fail_reset');
    const result = await reset(configured.token);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ attempts: 0, observations: 0, canReset: false, connectionRevision: configured.connectionRevision });
    expect(await read()).toEqual(result.json());
    record(500, 384);
    const latest = await read();
    expect(latest).toMatchObject({ attempts: 1, canReset: true });
    expect((await reset(configured.token)).json()).toEqual(latest);
    expect(await read()).toEqual(latest);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
