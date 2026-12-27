import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { fixture } from './support/operator-provider.js';

const preview = z.strictObject({ token: z.string().length(64), hasDrafts: z.boolean() });

test('browser deletion previews require the authenticated origin, a current dataset and a valid target', async () => {
  const { app, headers, store, revision, mock } = await fixture(1);
  const payload = { revision: revision() };
  const copy = await app.inject({ method: 'POST', url: '/api/chats/main/branches', headers,
    payload: { ...payload, requestId: randomUUID(), name: 'Second' } });
  expect(copy.statusCode).toBe(200);
  const { cookie, ...anonymous } = headers;
  for (const path of ['/api/chats/main', '/api/chats/main/branch']) {
    const url = path + '/deletion-impact';
    const request = { method: 'POST' as const, url, payload, headers };
    expect((await app.inject({ ...request, headers: anonymous })).statusCode).toBe(401);
    expect((await app.inject({ ...request, headers: { ...headers, origin: 'http://elsewhere.test' } })).statusCode).toBe(403);
    expect((await app.inject({ ...request, headers: { ...headers, 'x-ore-epoch': randomUUID() } })).statusCode).toBe(409);
    expect((await app.inject({ ...request, payload: { revision: payload.revision - 1 } })).statusCode).toBe(409);
    const response = await app.inject(request);
    expect(response.statusCode).toBe(200);
    const { token } = preview.parse(response.json());
    for (const value of [null, '', token + 'x']) {
      const invalid = await app.inject({ method: 'DELETE', url: path, headers, payload: { ...payload, token: value } });
      expect(invalid.statusCode).toBe(400);
    }
  }
  expect(revision()).toBe(payload.revision);
  expect(store.libraries().chats).toHaveLength(2);
  expect(mock.requests).toHaveLength(0);
});

for (const scope of ['chat', 'branch']) for (const kind of ['composer', 'regeneration']) {
  test(`browser ${scope} deletion protects ${kind} autosaves, including confirmations from older tabs`, async () => {
    const { store, app, headers, revision, mock } = await fixture(1);
    const copy = await app.inject({ method: 'POST', url: '/api/chats/main/branches', headers,
      payload: { revision: revision(), requestId: randomUUID(), name: 'Sibling' } });
    const { id } = z.object({ id: z.string() }).parse(copy.json());
    const list = () => store.libraries().chats.map(({ id, revision }) => ({ id, revision }));
    const branches = list();
    const payload = scope === 'chat' ? { revision: revision(), branches } : { revision: store.chatHeader(id).revision };
    const url = scope === 'chat' ? '/api/chats/main' : `/api/chats/${id}/branch`;
    const review = async () => {
      const response = await app.inject({ method: 'POST', url: url + '/deletion-impact', headers, payload });
      expect(response.statusCode, response.body).toBe(200);
      return preview.parse(response.json());
    };
    const remove = (token?: string) => app.inject({ method: 'DELETE', url, headers, payload: { ...payload, token } });
    const editorId = randomUUID();
    const drafts = kind === 'composer' ? store.drafts : store.regenerationDrafts;
    async function save(text: string) {
      const baseRevision = drafts.read(id).revision;
      const response = await app.inject({ method: 'PUT', headers,
        url: `/api/chats/${id}/${kind === 'composer' ? 'draft' : 'regeneration-draft'}`,
        payload: kind === 'composer' ? { baseRevision, text, edit: { editorId, sequence: baseRevision + 1 } }
          : { baseRevision, text, turnId: store.regenerationDrafts.read(id).turnId } });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ text, revision: baseRevision + 1 });
      expect(list()).toEqual(branches);
    }
    const original = await review();
    expect(original.hasDrafts).toBe(false);
    for (const text of ['Late save', 'Different draft', '', 'Final text']) {
      const before = await review();
      await save(text);
      for (const token of [undefined, before.token, original.token]) {
        const refused = await remove(token);
        expect(refused.statusCode, refused.body).toBe(409);
        expect(refused.json()).toMatchObject({ code: 'deletion_review_changed' });
        expect(list()).toEqual(branches);
        expect(drafts.read(id).text).toBe(text);
      }
      expect((await review()).hasDrafts).toBe(Boolean(text));
    }
    const fresh = await review();
    expect((await remove(fresh.token)).statusCode).toBe(200);
    expect(list()).toEqual(scope === 'chat' ? [] : branches.filter(branch => branch.id !== id));
    expect(mock.requests).toHaveLength(0);
  });
}

test('an older tab can delete only targets with untouched drafts, even when a sibling has saved work', async () => {
  const { store, app, headers, revision, mock } = await fixture();
  const copy = await app.inject({ method: 'POST', url: '/api/chats/main/branches', headers,
    payload: { revision: revision(), requestId: randomUUID(), name: 'Sibling' } });
  const { id } = z.object({ id: z.string() }).parse(copy.json());
  store.saveComposerDraft('main', { baseRevision: 0, text: 'Keep this.', edit: { editorId: randomUUID(), sequence: 1 } });
  const removed = await app.inject({ method: 'DELETE', headers, url: `/api/chats/${id}/branch`,
    payload: { revision: store.chatHeader(id).revision } });
  expect(removed.statusCode).toBe(200);
  const blocked = await app.inject({ method: 'DELETE', headers, url: '/api/chats/main', payload: { revision: revision() } });
  expect(blocked.statusCode).toBe(409);
  expect(blocked.json()).toMatchObject({ code: 'deletion_review_changed' });
  expect(store.drafts.read('main').text).toBe('Keep this.');
  const blank = await app.inject({ method: 'POST', url: '/api/chats', headers,
    payload: { title: 'Unchanged', targetInputTokens: 32_000, characterId: null, personaId: null, connectionId: null } });
  const chat = z.object({ id: z.string() }).parse(blank.json());
  const legacy = await app.inject({ method: 'DELETE', headers, url: `/api/chats/${chat.id}`,
    payload: { revision: store.chatHeader(chat.id).revision } });
  expect(legacy.statusCode).toBe(200);
  expect(store.libraries().chats.map(branch => branch.id)).toEqual(['main']);
  expect(mock.requests).toHaveLength(0);
});
