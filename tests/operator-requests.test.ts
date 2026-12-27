import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/server/app.js';
import { BackupService } from '../src/server/backups.js';
import { unprotectBytes } from '../src/server/protected-files.js';
import { cleanup, fixture } from './support/operator-provider.js';

const invalid = { isError: true, value: { code: 'invalid_input' } };
const conflict = { isError: true, value: { code: 'request_id_conflict' } };
const target = { title: 'Hidden port', characterId: null, personaId: null };
const identify = z.object({ id: z.uuid(), chatRevision: z.number() });

test('creating a chat and testing a Connection require request IDs before any work, while discovery stays available', async () => {
  const { store, connect, connection, mock } = await fixture();
  const { call } = await connect(true);
  const version = store.libraryRevision();
  expect(await call('ore_edit', { action: 'create_chat', input: target })).toMatchObject(invalid);
  const diagnose = (action: string) => call('ore_provider', { action: 'diagnose', input: { action, connection, connectionId: 'main' } });
  expect(await diagnose('test')).toMatchObject(invalid);
  expect(store.libraryRevision()).toBe(version);
  expect(mock.requests).toEqual([]);
  expect((await diagnose('check')).isError).toBe(false);
  expect(mock.modelRequests).toHaveLength(1);
});

test('chat creation and its receipt commit together and replay after edits, restart and deletion without re-creating the chat', async () => {
  const { app, database, store, connect, configure } = await fixture();
  const { call } = await connect(true);
  const requestId = randomUUID();
  const create = { action: 'create_chat', input: { ...target, requestId } };
  const lookup = () => call('ore_read', { action: 'request_status', input: { requestId } });
  const version = store.libraryRevision();
  store.sqlite.exec("CREATE TEMP TRIGGER reject_receipt BEFORE INSERT ON branch_commands BEGIN SELECT RAISE(ABORT, 'synthetic rollback'); END");
  expect((await call('ore_edit', create)).isError).toBe(true);
  store.sqlite.exec('DROP TRIGGER reject_receipt');
  expect(store.libraryRevision()).toBe(version);
  expect((await lookup()).value).toEqual({ requestId, matches: [] });
  const [saved, duplicate] = await Promise.all([call('ore_edit', create), call('ore_edit', create)]);
  const { id: chatId, chatRevision } = identify.parse(saved.value);
  expect(duplicate).toEqual(saved);
  expect(store.libraryRevision()).toBe(version + 1);
  const add = { action: 'add_turn', chatId, input: { revision: chatRevision, requestId: randomUUID(), assistant: 'Not in receipts.' } };
  const added = await call('ore_edit', add);
  const { turnId, revision } = z.object({ turnId: z.uuid(), revision: z.number() }).parse(added.value);
  expect(await call('ore_edit', { ...create, input: { ...create.input, title: 'Changed' } })).toMatchObject(conflict);
  expect(await call('ore_edit', create)).toEqual(saved);
  await configure(false, true, { edit: false });
  expect(await call('ore_edit', create)).toMatchObject({ isError: true, value: { missing: ['edit'] } });
  const read = await lookup();
  expect(read.value).toMatchObject({ requestId, matches: [{ kind: 'create_chat', chatId, chatRevision, status: 'succeeded', exists: true }] });
  const manual = await call('ore_read', { action: 'request_status', input: { requestId: add.input.requestId } });
  expect(manual.value).toMatchObject({ matches: [{ kind: 'manual', turnId, revision }] });
  expect(JSON.stringify([read, manual])).not.toMatch(/Hidden port|Not in receipts/);
  await configure(false, true, { delete: true });
  await app.close();
  const reopened = await createApp({ database, databaseMustExist: true });
  cleanup.push(() => reopened.app.close());
  expect(await call('ore_edit', create)).toEqual(saved);
  const review = await call('ore_read', { action: 'chat_deletion_impact', chatId, input: { revision } });
  const { token } = z.object({ token: z.string() }).parse(review.value);
  expect((await call('ore_delete', { action: 'delete_chat', chatId, input: { revision, token } })).isError).toBe(false);
  expect((await lookup()).value).toMatchObject({ matches: [{ chatId, exists: false }] });
  expect(await call('ore_edit', create)).toEqual(saved);
  expect(reopened.store.libraries().chats.map(chat => chat.id)).toEqual(['main']);
});

test('a running test, a recovered result and an identical retry after restart dispatch one paid request', async () => {
  const { app, database, connect, configure, mock, connection, store } = await fixture();
  const { call } = await connect(true);
  const requestId = randomUUID();
  const input = { action: 'test', requestId, connection, connectionId: 'main' };
  const submit = (changes: object = {}) => call('ore_provider', { action: 'diagnose', input: { ...input, ...changes } });
  const lookup = () => call('ore_read', { action: 'request_status', input: { requestId } });
  mock.setMode('hold');
  const running = submit();
  try {
    await expect.poll(() => mock.requests.length).toBe(1);
    expect((await lookup()).value).toEqual({ requestId, matches: [{ kind: 'diagnose', status: 'running' }] });
    expect(await submit()).toMatchObject({ isError: true, value: { code: 'diagnostic_running' } });
    expect(await submit({ connection: { ...connection, model: 'other' } })).toMatchObject(conflict);
  } finally { mock.setMode('normal'); mock.finishAll(); }
  const saved = await running;
  expect(saved).toMatchObject({ isError: false, value: { requestId, response: 'The lantern flickers. 🕯',
    request: { body: { messages: [{ role: 'user', content: 'Hi' }] } } } });
  await configure(false);
  expect(await submit()).toMatchObject({ isError: true, value: { missing: ['api'] } });
  const read = await lookup();
  expect(read.value).toMatchObject({ requestId, matches: [{ kind: 'diagnose', status: 'succeeded', usage: expect.any(Object) }] });
  expect(JSON.stringify(read)).not.toMatch(/lantern|Hi|story-key|endpoint|request":/);
  expect(JSON.stringify(store.sqlite.prepare('SELECT * FROM branch_commands WHERE id=?').get(requestId))).not.toContain('synthetic-story-key');
  await configure(true);
  expect(await submit()).toEqual(saved);
  await app.close();
  const reopened = await createApp({ database, databaseMustExist: true });
  cleanup.push(() => reopened.app.close());
  expect(await submit()).toEqual(saved);
  expect(mock.requests).toHaveLength(1);
});

test.each(['broken', 'http-json-error', 'empty'] as const)('a failed %s diagnostic preserves its safe failure and never repeats dispatch', async mode => {
  const { store, mock, connect, connection } = await fixture();
  const { call } = await connect(true);
  const requestId = randomUUID();
  const command = { action: 'diagnose', input: { action: 'test', requestId, connectionId: 'main', connection } };
  mock.setMode(mode);
  const result = await call('ore_provider', command);
  expect(result.isError).toBe(true);
  mock.setMode('normal');
  expect(await call('ore_provider', command)).toEqual(result);
  const status = await call('ore_read', { action: 'request_status', input: { requestId } });
  const { code } = z.object({ code: z.string() }).parse(result.value);
  expect(status.value).toEqual({ requestId, matches: [{ kind: 'diagnose', status: 'failed', code }] });
  const row = store.sqlite.prepare('SELECT * FROM branch_commands WHERE id=?').get(requestId);
  expect(JSON.stringify([result, status, row])).not.toMatch(/synthetic-story-key|upstream-secret|upstream-header-secret/);
  expect(mock.requests).toHaveLength(1);
  expect((await call('ore_provider', { ...command, input: { ...command.input, requestId: randomUUID() } })).isError).toBe(false);
  expect(mock.requests).toHaveLength(2);
});

test('an interrupted diagnostic with no stored outcome cannot be dispatched again, even after restart', async () => {
  const { app, store, database, mock, connect, connection } = await fixture();
  const { call } = await connect(true);
  const requestId = randomUUID();
  const command = { action: 'diagnose', input: { action: 'test', requestId, connectionId: 'main', connection } };
  store.sqlite.exec("CREATE TEMP TRIGGER reject_result BEFORE UPDATE ON branch_commands BEGIN SELECT RAISE(ABORT, 'lost result'); END");
  expect((await call('ore_provider', command)).isError).toBe(true);
  expect(mock.requests).toHaveLength(1);
  await app.close();
  const reopened = await createApp({ database, databaseMustExist: true });
  cleanup.push(() => reopened.app.close());
  expect((await call('ore_read', { action: 'request_status', input: { requestId } })).value)
    .toEqual({ requestId, matches: [{ kind: 'diagnose', status: 'interrupted' }] });
  expect(await call('ore_provider', command)).toMatchObject({ isError: true, value: { code: 'diagnostic_interrupted' } });
  expect(mock.requests).toHaveLength(1);
});

test('a lost diagnostic reply is recoverable on reconnect without a second charge or a portable test history', async () => {
  const { store, mock, connect, configure, connection } = await fixture();
  const original = await connect(true);
  const requestId = randomUUID();
  const customParameters = { provider_options: { format: 'plain', enable: true }, optional_field: [3, 2, 1] };
  const input = { action: 'test', requestId, connectionId: 'main', connection: { ...connection, customParameters } };
  mock.setMode('hold');
  const lost = expect(original.call('ore_provider', { action: 'diagnose', input })).rejects.toThrow(/Outcome unknown/);
  try {
    await expect.poll(() => mock.requests.length).toBe(1);
    await configure(false, false);
    await lost;
  } finally { mock.setMode('normal'); mock.finishAll(); }
  const { call } = await connect(true);
  const lookup = () => call('ore_read', { action: 'request_status', input: { requestId } });
  await expect.poll(async () => (await lookup()).value).toMatchObject({ matches: [{ status: 'succeeded' }] });
  const originalResult = await call('ore_provider', { action: 'diagnose', input });
  expect(originalResult).toMatchObject({ isError: false, value: { response: 'The lantern flickers. 🕯', request: { body: customParameters } } });
  const backups = new BackupService(store, ':memory:');
  cleanup.push(() => backups.close());
  const file = await backups.export();
  try {
    const bytes = await unprotectBytes(readFileSync(file.path), 'backup', '', Number.MAX_SAFE_INTEGER);
    expect(bytes.includes(requestId)).toBe(false);
    expect(bytes.includes('The lantern flickers.')).toBe(false);
    const portable = new Database(bytes);
    try { expect(portable.prepare('SELECT id FROM branch_commands').all()).toEqual([]); }
    finally { portable.close(); }
  } finally { file.cleanup(); }
  expect((await lookup()).value).toMatchObject({ matches: [{ kind: 'diagnose', status: 'succeeded' }] });
  const repeat = (customParameters: object) => call('ore_provider', { action: 'diagnose', input: {
    ...input, connection: { ...connection, customParameters },
  } });
  expect(await repeat({ optional_field: [3, 2, 1], provider_options: { enable: true, format: 'plain' } })).toEqual(originalResult);
  expect(await repeat({ ...customParameters, optional_field: [1, 2, 3] })).toMatchObject(conflict);
  expect(mock.requests).toHaveLength(1);
});
