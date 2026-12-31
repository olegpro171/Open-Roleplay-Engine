import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/server/app.js';
import { importConnection } from '../src/server/connection-files.js';
import { cardPng, padCardPng, quadrantPicture } from './support/pictures.js';
import { operatorHistoryLimit, operatorStatusSchema, standardOperatorPermissions, type OperatorPermissions } from '../src/shared/operator.js';
import { connectOperator } from './support/operator.js';

const path = '/api/application/operator';
const origin = { host: 'localhost', origin: 'http://localhost' };
let directory: string;
let database: string;
let app: Awaited<ReturnType<typeof createApp>>['app'];
let headers: Record<string, string>;
const clients = new Set<Awaited<ReturnType<typeof connectOperator>>>();
const identity = z.object({ id: z.string() });
const revision = z.object({ revision: z.number() });
const endpoint = () => z.object({ port: z.number(), token: z.string() }).parse(JSON.parse(readFileSync(database + '.operator/endpoint.json', 'utf8')));

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'ORE connector тест '));
  database = join(directory, 'story.sqlite');
  ({ app } = await createApp({ database }));
  const setup = await app.inject({ method: 'POST', url: '/api/setup', headers: origin, payload: { password: 'synthetic-operator-owner' } });
  expect(setup.statusCode).toBe(200);
  headers = { ...origin, cookie: String(setup.headers['set-cookie']).split(';')[0] };
});
afterEach(async () => {
  await app.close();
  for (const client of clients) await client.close();
  clients.clear();
  rmSync(directory, { recursive: true, force: true });
});

async function status() {
  return operatorStatusSchema.parse((await app.inject({ url: path, headers })).json());
}

async function configure(permissions: Partial<OperatorPermissions> = {}, enabled = true) {
  const { revision } = await status();
  const response = await app.inject({ method: 'PUT', url: path, headers, payload: {
    revision, settings: { enabled, permissions: { ...standardOperatorPermissions, ...permissions } },
  } });
  expect(response.statusCode, response.body).toBe(200);
  return operatorStatusSchema.parse(response.json());
}

async function connect(permissions?: Partial<OperatorPermissions>) {
  const { setup } = await configure(permissions);
  if (!setup) throw new Error('Setup unavailable');
  const client = await connectOperator(setup);
  clients.add(client);
  return client;
}

test('a read-only desktop agent discovers knowledge, follows search results to facts and gets live action schemas', async () => {
  const client = await connect({ edit: false });
  expect(client.initialization).toMatchObject({ instructions: expect.stringMatching(/ore_help.*search.*topic.*fact/i) });
  const listing = await client.rpc('tools/list', {});
  expect(listing).toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({
    name: 'ore_help', description: expect.stringMatching(/search.*topic.*fact/i),
    inputSchema: expect.objectContaining({ properties: {
      action: expect.anything(), kind: expect.anything(), list: expect.anything(), check: expect.anything(),
      search: expect.anything(), topic: expect.anything(), fact: expect.anything(),
    } }),
  })]) });
  const { tools } = z.object({ tools: z.array(z.object({ name: z.string(), inputSchema: z.unknown() })) }).parse(listing);
  for (const name of ['ore_edit', 'ore_delete', 'ore_generate']) {
    expect(tools.find(tool => tool.name === name)?.inputSchema).toMatchObject({ properties: { expectedGroupId: { type: 'string' } } });
  }
  const help = async (args: Record<string, unknown>) => client.call('ore_help', args);
  for (const action of ['add_turn', 'delete_turn', 'send', 'cancel_generation', 'repair_action', 'confirm_job_deletion']) {
    expect((await help({ action })).value).toMatchObject({ optionalArguments: ['expectedGroupId'] });
  }
  for (const action of ['story', 'create_chat']) {
    const { value } = await help({ action });
    expect(value).toMatchObject({ action });
    expect(value).not.toHaveProperty('optionalArguments');
  }
  const original = await help({});
  expect(original.value).toMatchObject({ epoch: 'initial', permissions: { edit: false },
    tools: { ore_read: expect.arrayContaining(['inspect_lore']), ore_edit: expect.arrayContaining(['create_record']) } });
  expect(original.value).not.toHaveProperty('facts');
  const results = await help({ search: 'lorebooks' });
  const { topic, title } = z.object({ results: z.array(z.object({ topic: z.string(), title: z.string().min(1) })) })
    .parse(results.value).results[0];
  expect(topic).toBe('lorebooks');
  expect((await help({ list: 'topics' })).value).toMatchObject({ topics: expect.arrayContaining([expect.objectContaining({ topic, title })]) });
  const details = await help({ topic });
  expect(details.value).not.toHaveProperty('language');
  expect(details.value).toMatchObject({ topic, title, actions: expect.arrayContaining(['inspect_lore']),
    facts: expect.arrayContaining([expect.objectContaining({ id: 'lorebooks.scan' })]) });
  expect((await help({ fact: 'lorebooks.scan' })).value).toMatchObject({
    fact: { id: 'lorebooks.scan', source: 'docs/COMPATIBILITY.md', content: expect.any(String) },
  });
  expect((await help({ action: 'inspect_lore' })).value).toMatchObject({
    tool: 'ore_read', requiredArguments: ['chatId'], input: { properties: { draft: { type: 'string' } } },
  });
  expect((await help({ action: 'create_record', kind: 'lorebooks' })).value).toMatchObject({
    tool: 'ore_edit', requiredPermissions: ['edit'], input: { properties: { kind: { const: 'lorebooks' } } },
  });
  expect(await help({ topic, action: 'send' })).toMatchObject({ isError: true, value: { code: 'ambiguous_help' } });
  expect(await help({ fact: 'no.such.fact' })).toMatchObject({ isError: true, value: { code: 'unknown_fact' } });
  expect(await help({ action: 'unknown' })).toMatchObject({ isError: true, value: { code: 'unknown_action' } });
  expect((await status()).history).toEqual([]);
});

test('every named action advertises structured inputs and retry behavior, including destructive commands', async () => {
  const { call, rpc } = await connect({ edit: false });
  const { tools } = z.object({ tools: z.record(z.string(), z.array(z.string())) }).parse((await call('ore_help', {})).value);
  const discovery = z.object({ tools: z.array(z.object({ name: z.string(), inputSchema: z.unknown() })) })
    .parse(await rpc('tools/list', {}));
  expect(tools.ore_read).toContain('chat_deletion_impact');
  for (const [tool, actions] of Object.entries(tools)) {
    expect(discovery.tools.find(item => item.name === tool)?.inputSchema, tool)
      .toMatchObject({ properties: { action: { enum: actions } } });
    for (const action of actions) {
      const result = await call('ore_help', { action });
      expect(result.isError, action).not.toBe(true);
      expect(result.value, action).toMatchObject({ action, tool, input: expect.any(Object), retry: expect.any(String) });
    }
  }
  const remove = await call('ore_help', { action: 'delete_turn' });
  expect(remove.value).toMatchObject({ input: { required: ['revision'], properties: { memoryImpactToken: { type: 'string' } } } });
  expect((await call('ore_help', { action: 'delete_chat' })).value).toMatchObject({
    reviewAction: 'chat_deletion_impact', requiredArguments: ['chatId'], optionalArguments: ['expectedGroupId'],
    input: { required: expect.arrayContaining(['revision', 'token']) },
  });
  const parameters = { type: 'object', properties: {
    temperature: { minimum: 0, maximum: 2 }, top_p: { minimum: 0, maximum: 1 }, stop: expect.any(Object),
  } };
  for (const action of ['patch_record', 'create_record', 'update_record']) {
    const field = action === 'patch_record' ? 'changes' : 'data';
    const help = await call('ore_help', { action, kind: 'connections' });
    expect(help.value).toMatchObject({ input: { properties: { [field]: { properties: { customParameters: parameters } } } } });
  }
  const help = await call('ore_help', { action: 'diagnose' });
  const { oneOf } = z.object({ input: z.object({ oneOf: z.array(z.unknown()).length(2) }) }).parse(help.value).input;
  for (const choice of oneOf) expect(choice).toMatchObject({ properties: { connection: { properties: { customParameters: parameters } } } });
  expect((await status()).history).toEqual([]);
});

test('permission checks distinguish repair choices and indirect removals without running or logging commands', async () => {
  const { call } = await connect();
  const help = async (action: string, check?: object) => (await call('ore_help', { action, check })).value;
  const repair = { id: randomUUID(), input: { requestId: randomUUID(), revision: 0, action: 'close' } };
  expect(await help('repair_action')).toMatchObject({ requiredPermissions: ['edit'], conditionalPermissions: [{ permission: 'api' }] });
  expect(await help('repair_action', repair)).toMatchObject({ permissionCheck: { allowed: true, missing: [] } });
  expect(await help('repair_action', { ...repair, input: { ...repair.input, action: 'regenerate' } }))
    .toMatchObject({ permissionCheck: { allowed: false, missing: ['api'] } });
  for (const action of ['resolve_refusals', 'import_summaries']) {
    expect(await help(action)).toMatchObject({ requiredPermissions: ['edit'], conditionalPermissions: [{ permission: 'delete' }] });
  }
  const update = { id: 'default', input: { kind: 'prompts', revision: 0, data: { name: 'New', blocks: [] } } };
  expect(await help('update_record', update)).toMatchObject({ permissionCheck: { allowed: false, missing: ['delete'] } });
  const proposed = { input: { kind: 'connections', revision: 0, data: { name: 'Mock', endpoint: 'https://example.invalid/v1',
    model: 'mock', contextWindow: 8000, maxOutputTokens: 512, customParameters: {} }, apiKey: 'synthetic-secret' } };
  const result = await help('create_record', proposed);
  expect(result).toMatchObject({ permissionCheck: { allowed: false, missing: ['connections'] } });
  expect(JSON.stringify(result)).not.toContain('synthetic-secret');
  expect((await status()).history).toEqual([]);
  expect((await call('ore_read', { action: 'list_library' })).value).toMatchObject({ connections: [] });
  expect(await call('ore_edit', { action: 'update_record', ...update })).toMatchObject({ isError: true, value: { missing: ['delete'] } });
  await configure({ edit: false });
  const denied = await call('ore_edit', { action: 'update_record', ...update, id: randomUUID() });
  expect(denied).toMatchObject({ isError: true, value: { code: 'permission_denied', missing: ['edit'] } });
  expect((await status()).history[0]).toMatchObject({ action: 'update_record', outcome: 'denied' });
});

test('only local owners can enable the connector, and revocation blocks existing and newly launched clients', async () => {
  const initial = await status();
  expect(initial).toEqual({ settings: { enabled: false, permissions: standardOperatorPermissions }, revision: 0, setup: null, history: [] });
  expect(existsSync(database + '.operator')).toBe(false);
  const payload = { revision: 0, settings: { ...initial.settings, enabled: true } };
  expect((await app.inject({ method: 'PUT', url: path, headers: origin, payload })).statusCode).toBe(401);
  expect((await app.inject({ method: 'PUT', url: path, headers: { ...headers, origin: 'https://elsewhere.invalid' }, payload })).statusCode).toBe(403);
  for (const method of ['GET', 'PUT', 'POST']) {
    const result = await app.inject({ method, url: path + (method === 'POST' ? '/clear' : ''), headers,
      remoteAddress: '192.168.1.20', ...(method !== 'GET' ? { payload } : {}) });
    expect(result.statusCode).toBe(403);
  }
  const client = await connect();
  const { setup } = await status();
  if (!setup) throw new Error('Setup unavailable');
  expect((await app.inject({ method: 'PUT', url: path, headers, payload })).statusCode).toBe(409);
  const { token, port } = endpoint();
  expect(JSON.stringify(await status())).not.toContain(token);
  const unauthenticated = createConnection({ port, host: '127.0.0.1' });
  let output = '';
  unauthenticated.on('data', bytes => { output += bytes; });
  unauthenticated.write('0'.repeat(token.length) + '\n');
  await once(unauthenticated, 'close');
  expect(output).toBe('');
  for (const url of ['/api/library', path]) {
    const response = await app.inject({ url, headers: { ...origin, authorization: 'Bearer ' + token, 'x-ore-operator': token } });
    expect(response.statusCode).toBe(401);
  }
  const listing = await client.rpc('tools/list', {});
  expect(listing).toMatchObject({ tools: expect.arrayContaining([
    expect.objectContaining({ name: 'ore_read', annotations: expect.objectContaining({ readOnlyHint: true }) }),
    expect.objectContaining({ name: 'ore_generate' }),
  ]) });
  expect(JSON.stringify(listing)).not.toMatch(/operator\/clear|api\/setup|api\/login/);
  expect(await client.call('ore_help', { action: 'create_record', kind: 'personas' })).toMatchObject({
    value: { tool: 'ore_edit', input: { properties: { kind: { const: 'personas' } } } },
  });
  await configure({}, false);
  expect(existsSync(database + '.operator/endpoint.json')).toBe(false);
  await expect(client.call('ore_read', { action: 'list_chats' })).rejects.toThrow(/Request not sent/);
  await expect(connectOperator(setup)).rejects.toThrow(/Request not sent/);
  await configure({ edit: false });
  expect(endpoint().token).not.toBe(token);
  expect((await client.call('ore_help', { action: 'story' })).value).toMatchObject({ permissions: { edit: false } });
  expect(await client.call('ore_edit', { action: 'create_chat', input: { title: 'Revoked' } }))
    .toMatchObject({ isError: true, value: { missing: ['edit'] } });
});

test('two open desktop clients can read the same story across ORE restarts without relaunching', async () => {
  const first = await connect();
  const second = await connect();
  const { id: chatId } = identity.parse((await first.call('ore_edit', { action: 'import_chat', input: {
    requestId: randomUUID(), title: 'Harbor', turns: [{ user: 'Go.', assistant: 'Fog.', complete: true }],
  } })).value);
  const read = (client: typeof first) => client.call('ore_read', { action: 'story', chatId });
  const story = await read(first);
  expect(story.value).toMatchObject({ totalTurns: 1, page: { turns: [{ assistant: { text: 'Fog.' } }] } });
  expect(await read(second)).toEqual(story);
  const tools = await first.rpc('tools/list', {});
  expect([first.toolUpdates, second.toolUpdates]).toEqual([0, 0]);
  for (let restart = 0; restart < 2; restart++) {
    const { token } = endpoint();
    await app.close();
    ({ app } = await createApp({ database, databaseMustExist: true }));
    expect(endpoint().token).not.toBe(token);
    expect(await Promise.all([read(first), read(second)])).toEqual([story, story]);
    expect([first.toolUpdates, second.toolUpdates]).toEqual([restart + 1, restart + 1]);
    expect(await first.rpc('tools/list', {})).toEqual(tools);
  }
});

test('an independent grant survives sign-out and restart with bounded metadata and a working Clear action', async () => {
  const client = await connect({ edit: false });
  const { token } = endpoint();
  const { setup } = await status();
  if (!setup) throw new Error('No setup');
  await app.inject({ method: 'POST', url: '/api/logout', headers, payload: {} });
  expect((await app.inject({ url: path, headers })).statusCode).toBe(401);
  expect((await client.call('ore_read', { action: 'list_chats' })).value).toMatchObject({ chats: [] });
  for (let i = 0; i < operatorHistoryLimit; i++) {
    expect(await client.call('ore_edit', { action: 'create_chat', input: { title: 'private diary' } })).toMatchObject({ isError: true, value: { missing: ['edit'] } });
  }
  await app.close();
  ({ app } = await createApp({ database, databaseMustExist: true }));
  expect(endpoint().token).not.toBe(token);
  const reopened = await connectOperator(setup);
  clients.add(reopened);
  expect((await reopened.call('ore_read', { action: 'list_chats' })).value).toMatchObject({ chats: [] });
  const login = await app.inject({ method: 'POST', url: '/api/login', headers: origin, payload: { password: 'synthetic-operator-owner' } });
  headers.cookie = String(login.headers['set-cookie']).split(';')[0];
  const { history } = await status();
  expect(history).toHaveLength(operatorHistoryLimit);
  expect(history[0]).toMatchObject({ action: 'list_chats', outcome: 'ok' });
  expect(history.at(-1)).toMatchObject({ action: 'create_chat', outcome: 'denied' });
  expect(readFileSync(database + '.operator/settings.json', 'utf8')).not.toContain('private diary');
  expect((await app.inject({ method: 'POST', url: path + '/clear', headers, payload: {} })).statusCode).toBe(200);
  expect((await status()).history).toEqual([]);
  await app.close();
  ({ app } = await createApp({ database, databaseMustExist: true }));
  expect((await status()).history).toEqual([]);
});

test('the operator imports a story, finds and edits a turn, forks it and exports the branch without a model call', async () => {
  const { call } = await connect();
  const input = { requestId: randomUUID(), title: 'Cove', turns: [
    { user: 'A lantern.', assistant: 'Fog gathers.', complete: true },
    { user: 'Another step.', assistant: 'Salt.', complete: true },
  ] };
  const imported = await call('ore_edit', { action: 'import_chat', input });
  const chatId = identity.parse(imported.value).id;
  expect(await call('ore_edit', { action: 'import_chat', input })).toEqual(imported);
  const chats = await call('ore_read', { action: 'list_chats' });
  expect(chats.value).toMatchObject({ chats: [{ id: chatId, title: 'Cove', turnCount: 2 }] });
  const search = await call('ore_read', { action: 'search', chatId, input: { query: 'fog' } });
  expect(search.value).not.toHaveProperty('map');
  const dense = await call('ore_read', { action: 'search', chatId, input: { query: 'a', detail: 'full', mapBins: 1 } });
  // “A lantern.” and “Fog gathers.” have three hits before the second turn.
  expect(dense.value).toMatchObject({ total: 5, map: [{ runs: [{ first: 1, last: 2, firstResult: 0, nextResults: [3] }] }] });
  const { hits: [hit], revision: before } = revision.extend({ hits: z.array(identity) }).parse(search.value);
  const edit = { action: 'edit_turn', chatId, id: hit.id, part: 'assistant', input: { revision: before, requestId: randomUUID(), text: 'Rain.' } };
  const updated = await call('ore_edit', edit);
  const after = revision.parse(updated.value).revision;
  expect(after).toBeGreaterThan(before);
  const stale = await call('ore_edit', { ...edit, input: { ...edit.input, requestId: randomUUID(), text: 'Gust.' } });
  expect(stale).toMatchObject({ isError: true, value: { code: 'revision_conflict' } });
  const fork = await call('ore_edit', { action: 'fork_branch', chatId, input: { revision: after, requestId: randomUUID(), name: 'Earlier', through: hit.id } });
  const branch = identity.parse(fork.value).id;
  const story = await call('ore_read', { action: 'story', chatId: branch });
  expect(story.value).toMatchObject({ totalTurns: 1, page: { turns: [{ assistant: { text: 'Rain.' } }] } });
  const branchRevision = revision.parse(story.value).revision;
  const exported = await call('ore_read', { action: 'export_transcript', chatId: branch, input: { revision: branchRevision } });
  expect(exported.value).toMatchObject({ text: expect.stringContaining('Rain.') });
  const remove = { action: 'delete_branch', chatId: branch, input: { revision: branchRevision } };
  expect(await call('ore_delete', remove)).toMatchObject({ isError: true, value: { missing: ['delete'] } });
  const review = await call('ore_read', { ...remove, action: 'branch_deletion_impact' });
  const { token } = z.object({ token: z.string() }).parse(review.value);
  await configure({ delete: true });
  expect(await call('ore_delete', remove)).toMatchObject({ isError: true, value: { code: 'invalid_input' } });
  expect(await call('ore_delete', { ...remove, input: { ...remove.input, token } }))
    .toMatchObject({ isError: false, value: { deletedBranchId: branch, remainingBranchId: chatId, id: chatId, chatId } });
  expect((await call('ore_read', { action: 'list_chats' })).value).toMatchObject({ chats: [{ id: chatId, turnCount: 2 }] });
});

test('expectedGroupId guards manual writes, replays and deletions and rejects unrelated actions', async () => {
  const { call } = await connect({ delete: true });
  const create = { action: 'create_chat', input: { requestId: randomUUID(), title: 'Harbor', characterId: null, personaId: null } };
  const { id: chatId } = identity.parse((await call('ore_edit', create)).value);
  const { groupId, revision: before } = revision.extend({ groupId: z.string() })
    .parse((await call('ore_read', { action: 'overview', chatId })).value);
  const target = { chatId, expectedGroupId: groupId };
  const wrong = { expectedGroupId: randomUUID() };
  const mismatch = { isError: true, value: { code: 'group_mismatch' } };
  const story = async () => (await call('ore_read', { action: 'story', chatId })).value;
  expect(await call('ore_edit', { ...create, ...target })).toMatchObject({ isError: true, value: { code: 'invalid_input' } });
  expect((await call('ore_read', { action: 'list_chats' })).value).toMatchObject({ chats: [{ id: chatId, groupId }] });

  const add = { action: 'add_turn', ...target, input: { revision: before, requestId: randomUUID(), assistant: 'Fog gathers.' } };
  expect(await call('ore_edit', { ...add, ...wrong })).toMatchObject(mismatch);
  expect(await story()).toMatchObject({ revision: before, totalTurns: 0 });
  const saved = await call('ore_edit', add);
  const { turnId, revision: after } = revision.extend({ turnId: z.uuid() }).parse(saved.value);
  expect(await call('ore_edit', { ...add, ...wrong })).toMatchObject(mismatch);
  expect(await call('ore_edit', add)).toEqual(saved);

  const remove = { action: 'delete_turn', ...target, id: turnId, input: { revision: after } };
  expect(await call('ore_delete', { ...remove, ...wrong })).toMatchObject(mismatch);
  expect(await story()).toMatchObject({ revision: after, totalTurns: 1, latestTurn: { id: turnId } });
  expect((await call('ore_delete', remove)).isError).toBe(false);
  expect(await story()).toMatchObject({ totalTurns: 0 });
});

test('conflicting targets cannot select a sibling branch or turn one record read into a collection read', async () => {
  const { call } = await connect({ delete: true });
  const create = await call('ore_edit', { action: 'import_chat', input: { requestId: randomUUID(), title: 'Harbor',
    turns: [{ user: 'A lantern.', assistant: 'Fog gathers.', complete: true }] } });
  const chatId = identity.parse(create.value).id;
  const { groupId, revision: before } = revision.extend({ groupId: z.string() })
    .parse((await call('ore_read', { action: 'overview', chatId })).value);
  const copy = await call('ore_edit', { action: 'fork_branch', chatId, input: { revision: before, requestId: randomUUID(), name: 'Other ending' } });
  const alternate = identity.parse(copy.value).id;
  const invalid = { isError: true, value: { code: 'invalid_input' } };
  const list = async () => (await call('ore_read', { action: 'list_chats' })).value;
  const both = await list();
  const review = await call('ore_read', { action: 'branch_deletion_impact', chatId, input: { revision: before } });
  const { token } = z.object({ token: z.string() }).parse(review.value);
  const remove = { action: 'delete_branch', chatId, expectedGroupId: groupId, input: { revision: before, token } };
  expect(await call('ore_delete', { ...remove, id: alternate })).toMatchObject(invalid);
  expect(await call('ore_delete', { ...remove, input: { ...remove.input, id: alternate } })).toMatchObject(invalid);
  expect(await call('ore_delete', { ...remove, chatId: alternate })).toMatchObject({ isError: true, value: { code: 'deletion_review_changed' } });
  const save = await call('ore_edit', { action: 'save_draft', chatId, input: {
    baseRevision: 0, text: 'Unsent ending', edit: { editorId: randomUUID(), sequence: 1 },
  } });
  expect(save.isError).toBe(false);
  expect(await call('ore_delete', remove)).toMatchObject({ isError: true, value: { code: 'deletion_review_changed' } });
  const next = await call('ore_read', { action: 'branch_deletion_impact', chatId, input: { revision: before } });
  expect(next.value).toMatchObject({ deletedBranchId: chatId, remainingBranchId: alternate, turnCount: 1,
    draft: { revision: 1, hasText: true }, regenerationDraft: { hasText: false } });
  expect(JSON.stringify(next)).not.toContain('Unsent ending');
  const { latestTurnId, token: current } = z.object({ latestTurnId: z.uuid(), token: z.string() }).parse(next.value);
  const regeneration = await call('ore_edit', { action: 'save_regeneration_draft', chatId, input: {
    baseRevision: 0, turnId: latestTurnId, text: 'Keep this, too.',
  } });
  expect(regeneration.isError).toBe(false);
  expect(await call('ore_delete', { ...remove, input: { revision: before, token: current } }))
    .toMatchObject({ isError: true, value: { code: 'deletion_review_changed' } });
  expect(await list()).toEqual(both);
  const input = { kind: 'prompts', fields: ['blocks'] };
  const misdirected = await call('ore_read', { action: 'library', id: 'default', input });
  expect(misdirected).toMatchObject(invalid);
  expect(misdirected.value).not.toHaveProperty('prompts');
  expect((await call('ore_read', { action: 'library', input: { ...input, id: 'default' } })).value)
    .toMatchObject({ prompts: [{ id: 'default', blocks: expect.any(Array) }] });
  expect(await call('ore_read', { action: 'list_library', input: { id: 'default' } })).toMatchObject(invalid);
});

test('MCP draft replacement protects newer browser text and distinguishes replays from superseded sequences', async () => {
  const { call } = await connect();
  const created = await call('ore_edit', { action: 'import_chat', input: { requestId: randomUUID(), title: 'Harbor',
    turns: [{ user: 'A lantern.', assistant: 'Fog gathers.', complete: true }] } });
  const chatId = identity.parse(created.value).id;
  const save = (input: object) => call('ore_edit', { action: 'save_draft', chatId, input });
  const draft = async () => (await call('ore_read', { action: 'draft', chatId })).value;
  const edit = { editorId: randomUUID(), sequence: 2 };
  const first = { edit, baseRevision: 0, text: 'I signal.' };
  const applied = await save(first);
  const replay = await save(first);
  const old = await save({ ...first, edit: { ...edit, sequence: 1 }, baseRevision: 1, text: 'Late save' });
  expect(old).toMatchObject({ isError: true, value: { code: 'draft_superseded' } });
  expect((await status()).history.slice(0, 3)).toMatchObject([
    { action: 'save_draft', outcome: 'failed' }, { action: 'save_draft', outcome: 'ok' }, { action: 'save_draft', outcome: 'ok' },
  ]);
  expect(await draft()).toMatchObject({ text: first.text, revision: 1 });
  const browser = { baseRevision: 0, edit: { editorId: randomUUID(), sequence: 1 }, text: 'I lower the lantern.' };
  const response = await app.inject({ method: 'PUT', url: '/api/chats/' + chatId + '/draft', headers, payload: browser });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({ revision: 2, text: browser.text });
  expect(await save(first)).toMatchObject({ isError: true, value: { code: 'draft_changed' } });
  expect(await save({ ...first, baseRevision: null })).toMatchObject({ isError: true, value: { code: 'invalid_input' } });
  expect(await draft()).toMatchObject({ revision: 2, text: browser.text });
  expect(applied.value).toMatchObject({ revision: 1, outcome: 'applied' });
  expect(replay.value).toMatchObject({ revision: 1, outcome: 'already_saved' });
  expect(old.value).toMatchObject({ revision: 1, outcome: 'superseded' });
  expect(JSON.stringify([applied, replay, old])).not.toContain(first.text);
});

test('Connection writes, ordinary preferences and phone security use separate live permissions', async () => {
  const { call } = await connect();
  const libraryRevision = revision.parse((await call('ore_read', { action: 'list_library' })).value).revision;
  const data = { name: 'Mock', endpoint: 'http://127.0.0.1:10001/v1', model: 'a', contextWindow: 32000, maxOutputTokens: 300, customParameters: {} };
  const command = { action: 'create_record', input: { revision: libraryRevision, kind: 'connections', data, apiKey: 'private-provider-key' } };
  expect(await call('ore_edit', command)).toMatchObject({ isError: true, value: { missing: ['connections'] } });
  await configure({ connections: true });
  const { id } = identity.parse((await call('ore_edit', command)).value);
  const current = await call('ore_read', { action: 'library', input: { kind: 'connections', id } });
  expect(current.value).toMatchObject({ connections: [{ id, name: 'Mock', hasApiKey: true }] });
  expect(JSON.stringify(current)).not.toContain('private-provider-key');
  const exported = await call('ore_read', { action: 'export_connection', id });
  const { base64 } = z.object({ base64: z.string() }).parse(exported.value);
  const profile = await importConnection(base64, '');
  expect(profile.connection.name).toBe('Mock');
  expect(profile.apiKey).toBeUndefined();
  expect((await call('ore_read', { action: 'export_connection', id, input: { includeApiKey: true } })).isError).toBe(true);
  const prefs = await call('ore_read', { action: 'chat_behavior' });
  const behavior = revision.extend({ settings: z.record(z.string(), z.unknown()) }).parse(prefs.value);
  const change = { action: 'set_chat_behavior', input: { ...behavior, settings: { ...behavior.settings, memoryMaxRetries: 7 } } };
  expect(await call('ore_settings', change)).toMatchObject({ isError: true, value: { missing: ['settings'] } });
  await configure({ settings: true });
  expect((await call('ore_settings', change)).value).toMatchObject({ settings: { memoryMaxRetries: 7 } });
  const certificate = { action: 'manage_certificate', input: { revision: 0, action: 'create' } };
  expect(await call('ore_network', certificate)).toMatchObject({ isError: true, value: { missing: ['network'] } });
  await configure({ network: true });
  expect((await call('ore_network', certificate)).value).toMatchObject({ hasCertificate: true });
  expect((await call('ore_read', { action: 'phone_access' })).value).toMatchObject({ hasCertificate: true, settings: { enabled: false } });
  const update = { ...command, action: 'update_record', id, input: { ...command.input, revision: revision.parse(current.value).revision } };
  expect(await call('ore_edit', update)).toMatchObject({ isError: true, value: { missing: ['connections'] } });
  expect(readFileSync(database + '.operator/settings.json', 'utf8')).not.toContain('private-provider-key');
});

test('a client can import its own character card and inspect the saved image without giving ORE a file path', async () => {
  const { call, rpc } = await connect();
  const data = { name: 'Keeper', description: 'Fog', personality: '', scenario: '', first_mes: '', mes_example: '' };
  const bytes = cardPng(await quadrantPicture(), { spec: 'chara_card_v3', data });
  const card = { kind: 'characters', requestId: randomUUID(), tagPolicy: 'none',
    revision: revision.parse((await call('ore_read', { action: 'list_library' })).value).revision };
  expect((await call('ore_edit', { action: 'import_card', input: { ...card, path: database } })).isError).toBe(true);
  const created = await call('ore_edit', { action: 'import_card', input: { ...card, base64: bytes.toString('base64') } });
  const { ids: [id] } = z.object({ ids: z.array(z.string()) }).parse(created.value);
  const pictures = await call('ore_read', { action: 'library', input: { kind: 'characterPictures', id } });
  const { characterPictures: [{ key }] } = z.object({ characterPictures: z.array(z.object({ key: z.string() })) }).parse(pictures.value);
  const thumbnail = await rpc('tools/call', { name: 'ore_read', arguments: { action: 'character_picture', kind: 'thumbnail', key, id } });
  expect(thumbnail).toMatchObject({ content: [{ type: 'image', mimeType: 'image/png', data: expect.stringMatching(/^iVBOR/) }] });
  const remove = { action: 'update_record', id, input: { ...card, requestId: randomUUID(), data, expectedPicture: key,
    revision: revision.parse(pictures.value).revision, picture: { mode: 'remove' } } };
  expect(await call('ore_edit', remove)).toMatchObject({ isError: true, value: { missing: ['delete'] } });
});

test('MCP uses the reviewed binary card path for large files, permissions and exact retries', async () => {
  const { call } = await connect({ edit: false });
  const data = { name: 'Keeper', tags: ['Author tag'], character_book: { entries: [
    { keys: ['ship'], enabled: true, content: 'Harbor', insertion_order: 0, position: 2, extensions: { custom_flag: true } },
    { keys: [], enabled: true, content: 'Mystery', insertion_order: 1, position: '10' },
  ] } };
  const bytes = padCardPng(cardPng(await quadrantPicture(), { spec: 'chara_card_v2', character_book: { entries: [] }, data }), 10_500_000);
  const base64 = bytes.toString('base64');
  const preview = await call('ore_read', { action: 'preview_card', input: { base64 } });
  expect(preview.isError, JSON.stringify(preview.value).slice(0, 250)).toBe(false);
  const { revision: rev, digest } = revision.extend({ digest: z.string().length(64) }).parse(preview.value);
  expect(preview.value).toMatchObject({ book: { entries: 2 }, picture: { status: 'ready' },
    diagnostics: expect.arrayContaining([
      expect.objectContaining({ code: 'unsupported_position' }),
      expect.objectContaining({ code: 'ignored_root_character_book' }),
      expect.objectContaining({ code: 'unsupported_extension', field: 'extensions.custom_flag' }),
    ]) });
  const input = { revision: rev, requestId: randomUUID(), kind: 'characters', base64, digest };
  const action = 'import_card';
  expect(await call('ore_edit', { action, input })).toMatchObject({ isError: true, value: { code: 'permission_denied' } });
  await configure({ edit: true });
  expect(await call('ore_edit', { action, input: { ...input, base64: Buffer.from('{"name":"Other"}').toString('base64') } }))
    .toMatchObject({ isError: true, value: { code: 'card_file_changed' } });
  const result = await call('ore_edit', { action, input });
  expect(result.value).toMatchObject({ books: [{ entries: 2 }], picture: { saved: true } });
  const { ids: [id], books: [{ id: bookId }] } = z.object({ ids: z.array(z.string()), books: z.array(identity) }).parse(result.value);
  expect((await call('ore_edit', { action, input })).value).toMatchObject({ ids: [id], books: [{ id: bookId }] });
  const exported = await call('ore_read', { action: 'export_record', kind: 'characters', id });
  expect(exported.value).toMatchObject({ spec: 'chara_card_v2', data: { character_book: { entries: [
    { enabled: true, extensions: { position: 2 } }, { enabled: false, extensions: { ore: { placement: 'unplaced' } } },
  ] } } });
  const review = await call('ore_read', { action: 'export_record', kind: 'characters', id, input: { review: true } });
  expect(review.value).toMatchObject({ value: exported.value, diagnostics: expect.arrayContaining([
    expect.objectContaining({ code: 'embedded_tags_included' }), expect.objectContaining({ code: 'picture_omitted' }),
  ]) });
  expect(exported.value).toMatchObject({ data: { tags: ['Author tag'] } });
  const json = Buffer.from(JSON.stringify({ name: 'Large JSON', extra: 'x'.repeat(2_000_000) }));
  expect((await call('ore_read', { action: 'preview_card', input: { base64: json.toString('base64') } })).value)
    .toMatchObject({ name: 'Large JSON', digest: expect.any(String) });
  expect((await call('ore_read', { action: 'preview_card', input: { base64: 'not base64' } })).isError).toBe(true);
}, 30_000);

test('MCP reviews normalized exports and requires a known placement before enabling imported entries', async () => {
  const { call } = await connect({ edit: false });
  const value = { entries: { '9': { content: 'Dusk.', key: ['bell'], position: 7, group: 'foreign' } } };
  const review = await call('ore_read', { action: 'preview_lorebook', input: { value } });
  expect(review.value).toMatchObject({ book: { entries: [{ placement: 'unplaced', enabled: false }] } });
  const rev = revision.parse((await call('ore_read', { action: 'list_library' })).value).revision;
  const commit = { action: 'import_lorebook', input: { value, revision: rev, requestId: randomUUID() } };
  expect(await call('ore_edit', commit)).toMatchObject({ isError: true, value: { code: 'permission_denied' } });
  await configure({ edit: true });
  const { id } = identity.parse((await call('ore_edit', commit)).value);
  const summary = await call('ore_read', { action: 'list_lorebook_entries', id });
  expect(summary.value).toMatchObject({ entries: [{ enabled: false, placement: 'unplaced' }] });
  const { entries: [{ id: entryId, revision: entryRevision }] } = z.object({ entries: z.array(identity.extend({ revision: z.string() })) })
    .parse(summary.value);
  const change = (changes: object) => call('ore_edit', { action: 'update_lorebook_entry', id, input: { entryId, revision: entryRevision, changes } });
  expect((await change({ enabled: true })).isError).toBe(true);
  expect(await change({ content: '@@dont_activate\n'.repeat(257) + 'Too many controls.' }))
    .toMatchObject({ isError: true, value: { code: 'lore_directive_limit' } });
  expect((await change({ placement: 'after_note', enabled: true })).isError).toBe(false);
  expect(await change({ placement: 'history' })).toMatchObject({ isError: true, value: { code: 'revision_conflict' } });
  const result = await call('ore_read', { action: 'export_record', id, kind: 'lorebooks', input: { review: true } });
  expect(result.value).toMatchObject({ format: 'world_info', diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'archive_omitted' })]),
    value: { entries: { 0: { content: 'Dusk.', key: ['bell'], position: 3, disable: false } } } });
  expect(JSON.stringify(result.value)).not.toContain('foreign');
  const description = await call('ore_help', { action: 'export_record' });
  expect(description.value).toMatchObject({ input: { properties: { review: { type: 'boolean' } } } });
});

test('a read-only agent can review extraction from a saved card before an idempotent edit', async () => {
  const { call } = await connect({ edit: false });
  const rev = async () => revision.parse((await call('ore_read', { action: 'list_library' })).value).revision;
  const source = { spec: 'chara_card_v3', data: { name: 'Original', character_book: { entries: [
    { keys: ['dusk'], content: 'Inert content.', enabled: true, insertion_order: 2, position: '10' },
  ] } } };
  const data = { name: 'Current', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', source };
  const saved = await app.inject({ method: 'POST', url: '/api/library', headers, payload: { kind: 'characters', revision: await rev(), data } });
  const { id } = identity.parse(saved.json());
  const before = await rev();
  const read = { action: 'preview_lorebook_extraction', id };
  const review = await call('ore_read', read);
  expect(review.value).toMatchObject({ revision: before, linkedBookId: null,
    book: { name: "Current's lorebook", entries: 1, enabled: 0, format: 'v3' },
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'unsupported_position' })]) });
  expect(JSON.stringify(review.value)).not.toContain('Inert content');
  expect(await rev()).toBe(before);
  const commit = { action: 'extract_lorebook', id, input: { requestId: randomUUID(), revision: before } };
  expect(await call('ore_edit', commit)).toMatchObject({ isError: true, value: { code: 'permission_denied' } });
  await configure({ edit: true });
  const result = await call('ore_edit', commit);
  const { bookId } = z.object({ bookId: z.string() }).parse(result.value);
  expect((await call('ore_read', { action: 'request_status', input: { requestId: commit.input.requestId } })).value)
    .toMatchObject({ matches: [{ kind: 'library', status: 'succeeded', bookId }] });
  const after = await rev();
  expect((await call('ore_edit', commit)).value).toEqual(result.value);
  expect((await call('ore_read', read)).value).toMatchObject({ revision: after, book: null, linkedBookId: bookId });
  expect(await call('ore_edit', { ...commit, input: { ...commit.input, requestId: randomUUID() } }))
    .toMatchObject({ isError: true, value: { code: 'revision_conflict' } });
  expect(await rev()).toBe(after);
});

test('large results page without another command, and a wipe invalidates old cursors and stale writes', async () => {
  const { call } = await connect({ delete: true });
  const text = 'An old lighthouse. '.repeat(2000);
  const record = {
    action: 'create_record', input: { revision: revision.parse((await call('ore_read', { action: 'list_library' })).value).revision,
      kind: 'personas', data: { name: 'Keeper', description: text } },
  };
  const { id } = identity.parse((await call('ore_edit', record)).value);
  const first = await call('ore_read', { action: 'library', input: { kind: 'personas', id, detail: 'full' } });
  const { cursor, nextOffset, chunk } = z.object({ cursor: z.string(), nextOffset: z.number(), chunk: z.string() }).parse(first.value);
  const more = { cursor, offset: nextOffset };
  const another = await call('ore_read', { action: 'library', input: { kind: 'personas', id, fields: ['description'] } });
  const other = z.object({ cursor: z.string(), nextOffset: z.number() }).parse(another.value);
  expect(other.cursor).not.toBe(cursor);
  const second = await call('ore_read_more', more);
  const rest = z.object({ chunk: z.string(), nextOffset: z.null() }).parse(second.value);
  expect(JSON.parse(chunk + rest.chunk)).toMatchObject({ personas: [{ id, description: text }] });
  const otherMore = { cursor: other.cursor, offset: other.nextOffset };
  expect((await call('ore_read_more', otherMore)).value).toMatchObject({ nextOffset: null });
  const outsider = await connect({ delete: true });
  expect(await outsider.call('ore_read_more', more)).toMatchObject({ isError: true, value: { code: 'expired_cursor' } });
  for (let i = 0; i < 3; i++) {
    const large = await call('ore_read', { action: 'library', input: { kind: 'personas', id, detail: 'full' } });
    expect(large.value).toMatchObject({ cursor: expect.any(String) });
  }
  expect(await call('ore_read_more', more)).toMatchObject({ isError: true, value: { code: 'expired_cursor' } });
  expect((await call('ore_read_more', otherMore)).value).toMatchObject({ nextOffset: null });
  expect(await call('ore_read', { action: 'wipe_preview' })).toMatchObject({ isError: true, value: { missing: ['wipe'] } });
  await configure({ delete: true, wipe: true });
  const review = await call('ore_read', { action: 'wipe_preview' });
  const tokens = z.object({ token: z.string(), digest: z.string() }).parse(review.value);
  const wipe = { action: 'wipe', input: { ...tokens, requestId: randomUUID(), overwrite: true } };
  const result = await call('ore_delete', wipe);
  const { epoch } = z.object({ epoch: z.string(), kind: z.literal('wipe') }).parse(result.value);
  expect((await call('ore_read', { action: 'request_status', input: { requestId: wipe.input.requestId } })).value)
    .toMatchObject({ matches: [{ kind: 'wipe', status: 'succeeded', epoch }] });
  expect((await call('ore_read_more', more)).isError).toBe(true);
  expect((await call('ore_read_more', otherMore)).isError).toBe(true);
  expect((await call('ore_read', { action: 'list_library' })).value).toMatchObject({ personas: [] });
  const create = { action: 'create_chat', input: { requestId: randomUUID(), title: 'After', characterId: null, personaId: null } };
  expect(await call('ore_edit', create)).toMatchObject({ isError: true, value: { code: 'dataset_changed' } });
  expect((await call('ore_edit', { ...create, epoch })).value).toMatchObject({ id: expect.any(String) });
});

test('an unreadable permission file keeps the connector off without stopping ORE', async () => {
  await configure();
  await app.close();
  writeFileSync(database + '.operator/endpoint.json', JSON.stringify({ port: 12345, token: 'expired' }));
  writeFileSync(database + '.operator/settings.json', '{"version":1,"settings":{"enabled":true}}');
  ({ app } = await createApp({ database, databaseMustExist: true }));
  expect((await app.inject({ url: '/api/library', headers })).statusCode).toBe(200);
  expect((await app.inject({ url: path, headers })).statusCode).toBe(503);
  expect(existsSync(database + '.operator/endpoint.json')).toBe(false);
});

test('resetting all built-ins cannot discard modified presets with editing alone', async () => {
  const { call } = await connect();
  const original = revision.extend({ builtinPresetCatalog: z.string(), prompts: z.array(identity.extend({ name: z.string() })) })
    .parse((await call('ore_read', { action: 'list_library' })).value);
  const { id } = original.prompts[0];
  const readPreset = async () => {
    const first = await call('ore_read', { action: 'library', input: { kind: 'prompts', id, detail: 'full' } });
    const page = z.object({ cursor: z.string(), chunk: z.string(), nextOffset: z.number().nullable() });
    const initial = page.safeParse(first.value);
    let value = first.value;
    if (initial.success) {
      let { cursor, chunk, nextOffset } = initial.data;
      while (nextOffset !== null) {
        const next = page.parse((await call('ore_read_more', { cursor, offset: nextOffset })).value);
        chunk += next.chunk;
        nextOffset = next.nextOffset;
      }
      value = JSON.parse(chunk);
    }
    return z.object({ prompts: z.array(identity.extend({ name: z.string(), blocks: z.array(z.unknown()) })) }).parse(value).prompts[0];
  };
  const baseline = await readPreset();
  const modified = await call('ore_edit', {
    action: 'update_record', id, input: { revision: original.revision, kind: 'prompts', data: { name: 'Edited preset', blocks: baseline.blocks } },
  });
  const { libraryRevision } = z.object({ libraryRevision: z.number() }).parse(modified.value);
  const reset = { action: 'restore_builtins', input: { revision: libraryRevision, catalog: original.builtinPresetCatalog } };
  expect(await call('ore_edit', reset)).toMatchObject({ isError: true, value: { missing: ['delete'] } });
  expect(await readPreset()).toEqual({ id, name: 'Edited preset', blocks: baseline.blocks });
  await configure({ delete: true });
  expect((await call('ore_edit', reset)).value).toEqual({ ok: true, libraryRevision: libraryRevision + 1 });
  expect(await readPreset()).toEqual(baseline);
});

test('manual replies, optional selection and contextual variant search work through the local bridge without API access', async () => {
  const { call } = await connect();
  const imported = await call('ore_edit', { action: 'import_chat', input: { requestId: randomUUID(), title: 'Letter',
    turns: [{ user: 'Before', assistant: 'Early', complete: true }, { user: 'Open it?', assistant: 'Wait', complete: true },
      { user: 'Later', assistant: '', complete: false }] } });
  const { id: chatId, chatRevision } = identity.extend({ chatRevision: z.number() }).parse(imported.value);
  const search = async (input: object) => call('ore_read', { action: 'search', chatId, input });
  const page = await search({ query: 'later' });
  const [pending] = z.object({ hits: z.array(identity) }).parse(page.value).hits;
  const finish = { action: 'add_turn', chatId, input: { requestId: randomUUID(), revision: chatRevision, pendingTurnId: pending.id, assistant: 'I agree.' } };
  expect(await call('ore_edit', { ...finish, input: { revision: chatRevision, requestId: randomUUID(), assistant: 'Extra' } }))
    .toMatchObject({ isError: true, value: { code: 'pending_turn' } });
  const finished = await call('ore_edit', finish);
  expect(finished.value).toMatchObject({ selected: true, turnId: pending.id });
  expect(await call('ore_edit', finish)).toEqual(finished);
  const added = await call('ore_edit', { action: 'add_turn', chatId, input: { requestId: randomUUID(),
    revision: revision.parse(finished.value).revision, user: 'Then?', assistant: 'Letter.' } });
  const current = revision.parse(added.value).revision;
  const [turn] = z.object({ hits: z.array(identity) }).parse((await search({ query: 'Wait' })).value).hits;
  const variant = { action: 'add_variant', chatId, id: turn.id, input: { requestId: randomUUID(), text: 'Open the envelope.', revision: current } };
  const selected = await call('ore_edit', variant);
  expect(selected.value).toMatchObject({ selected: true, turnId: turn.id });
  expect(await call('ore_edit', variant)).toEqual(selected);
  expect(await call('ore_edit', { ...variant, input: { ...variant.input, text: 'Changed' } }))
    .toMatchObject({ isError: true, value: { code: 'request_id_conflict' } });
  const other = { ...variant, input: { requestId: randomUUID(), text: 'Burn the envelope.', select: false,
    revision: revision.parse(selected.value).revision } };
  const alternate = await call('ore_edit', other);
  const { variantId } = z.object({ variantId: z.string(), selected: z.literal(false) }).parse(alternate.value);
  // A replay after more writes still describes the original committed change.
  expect(await call('ore_edit', finish)).toEqual(finished);
  expect(await call('ore_edit', variant)).toEqual(selected);
  expect((await search({ query: 'burn' })).value).toMatchObject({ total: 0 });
  const match = await search({ query: 'burn.*envelope', regex: true, includeVariants: true, fromTurn: 2, toTurn: 2,
    contextBefore: 1, contextAfter: 1 });
  expect(match.value).toMatchObject({ total: 1, hits: [{ id: turn.id, variantId, match: 'Burn the envelope' }],
    context: [{ ordinal: 1 }, { ordinal: 2, assistant: 'Open the envelope.' }, { ordinal: 3, assistant: 'I agree.' }] });
  expect(match.value).not.toHaveProperty('map');
  expect((await search({ query: 'envelope', variantsOnly: true })).value).toMatchObject({ total: 1 });
  expect((await search({ query: 'envelope', part: 'user' })).value).toMatchObject({ total: 0 });
  expect((await search({ query: 'envelope', part: 'assistant', includeVariants: true, detail: 'full' })).value)
    .toMatchObject({ total: 2, map: [{ count: 2 }] });
  expect((await search({ query: 'envelope', fromTurn: 3, includeVariants: true })).value).toMatchObject({ total: 0 });
  const fork = await call('ore_edit', { action: 'fork_branch', chatId, input: {
    revision: revision.parse(alternate.value).revision, requestId: randomUUID(), name: 'Alternate', through: turn.id } });
  const branch = identity.parse(fork.value).id;
  expect((await search({ query: 'envelope', branches: [branch] })).value)
    .toMatchObject({ branches: [{ chatId, total: 1 }, { chatId: branch, total: 1 }] });
  expect((await search({ query: 'envelope', branches: [randomUUID()] })).isError).toBe(true);
  await configure({ edit: false });
  expect(await call('ore_edit', other)).toMatchObject({ isError: true, value: { missing: ['edit'] } });
});

test('compact library discovery, field projection and literal card search exclude unrelated text', async () => {
  const { call } = await connect();
  const { revision: initial } = revision.parse((await call('ore_read', { action: 'list_library' })).value);
  const data = { name: 'Hunter', description: 'A secret [wax] seal.', personality: 'Hidden', scenario: '', first_mes: '', mes_example: '' };
  const saved = await call('ore_edit', { action: 'create_record', input: { kind: 'characters', revision: initial, data } });
  const { id, libraryRevision, recordRevision } = identity.extend({ libraryRevision: z.number(), recordRevision: z.number() }).parse(saved.value);
  const minimal = await call('ore_read', { action: 'library', input: { kind: 'characters', id } });
  expect(minimal.value).toMatchObject({ revision: libraryRevision, characters: [{ id, name: 'Hunter', revision: recordRevision }] });
  expect(JSON.stringify(minimal)).not.toContain('secret');
  const part = await call('ore_read', { action: 'library', input: { kind: 'characters', id, fields: ['description'] } });
  expect(part.value).toEqual({ revision: libraryRevision, characters: [{ id, revision: recordRevision, description: data.description }] });
  const hits = await call('ore_read', { action: 'search_library', input: { query: '[WAX]' } });
  expect(hits.value).toMatchObject({ total: 1, hits: [{ id, field: 'description', excerpt: data.description }] });
  expect(JSON.stringify(hits)).not.toContain('Hidden');
});

test('network permission can inspect the password prerequisite but cannot set a password or enable access without one', async () => {
  await app.close();
  database = join(directory, 'no-password.sqlite');
  ({ app } = await createApp({ database, lan: { interfaces: () => [] } }));
  const session = await app.inject({ method: 'POST', url: '/api/session', headers: origin, payload: {} });
  headers = { ...origin, cookie: 'session=' + session.cookies[0].value };
  const { call } = await connect();
  const read = () => call('ore_read', { action: 'phone_access' });
  expect(await read()).toMatchObject({ isError: true, value: { missing: ['network'] } });
  await configure({ network: true });
  expect((await read()).value).toMatchObject({ passwordSet: false });
  const input = { revision: 0, enabled: true, automatic: true, interfaceId: null, port: 3000 };
  expect((await call('ore_network', { action: 'set_phone_access', input })).isError).toBe(true);
  expect((await read()).value).toMatchObject({ revision: 0, settings: { enabled: false } });
  expect((await call('ore_network', { action: 'set_phone_access', input: { ...input, password: 'forbidden' } })).isError).toBe(true);
  const { passwordRevision } = (await app.inject({ url: '/api/application/lan', headers })).json();
  const saved = await app.inject({ method: 'PUT', url: '/api/application/password', headers, payload: { passwordRevision, password: 'desktop-only' } });
  expect(saved.statusCode).toBe(200);
  const status = await read();
  expect(status.value).toMatchObject({ passwordSet: true });
  expect(JSON.stringify(status)).not.toContain('desktop-only');
  const enabled = await call('ore_network', { action: 'set_phone_access', input });
  expect(enabled.value).toMatchObject({ passwordSet: true, revision: 1, settings: { enabled: true } });
  expect((await read()).value).toMatchObject({ revision: 1, settings: { enabled: true } });
});
