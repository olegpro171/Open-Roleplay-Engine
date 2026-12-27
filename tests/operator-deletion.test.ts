import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { summaryRefusalFilterVersion } from '../src/core/summary-validation.js';
import { summaryFileSchema } from '../src/shared/summary-file.js';
import { fixture } from './support/operator-provider.js';

const review = z.object({ token: z.string(), deletedIds: z.array(z.string()), restoredTurnIds: z.array(z.string()) });
const target = { chatId: 'main' };
const invalid = { isError: true, value: { code: 'invalid_input' } };
const stale = { isError: true, value: { code: 'deletion_review_changed' } };

async function prepared() {
  const runtime = await fixture(6);
  const { store, revision, idle, connect, configure, mock } = runtime;
  const { call } = await connect(true);
  const result = await call('ore_generate', { action: 'prepare_memory', ...target,
    input: { mode: 'prepare', revision: revision(), requestId: randomUUID() } });
  const { jobId } = z.object({ jobId: z.uuid() }).parse(result.value);
  await idle();
  const before = store.contexts.savedState('main');
  expect(before.selected).toHaveLength(2);
  expect(mock.requests).toHaveLength(2);
  await configure(false, true, { edit: false });
  const enable = () => configure(false, true, { delete: true });
  return { ...runtime, before, first: before.selected[0], second: before.selected[1], jobId, call, enable };
}

test('summary confirmation covers old-version dependents, discloses manual corrections and keeps story and requests intact', async () => {
  const { store, before, first, second, call, enable, mock, revision, jobId } = await prepared();
  const turns = store.readTurns('main');
  const text = 'The secret is behind the tower.';
  const corrected = store.contexts.editSummary('main', revision(), first, text);
  const args = { ...target, id: first.id, input: { revision: revision(), summaryRevision: corrected.revision } };
  const start = store.contexts.savedState('main');
  const details = await call('ore_read', { action: 'summary_deletion_impact', ...args });
  const { token, deletedIds, restoredTurnIds } = review.parse(details.value);
  expect(deletedIds).toEqual([first.id, second.id]);
  expect(restoredTurnIds).toEqual(before.archivedTurnIds);
  expect(details.value).toMatchObject({ versionCount: 3, manualCorrections: [corrected], candidateCount: 0 });
  expect(JSON.stringify(details.value)).not.toContain(text);
  const remove = { action: 'delete_summary', ...args, input: { ...args.input, token } };
  expect(await call('ore_delete', remove)).toMatchObject({ isError: true, value: { missing: ['delete'] } });
  await enable();
  expect(await call('ore_delete', { action: 'delete_summary', ...args })).toMatchObject(invalid);
  expect(await call('ore_delete', { ...remove, id: second.id, input: { ...remove.input, summaryRevision: second.revision } })).toMatchObject(stale);
  expect(await call('ore_delete', { ...remove, expectedGroupId: randomUUID() })).toMatchObject({ isError: true, value: { code: 'group_mismatch' } });
  expect(store.contexts.savedState('main')).toEqual(start);
  const saved = await call('ore_delete', { ...remove, expectedGroupId: 'main' });
  expect(saved).toMatchObject({ isError: false, value: { deletedIds, restoredTurnIds } });
  expect(store.contexts.savedState('main')).toMatchObject({ summaries: [], archivedTurnIds: [], selected: [] });
  expect(store.contexts.steps(jobId)).toMatchObject([{ resultDeleted: true, request: expect.any(Object) }, { resultDeleted: true, request: expect.any(Object) }]);
  expect(store.readTurns('main')).toEqual(turns);
  expect(mock.requests).toHaveLength(2);
});

test('refusal deletion reviews the chronological suffix and refuses stale, unrelated and missing confirmations', async () => {
  const { store, first, second, before, call, enable, mock, revision } = await prepared();
  const rejected = store.contexts.editSummary('main', revision(), first, "I can't help with this.");
  const input = { revision: revision(), summaries: [rejected], filterVersion: summaryRefusalFilterVersion };
  const result = await call('ore_read', { action: 'refusal_deletion_impact', ...target, input });
  const { token, deletedIds, restoredTurnIds } = review.parse(result.value);
  expect(deletedIds).toEqual([first.id, second.id]);
  expect(restoredTurnIds).toEqual(before.archivedTurnIds);
  const remove = (extra: object) => call('ore_edit', { action: 'resolve_refusals', ...target, input: { ...input, action: 'delete', ...extra } });
  expect(await remove({ token })).toMatchObject({ isError: true, value: { missing: ['edit', 'delete'] } });
  await enable();
  expect(await remove({})).toMatchObject(invalid);
  expect(await remove({ token, filterVersion: input.filterVersion + 1 })).toMatchObject({ isError: true, value: { code: 'stale_refusal_review' } });
  const other = await call('ore_read', { action: 'summary_deletion_impact', ...target, id: first.id,
    input: { revision: revision(), summaryRevision: rejected.revision } });
  expect(await remove({ token: review.parse(other.value).token })).toMatchObject(stale);
  expect(await remove({ token, action: 'keep' })).toMatchObject(invalid);
  expect(revision()).toBe(input.revision);
  expect(await remove({ token })).toMatchObject({ isError: false, value: { deletedIds, restoredTurnIds } });
  expect(store.readTurns('main')).toHaveLength(6);
  expect(mock.requests).toHaveLength(2);
});

test('MCP describes the summary file, distinguishes review from import and preserves saved versions until confirmation', async () => {
  const { store, before, call, configure, enable, mock, revision, jobId } = await prepared();
  const action = 'import_summaries';
  const schema = await call('ore_help', { action });
  expect(schema.value).toMatchObject({ input: { properties: { file: { type: 'object', required: expect.arrayContaining(['branchId', 'summaries']) } } } });
  const exported = await call('ore_read', { action: 'export_summaries', ...target, input: { revision: revision() } });
  const { text } = z.object({ text: z.string() }).parse(exported.value);
  const file = summaryFileSchema.parse(JSON.parse(text));
  const command = { ...target, input: { revision: revision(), file } };
  const check = (check: object) => call('ore_help', { action, check });
  await configure(false);
  expect((await check(command)).value).toMatchObject({ permissionCheck: { allowed: true, requiredPermissions: ['edit'] } });
  const preview = await call('ore_edit', { action, ...command });
  const { token } = z.object({ token: z.string() }).parse(preview.value);
  const apply = { ...target, input: { ...command.input, token } };
  expect((await check(apply)).value).toMatchObject({ permissionCheck: { allowed: false, missing: ['delete'] } });
  expect(await call('ore_edit', { action, ...apply })).toMatchObject({ isError: true, value: { missing: ['delete'] } });
  expect(store.contexts.savedState('main')).toEqual(before);
  await enable();
  expect((await call('ore_edit', { action, ...apply })).isError).toBe(false);
  const after = store.contexts.savedState('main');
  expect(after.selected.map(ref => ref.id)).not.toContain(before.selected[0].id);
  expect(after.archivedTurnIds).toEqual(before.archivedTurnIds);
  expect(after.summaries.map(node => node.text)).toEqual(before.summaries.map(node => node.text));
  expect(store.contexts.steps(jobId)).toMatchObject([{ resultDeleted: true, request: expect.any(Object) }, { resultDeleted: true, request: expect.any(Object) }]);
  expect(mock.requests).toHaveLength(2);
});

test('memory reviews only count surviving turns when deleted sources are still archived', async () => {
  const { store, before, call, enable, revision, first, mock } = await prepared();
  const [removed, ...survivors] = before.archivedTurnIds;
  await enable();
  const deleted = await call('ore_delete', { action: 'delete_turn', ...target, id: removed, input: { revision: revision() } });
  expect(deleted.isError).toBe(false);
  expect(store.contexts.savedSelection('main').archivedTurnIds).toContain(removed);
  const input = { revision: revision() };
  const summary = await call('ore_read', { action: 'summary_deletion_impact', ...target, id: first.id,
    input: { ...input, summaryRevision: first.revision } });
  expect(review.parse(summary.value).restoredTurnIds).toEqual(survivors);
  const clear = await call('ore_read', { action: 'clear_memory_impact', ...target, input });
  const { token, restoredTurnIds } = review.parse(clear.value);
  expect(restoredTurnIds).toEqual(survivors);
  const turns = store.readTurns('main');
  expect((await call('ore_delete', { action: 'clear_memory', ...target, input: { ...input, token } })).isError).toBe(false);
  expect(store.readTurns('main')).toEqual(turns);
  expect(mock.requests).toHaveLength(2);
});

test('clear memory discloses preparation history, rejects an old review and rolls back a failed confirmation', async () => {
  const { store, before, call, enable, mock, revision, first, jobId } = await prepared();
  const preview = () => call('ore_read', { action: 'clear_memory_impact', ...target, input: { revision: revision() } });
  const result = await preview();
  expect(result.value).toMatchObject({ versionCount: 2, preparation: { jobs: 1, steps: 2, requests: 2 }, restoredTurnIds: before.archivedTurnIds });
  const { token } = review.parse(result.value);
  await enable();
  const remove = (confirmation?: string) => call('ore_delete', { action: 'clear_memory', ...target, input: { revision: revision(), token: confirmation } });
  expect(await remove()).toMatchObject(invalid);
  const corrected = store.contexts.editSummary('main', revision(), first, 'A corrected memory.');
  expect(await remove(token)).toMatchObject(stale);
  const current = await preview();
  expect(current.value).toMatchObject({ versionCount: 3, manualCorrections: [corrected] });
  const fresh = review.parse(current.value).token;
  const state = store.contexts.savedState('main');
  store.sqlite.exec("CREATE TEMP TRIGGER reject_clear BEFORE DELETE ON summaries BEGIN SELECT RAISE(ABORT, 'synthetic rollback'); END");
  expect((await remove(fresh)).isError).toBe(true);
  store.sqlite.exec('DROP TRIGGER reject_clear');
  expect(store.contexts.savedState('main')).toEqual(state);
  expect(store.contexts.steps(jobId)).toHaveLength(2);
  expect((await remove(fresh)).isError).toBe(false);
  expect(store.contexts.savedState('main')).toMatchObject({ summaries: [], archivedTurnIds: [] });
  expect(() => store.contexts.job(jobId)).toThrow(expect.objectContaining({ code: 'context_job_not_found' }));
  expect(store.sqlite.prepare('SELECT id FROM context_steps WHERE job_id=?').all(jobId)).toEqual([]);
  expect(store.readTurns('main')).toHaveLength(6);
  expect(mock.requests).toHaveLength(2);
});
