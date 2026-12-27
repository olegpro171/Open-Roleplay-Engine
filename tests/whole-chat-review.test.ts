import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { completeResult } from './support/operator.js';
import { fixture } from './support/operator-provider.js';

const listing = z.object({
  chats: z.array(z.object({ id: z.string(), groupId: z.string(), revision: z.number() })),
});
const reviewed = z.object({ token: z.string().length(64) });
const stale = { isError: true, value: { code: 'deletion_review_changed' } };
const changed = { isError: true, value: { code: 'branch_list_changed' } };

for (const count of [1, 2]) for (const kind of ['composer', 'regeneration']) {
  test(`a reviewed chat deletion should preserve a newer ${kind} draft (${count} branches)`, async () => {
    const { store, connect, configure, mock } = await fixture();
    const { call } = await connect(false);
    await configure(false, true, { delete: true });
    const created = await call('ore_edit', { action: 'import_chat', input: {
      requestId: randomUUID(), title: 'Harbor', turns: [{ user: 'Hello', assistant: 'Welcome', complete: true }],
    } });
    const chatId = z.object({ id: z.string() }).parse(created.value).id;
    const list = async () => listing.parse((await call('ore_read', { action: 'list_chats' })).value)
      .chats.filter(row => row.groupId === chatId);
    const [{ revision }] = await list();
    if (count === 2) {
      const copy = await call('ore_edit', { action: 'fork_branch', chatId,
        input: { revision, requestId: randomUUID(), name: 'Other ending' } });
      expect(copy.isError).toBe(false);
    }
    const before = await list();
    expect(before).toHaveLength(count);
    const target = count === 2 ? before.find(row => row.id !== chatId) : before[0];
    if (!target) throw new Error('Expected a draft target');
    const input = { revision, branches: before.map(({ id, revision }) => ({ id, revision })) };
    const impact = async () => (await call('ore_read', { action: 'chat_deletion_impact', chatId, input })).value;
    const remove = (token?: string) => call('ore_delete', { action: 'delete_chat', chatId, expectedGroupId: chatId, input: { ...input, token } });
    const initial = await impact();
    const { token } = reviewed.parse(initial);
    expect(initial).toMatchObject({ chatId, groupId: chatId, revision, branches: expect.arrayContaining(before.map(({ id, revision }) =>
      expect.objectContaining({ id, revision, turnCount: 1, draft: { revision: 0, hasText: false },
        regenerationDraft: { revision: 0, hasText: false } }))) });
    expect(await remove()).toMatchObject({ isError: true, value: { code: 'invalid_input' } });
    expect(await remove('0'.repeat(64))).toMatchObject(stale);
    const review = count === 2 ? reviewed.parse((await call('ore_read', {
      action: 'branch_deletion_impact', chatId: target.id, input: { revision: target.revision },
    })).value) : null;
    if (review) expect(await remove(review.token)).toMatchObject(stale);

    const text = 'A sentence written after the review.';
    const draft = store.regenerationDrafts.read(target.id);
    const late = kind === 'composer'
      ? store.saveComposerDraft(target.id, { baseRevision: store.drafts.read(target.id).revision,
          text, edit: { editorId: randomUUID(), sequence: 1 } })
      : store.regenerationDrafts.save(target.id, { baseRevision: draft.revision, turnId: z.string().parse(draft.turnId), text });
    expect(late.changed).toBe(true);
    expect(await list()).toEqual(before);
    if (review) {
      const single = await call('ore_delete', { action: 'delete_branch', chatId: target.id,
        input: { revision: target.revision, token: review.token } });
      expect(single).toMatchObject({ isError: true, value: { code: 'deletion_review_changed' } });
    }
    const read = () => (kind === 'composer' ? store.drafts : store.regenerationDrafts).read(target.id).text;
    expect(read()).toBe(text);
    expect(await remove(token)).toMatchObject(stale);
    expect(await list()).toEqual(before);
    expect(read()).toBe(text);
    const next = await impact();
    const { token: fresh } = reviewed.parse(next);
    expect(fresh).not.toBe(token);
    expect(next).toMatchObject({ branches: expect.arrayContaining([expect.objectContaining({
      id: target.id, [kind === 'composer' ? 'draft' : 'regenerationDraft']: { revision: 1, hasText: true },
    })]) });
    expect(JSON.stringify(next)).not.toMatch(/A sentence written|Hello|Welcome/);
    expect(await remove(fresh)).toMatchObject({ isError: false, value: { ok: true, deletedChatId: chatId } });
    expect(await list()).toEqual([]);
    expect(store.chatHeader('main').groupId).toBe('main');
    expect(mock.requests).toHaveLength(0);
  });
}

test('a whole-chat review binds its routed branch, complete membership and revisions, including nonempty draft edits', async () => {
  const { store, connect, configure, mock, revision } = await fixture();
  const { call } = await connect(false);
  const chatId = 'main';
  const fork = async (name: string) => z.object({ id: z.string() }).parse((await call('ore_edit', { action: 'fork_branch', chatId,
    input: { revision: revision(), name, requestId: randomUUID() } })).value).id;
  const other = await fork('Other');
  const members = async () => listing.parse((await call('ore_read', { action: 'list_chats' })).value)
    .chats.map(({ id, revision }) => ({ id, revision }));
  const branches = await members();
  const impact = async (id = chatId) => reviewed.parse((await call('ore_read', { action: 'chat_deletion_impact', chatId: id,
    input: { revision: store.chatHeader(id).revision } })).value).token;
  const remove = (token: string, list = branches, expectedGroupId = chatId) => call('ore_delete', {
    action: 'delete_chat', chatId, expectedGroupId, input: { revision: revision(), branches: list, token },
  });
  const editorId = randomUUID();
  const save = (sequence: number, text: string) => store.saveComposerDraft(other, {
    text, baseRevision: store.drafts.read(other).revision, edit: { editorId, sequence },
  });
  save(1, 'First');
  const token = await impact();
  expect(await remove(token)).toMatchObject({ isError: true, value: { missing: ['delete'] } });
  await configure(false, true, { delete: true });
  expect(await remove(token, branches, randomUUID())).toMatchObject({ isError: true, value: { code: 'group_mismatch' } });
  expect(await remove(await impact(other))).toMatchObject(stale);
  expect(await remove(token, branches.slice(1))).toMatchObject(changed);
  expect(await remove(token, [...branches, branches[0]])).toMatchObject(changed);
  expect(await call('ore_delete', { action: 'delete_chat', chatId, input: { revision: revision(), token } })).toMatchObject(changed);
  save(2, 'Second');
  expect(await remove(token)).toMatchObject(stale);
  const refreshed = await impact();
  await fork('One more');
  expect(await remove(refreshed)).toMatchObject(changed);
  const all = await members();
  expect(await remove(refreshed, all)).toMatchObject(stale);
  const latest = await impact();
  const rename = await call('ore_edit', { action: 'rename_branch', chatId: other,
    input: { name: 'New name', revision: store.chatHeader(other).revision } });
  expect(rename.isError).toBe(false);
  expect(await remove(latest, all)).toMatchObject(changed);
  expect(await remove(latest, await members())).toMatchObject(stale);
  expect(store.drafts.read(other).text).toBe('Second');
  const confirmed = await impact();
  store.sqlite.exec("CREATE TEMP TRIGGER reject_chat AFTER DELETE ON chat_groups BEGIN SELECT RAISE(ABORT, 'rollback'); END");
  expect((await remove(confirmed, await members())).isError).toBe(true);
  store.sqlite.exec('DROP TRIGGER reject_chat');
  expect(await members()).toHaveLength(3);
  expect(store.drafts.read(other).text).toBe('Second');
  expect((await remove(confirmed, (await members()).reverse())).isError).toBe(false);
  expect(await members()).toEqual([]);
  expect(mock.requests).toHaveLength(0);
});

test('whole-chat impact summarizes corrections and preparation history on each branch without exposing prose or keys', async () => {
  const { store, connect, configure, mock, revision, idle } = await fixture(6);
  const { call } = await connect(true);
  const chatId = 'main';
  expect((await call('ore_generate', { action: 'prepare_memory', chatId,
    input: { revision: revision(), requestId: randomUUID(), mode: 'prepare' } })).isError).toBe(false);
  await idle();
  const state = store.contexts.savedState(chatId);
  const copy = await call('ore_edit', { action: 'fork_branch', chatId, input: { name: 'Other', requestId: randomUUID(), revision: revision() } });
  const { id } = z.object({ id: z.string() }).parse(copy.value);
  store.contexts.editSummary(chatId, revision(), state.selected[0], 'A private correction.');
  const note = store.authorNote(chatId);
  store.saveAuthorNote(chatId, { revision: note.revision, settings: { ...note.settings, guidance: 'Private writing guidance.' } });
  store.setTurnPin(chatId, store.readTurns(chatId)[0].id, revision(), true);
  await configure(false, true, { edit: false });
  const input = { revision: store.chatHeader(id).revision };
  const result = await call('ore_read', { action: 'chat_deletion_impact', chatId: id, input });
  const common = { turnCount: 6, variantCount: 6, generationCount: 0, preparation: { jobs: 1, steps: 2, requests: 2 } };
  const data = z.object({ groupId: z.string(), chatId: z.string(), branches: z.array(z.object({ id: z.string() }).passthrough()) }).parse(result.value);
  expect(data).toMatchObject({ chatId: id, groupId: chatId });
  expect(data.branches.find(branch => branch.id === chatId)).toMatchObject({
    ...common, pinCount: 1, guidanceVersionCount: 1, guidanceRequestCount: 0,
    memory: { summaryCount: 2, versionCount: 3, manualCorrectionCount: 1, candidateCount: 0 },
  });
  expect(data.branches.find(branch => branch.id === id)).toMatchObject({
    ...common, pinCount: 0, guidanceVersionCount: 0, guidanceRequestCount: 0,
    memory: { summaryCount: 2, versionCount: 2, manualCorrectionCount: 0, candidateCount: 0 },
  });
  expect(JSON.stringify(result)).not.toMatch(/private correction|Private writing guidance|Visit 1|keeper waits|synthetic-.*key|chat\/completions/);
  expect(mock.requests).toHaveLength(2);
});

test('a valid token cannot cross a dataset replacement with otherwise identical state', async () => {
  const { store, connect, configure, mock, revision } = await fixture();
  const { call } = await connect(false);
  await configure(false, true, { delete: true });
  const input = { revision: revision() };
  const review = async () => reviewed.parse((await call('ore_read', { action: 'chat_deletion_impact', chatId: 'main', input })).value);
  const old = await review();
  const epoch = randomUUID();
  store.sqlite.prepare('UPDATE dataset_state SET epoch = ? WHERE id = 1').run(epoch);
  const remove = (confirmation: { token: string }) => call('ore_delete', {
    action: 'delete_chat', chatId: 'main', epoch, input: { ...input, ...confirmation },
  });
  expect(await remove(old)).toMatchObject(stale);
  expect(revision()).toBe(input.revision);
  expect((await remove(await review())).isError).toBe(false);
  expect(mock.requests).toHaveLength(0);
});

test('the last sibling still belongs to the reviewed parent after the original branch is deleted', async () => {
  const { store, connect, configure, revision, mock } = await fixture();
  const { call } = await connect(false);
  await configure(false, true, { delete: true });
  const input = { revision: revision() };
  const copy = await call('ore_edit', { action: 'fork_branch', chatId: 'main', input: {
    ...input, name: 'Only survivor', requestId: randomUUID(),
  } });
  const { id: chatId } = z.object({ id: z.string() }).parse(copy.value);
  const impact = async () => (await call('ore_read', { action: 'chat_deletion_impact', chatId, input })).value;
  const original = await impact();
  const branch = await call('ore_read', { action: 'branch_deletion_impact', chatId: 'main', input });
  store.saveComposerDraft(chatId, { baseRevision: 0, text: 'Saved on the survivor.', edit: { editorId: randomUUID(), sequence: 1 } });
  expect(await call('ore_delete', { action: 'delete_branch', chatId: 'main', expectedGroupId: 'main',
    input: { ...input, ...reviewed.parse(branch.value) } })).toMatchObject({ isError: false, value: { remainingBranchId: chatId } });
  const remove = (confirmation: unknown, expectedGroupId = 'main') => call('ore_delete', {
    action: 'delete_chat', chatId, expectedGroupId, input: { ...input, ...reviewed.parse(confirmation) },
  });
  expect(await remove(original)).toMatchObject(stale);
  const fresh = await impact();
  expect(fresh).toMatchObject({ groupId: 'main', chatId, branches: [{ id: chatId, draft: { hasText: true } }] });
  expect(await remove(fresh, chatId)).toMatchObject({ isError: true, value: { code: 'group_mismatch' } });
  expect(store.drafts.read(chatId).text).toBe('Saved on the survivor.');
  expect(await remove(fresh)).toMatchObject({ isError: false, value: { deletedChatId: 'main', deletedBranchIds: [chatId] } });
  expect(store.libraries().chats).toEqual([]);
  expect(mock.requests).toHaveLength(0);
});

test('paging a large review never incorporates an intervening draft into the old confirmation', async () => {
  const { store, connect, configure, revision, mock } = await fixture();
  const client = await connect(false);
  await configure(false, true, { delete: true });
  const input = { revision: revision() };
  const ids = ['main'];
  for (let i = 1; i < 60; i++) {
    const command = { ...input, requestId: randomUUID(), name: `Fork ${i}` };
    const source = store.forkSource('main', command);
    ids.push(store.commitBranch('main', command, source, source.snapshot.context));
  }
  const impact = async () => (await client.call('ore_read', { action: 'chat_deletion_impact', chatId: 'main', input })).value;
  const first = await impact();
  expect(first).toMatchObject({ nextOffset: expect.any(Number) });
  const last = ids.sort().at(-1);
  if (!last) throw new Error('Expected a last branch');
  store.saveComposerDraft(last, { baseRevision: 0, text: 'Unseen in the old review.', edit: { editorId: randomUUID(), sequence: 1 } });
  const parse = async (page: unknown) => reviewed.extend({
    branches: z.array(z.object({ id: z.string(), revision: z.number(), draft: z.object({ hasText: z.boolean() }) })),
  }).parse(await completeResult(client, page));
  const old = await parse(first);
  expect(old.branches.map(branch => branch.id)).toEqual(ids);
  expect(old.branches.at(-1)?.draft.hasText).toBe(false);
  const remove = ({ token, branches }: typeof old) => client.call('ore_delete', { action: 'delete_chat', chatId: 'main',
    input: { ...input, token, branches: branches.map(({ id, revision }) => ({ id, revision })) } });
  expect(await remove(old)).toMatchObject(stale);
  expect(store.drafts.read(last).text).toBe('Unseen in the old review.');
  const next = await parse(await impact());
  expect(next.branches.at(-1)?.draft.hasText).toBe(true);
  expect(await remove(next)).toMatchObject({ isError: false, value: { deletedBranchIds: ids } });
  expect(store.libraries().chats).toEqual([]);
  expect(mock.requests).toHaveLength(0);
});

test('whole-chat review and confirmation check running work on a sibling', async () => {
  const { store, connect, configure, mock, revision, idle } = await fixture();
  const { call } = await connect(true);
  await configure(true, true, { delete: true });
  const chatId = 'main';
  const input = { revision: revision() };
  const copy = await call('ore_edit', { action: 'fork_branch', chatId, input: { ...input, name: 'Busy', requestId: randomUUID() } });
  const { id } = z.object({ id: z.string() }).parse(copy.value);
  const impact = () => call('ore_read', { action: 'chat_deletion_impact', chatId, input });
  const { token } = reviewed.parse((await impact()).value);
  mock.setMode('hold');
  try {
    const sent = await call('ore_generate', { action: 'send', chatId: id, input: {
      revision: store.chatHeader(id).revision, requestId: randomUUID(), text: 'Hold this reply.',
    } });
    expect(sent.isError).toBe(false);
    await expect.poll(() => mock.requests.length).toBe(1);
    const busy = { isError: true, value: { code: 'generation_running' } };
    expect(await impact()).toMatchObject(busy);
    const branches = store.libraries().chats.map(({ id, revision }) => ({ id, revision }));
    expect(await call('ore_delete', { action: 'delete_chat', chatId, input: { ...input, branches, token } })).toMatchObject(busy);
    expect(store.libraries().chats).toHaveLength(2);
  } finally { mock.setMode('normal'); mock.finishAll(); }
  await idle();
  expect((await impact()).value).toMatchObject({ branches: expect.arrayContaining([
    expect.objectContaining({ id, turnCount: 1, generationCount: 1, generationRequestCount: 1 }),
  ]) });
  expect(mock.requests).toHaveLength(1);
});
