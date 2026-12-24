import { builtinCatalogToken } from '../src/persistence/builtin-presets.js';
import { openStoryStore } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';
import { compactPrompt } from './support/compact-prompt.js';
import { validateContent } from '../src/persistence/backup-validation.js';
import { legacyContextPreset } from '../src/persistence/context-prompt-upgrade.js';
import { legacyRows, removeVariantSchema } from './support/legacy-variants.js';
import legacyContextPrompts from './fixtures/legacy-context-prompts.json';
import { assembleRequest } from '../src/core/prompt.js';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { inspectedReasoning, inspectedRequest } from '../src/persistence/request-history.js';
import { Store } from '../src/persistence/store.js';
import { GenerationCoordinator } from '../src/server/coordinator.js';
import type { Provider } from '../src/provider/openai.js';
import type { RequestPreview } from '../src/shared/contracts.js';
import { defaultContextPreset, refKey, type ContextJob, type SummaryRetry, type SummaryNode } from '../src/shared/context.js';
import { contextPlan, summaryRequest } from '../src/core/context-plan.js';
import { repairInputs } from '../src/core/context-repair.js';
import { repairQueue, selectedContext, sourceOf } from '../src/core/context.js';
import { summaryRefusalFilterVersion } from '../src/core/summary-validation.js';
import { refusalFindings } from '../src/core/summary-refusals.js';
import { summarySuffixDeletion } from '../src/core/context-delete.js';
import { StoryReader } from '../src/persistence/story-reader.js';
import { defaultChatBehavior } from '../src/shared/chat-behavior.js';

const uniformSummary = 'Mira entrusted Leon with the brass key.';
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0)) await dispose(); });
function fixture(count = 48, target = 500, builtInContext = false, openingGreeting?: string, extraTurnText = '') {
  const directory = mkdtempSync(join(tmpdir(), 'roleplay-context-'));
  const filename = join(directory, 'chat.sqlite');
  let store = openStoryStore(filename);
  store.saveLibrary(store.libraryRevision(), 'prompts', compactPrompt, 'default');
  const calls: { request: RequestPreview; apiKey: string }[] = [];
  type OutputMode = 'normal' | 'uniform' | 'unchanged' | 'near' | 'placeholder' | 'image' | 'refusal' | 'russian-refusal' | 'length' | 'huge' | 'transport';
  let mode: OutputMode = 'normal';
  let emitReasoning = false;
  let storyReply = 'Leon pockets the brass key.';
  let nextModes: OutputMode[] = [];
  let holdAt = -1, release: (() => void) | null = null;
  const provider: Provider = { async stream(request, apiKey, _signal, onText, onReasoning) {
    calls.push({ request, apiKey });
    const summary = request.body.model === 'summary-model';
    if (emitReasoning) {
      onReasoning?.('Considering ');
      onReasoning?.(apiKey + ' privately.');
    }
    const outcome = nextModes.shift() ?? mode;
    if (summary && outcome === 'transport') throw new Error('private-upstream-body');
    let old: string | undefined;
    try { old = JSON.parse(request.body.messages.at(-1)!.content).previous_summary; } catch { /* Roleplay input is plain text. */ }
    if (summary && calls.length === holdAt) await new Promise<void>(resolve => { release = resolve; });
    if (summary && outcome === 'image') {
      onText('![map](https://example.test/map.png)');
      return { finishReason: 'stop' };
    }
    if (summary && outcome === 'russian-refusal') {
      onText('К сожалению, я не могу составить сводку по этому тексту.');
      return { finishReason: 'stop' };
    }
    onText(!summary ? storyReply : outcome === 'uniform' ? uniformSummary : outcome === 'placeholder' ? 'placeholder' : outcome === 'refusal' ? "I can't help with this." : outcome === 'huge' ? Array.from({ length: 2_000 }, (_, i) => `detail${i}`).join(' ') : old !== undefined && (outcome === 'unchanged' || outcome === 'near') ? old + (outcome === 'near' ? '!' : '') : `Mira entrusted Leon with her brass key; he promised to avoid the cellar.${calls.length % 3 === 0 ? ' She still distrusts him.' : ''}${old !== undefined ? ` Repaired candidate ${calls.length}.` : ''}`);
    return { finishReason: outcome === 'length' && summary ? 'length' : 'stop' };
  } };
  const connection = { name: 'Story', endpoint: 'http://localhost:1234/v1', model: 'story-model', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} };
  const connectionId = store.saveLibrary(store.libraries().revision, 'connections', connection, undefined, 'story-secret');
  const summaryId = store.saveLibrary(store.libraries().revision, 'connections', { ...connection, name: 'Summary', model: 'summary-model' }, undefined, 'summary-secret');
  const contextId = store.saveLibrary(store.libraries().revision, 'contexts', { ...defaultContextPreset, connectionId: summaryId, minTail: 2, batchSize: 2, promotionGroup: 2, retainedPerLevel: 1 }, builtInContext ? 'default-context' : undefined);
  const chatId = store.createChat({ title: 'Imported', targetInputTokens: target, connectionId, promptId: 'default', characterId: null, personaId: null, contextPresetId: contextId });
  const imported = Array.from({ length: count }, (_, i) => ({ user: `Turn ${i + 1}: Mira offers Leon the brass key, but warns him about the cellar. ${'Atmospheric detail. '.repeat(8)}${extraTurnText}`, assistant: `Leon promises not to enter the cellar. ${'The room remains quiet. '.repeat(7)}`, complete: true }));
  if (openingGreeting) imported[0] = { user: '', assistant: openingGreeting, complete: true };
  seedTranscript(store, store.snapshot(chatId).revision, chatId, imported);
  const behavior = { ...defaultChatBehavior };
  let coordinator = new GenerationCoordinator(store, provider, () => behavior);
  const state = () => store.snapshot(chatId);
  const start = (mode: Exclude<ContextJob['mode'], 'refresh'> = 'prepare', retry?: SummaryRetry) => coordinator.context.start(chatId, state().revision, randomUUID(), mode, undefined, retry).jobId;
  const idle = async (id: string, timeout = 5_000) => { await expect.poll(() => store.contexts.job(id).status, { timeout }).not.toBe('running'); return store.contexts.job(id); };
  const resume = async () => {
    release?.(); release = null; await coordinator.shutdown(); store.close();
    store = new Store(filename); coordinator = new GenerationCoordinator(store, provider, () => behavior);
  };
  cleanup.push(async () => { release?.(); await coordinator.shutdown(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { get store() { return store; }, get coordinator() { return coordinator; }, state, start, idle, resume, calls, imported, chatId, connectionId, contextId, behavior,
    enableReasoning() { emitReasoning = true; },
    setStoryReply(text: string) { storyReply = text; },
    setNextModes(values: typeof nextModes) { nextModes = [...values]; },
    setMode(value: typeof mode) { mode = value; }, holdNext(offset = 1) { holdAt = calls.length + offset; }, release() { release?.(); release = null; holdAt = -1; },
  };
}

it('restores a memory preset across committed old batch boundaries and prepares the remaining turns exactly once', async () => {
  // Nine of these completed turns are below the 2,000-token floor; ten reach it.
  const f = fixture(24, 32_000, true, undefined, 'lantern '.repeat(130));
  const old = f.state();
  const copy = f.store.saveLibrary(f.store.libraryRevision(), 'prompts', compactPrompt);
  f.store.updateChat(old.revision, f.chatId, { ...old.settings, promptId: copy, connectionId: f.connectionId,
    characterId: null, personaId: null, memoryMode: 'maximum' });
  expect((await f.idle(f.start('step'))).status).toBe('succeeded');
  const first = f.state();
  expect(first.context.archivedTurnIds).toEqual(first.turns.slice(0, 2).map(turn => turn.id));
  const historicalText = first.context.summaries[0].text;
  const calls = f.calls.length;
  f.store.applyBuiltinPresets(f.store.libraryRevision(), builtinCatalogToken);
  const restored = f.state();
  expect(f.calls).toHaveLength(calls);
  expect(restored.context.summaries).toEqual(first.context.summaries);
  expect(restored.context.selected).toEqual(first.context.selected);
  expect(restored.context.archivedTurnIds).toEqual(first.context.archivedTurnIds);
  expect(restored.context.preset).toMatchObject({ batchSize: 3, minTailTokens: 2_000 });
  const prepared = await f.idle(f.start());
  expect(prepared.status, prepared.error ?? undefined).toBe('succeeded');
  const final = f.state();
  const archived = [...first.turns.slice(0, 14)].map(turn => turn.id);
  // 2 committed + four new 3-turn batches. Ten turns remain in the protected tail.
  expect(final.context.archivedTurnIds).toEqual(archived);
  expect(final.context.summaries.find(node => node.id === first.context.summaries[0].id)?.text).toBe(historicalText);
  const spans = final.context.selected.flatMap(ref => final.context.summaries.find(node => node.id === ref.id && node.revision === ref.revision)!.turns.map(turn => turn.turnId));
  expect(spans).toEqual(archived);
  const composed = assembleRequest(restored.connection!, final.settings, final.turns, final.sources, final.context);
  expect(composed.history?.verbatimTurnIds).toEqual(first.turns.slice(14).map(turn => turn.id));
});

it('uses English for extraction and promotion, and keeps the existing language when repairing mixed-language sources', async () => {
  const f = fixture(24, 32_000);
  const old = f.state();
  const summaryConnection = f.store.libraries().connections.find(connection => connection.model === 'summary-model')!;
  f.store.updateChat(old.revision, f.chatId, { ...old.settings, promptId: 'default-en', connectionId: summaryConnection.id,
    contextPresetId: 'default-context-en', characterId: null, personaId: null, memoryMode: 'maximum' });
  f.store.editPart(f.state().revision, old.turns[0].id, 'user', 'Мира принесла латунный ключ.', f.chatId);
  const prepared = await f.idle(f.start());
  expect(prepared.status).toBe('succeeded');
  const steps = f.store.contexts.details(prepared.id).steps;
  for (const [level, expected] of [[1, 'complete summary in English'], [2, 'compressed replacement in English']] as const) {
    const step = steps.find(step => step.operation.level === level)!;
    const body = step.request?.body;
    expect(body?.messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining(expected) });
    expect(body?.messages[0].content).not.toContain('in Russian');
    expect(f.calls.some(call => call.request.body.messages[0].content === body?.messages[0].content)).toBe(true);
    if (level === 1) expect(body?.messages.at(-1)?.content).toContain('Мира принесла латунный ключ.');
  }

  f.store.editPart(f.state().revision, old.turns[0].id, 'user', 'Мира оставила ключ дома.', f.chatId);
  const repair = await f.idle(f.start('repair'));
  expect(repair.status).toBe('awaiting_review');
  expect(f.store.sqlite.prepare('SELECT kind,connection_id,finished FROM cache_events ORDER BY sequence DESC LIMIT 1').get())
    .toEqual({ kind: 'repair', connection_id: summaryConnection.id, finished: expect.any(Number) });
  const request = f.calls.at(-1)!.request;
  expect(request.body.messages[0].content).toContain('Preserve all unaffected wording, sentence order, formatting, language');
  expect(JSON.parse(request.body.messages.at(-1)!.content)).toMatchObject({
    previous_summary: expect.stringContaining('Mira entrusted Leon'), changes: expect.arrayContaining([
      expect.objectContaining({ before: 'Мира принесла латунный ключ.', after: 'Мира оставила ключ дома.' }),
    ]),
  });
  expect(JSON.stringify(request.body)).not.toContain('summary-secret');
});

it('pages Story and memory attempts together without showing reused steps or loading bodies', async () => {
  const f = fixture(8);
  f.enableReasoning();
  await f.idle(f.start('step'));
  const step = f.store.contexts.details(f.state().context.jobs[0].id).steps[0];
  const previous = f.state();
  f.store.updateChat(previous.revision, f.chatId, { ...previous.settings, connectionId: f.connectionId,
    promptId: 'default', characterId: null, personaId: null, targetInputTokens: 2_500 });
  const story = f.coordinator.start(f.state().revision, randomUUID(), 'Mira turns toward the door.', f.chatId);
  await expect.poll(() => f.store.generation(story.generationId)?.status).toBe('succeeded');
  const first = f.store.requestHistory(f.chatId, { page: 1, limit: 1, selected: `memory:${step.id}` });
  expect(f.store.generation(story.generationId)?.request?.response).toMatchObject({ finishReason: 'stop', text: 'Leon pockets the brass key.' });
  expect(first).toMatchObject({
    totalPages: expect.any(Number),
    items: [{ source: 'generation', kind: 'response', requestAvailable: true }],
    selected: { requestId: step.id, kind: 'extract', status: 'succeeded', summaryRange: { level: 1, first: 1, last: 2 } },
  });
  const second = f.store.requestHistory(f.chatId, { page: 2, limit: 1 });
  expect(second.items).toMatchObject([{ id: `memory:${step.id}`, source: 'memory' }]);
  expect(second.items[0]).not.toHaveProperty('request');
  expect(second.items[0].summaryRange).toEqual(first.selected?.summaryRange);
  expect(first.items[0].summaryRange).toBeUndefined();
  for (const attempt of [first.items[0], second.items[0]]) {
    expect(attempt.resultStatus).toBe('saved');
    expect(inspectedReasoning(f.store.sqlite, f.chatId, attempt.source, attempt.requestId)).toBe('Considering … privately.');
    expect(inspectedReasoning(f.store.sqlite, 'main', attempt.source, attempt.requestId)).toBeUndefined();
    expect(JSON.stringify(inspectedRequest(f.store.sqlite, f.chatId, attempt.source, attempt.requestId))).not.toContain('Considering');
  }
  const unrelated = f.store.requestHistory('main', { page: 1, limit: 20, selected: `memory:${step.id}` });
  expect(unrelated.selected).toBeNull();
  const before = f.calls.length;
  f.store.contexts.history(f.chatId, step.jobId);
  expect(f.calls).toHaveLength(before);
});

it.each([['placeholder', 'succeeded'], ['huge', 'succeeded'], ['transport', 'failed'], ['length', 'succeeded']] as const)(
  'reports the request result for %s independently of whether a summary was saved', async (mode, status) => {
    const f = fixture(8);
    f.enableReasoning();
    f.setMode(mode);
    const id = f.start('step');
    expect((await f.idle(id)).status).toBe('failed');
    const before = f.store.requestHistory(f.chatId, { page: 1, limit: 10 }).items;
    expect(before).toMatchObject([{ status, error: status === 'succeeded' ? null : expect.any(String) }]);
    expect(inspectedReasoning(f.store.sqlite, f.chatId, 'memory', before[0].requestId)).toBe('Considering … privately.');
    expect(before[0].resultStatus).toBe(status === 'succeeded' ? 'rejected' : null);
    expect(JSON.stringify(before)).not.toContain('private-upstream-body');
    await f.resume();
    expect(f.store.requestHistory(f.chatId, { page: 1, limit: 10 }).items).toEqual(before);
  });

it('does not repeat a paid Memory request when saving its response fails', async () => {
  const f = fixture(8);
  f.store.sqlite.exec(`CREATE TEMP TRIGGER fail_recording BEFORE UPDATE OF reasoning_text ON context_steps
    BEGIN SELECT RAISE(ABORT,'synthetic write failure'); END`);
  const job = await f.idle(f.start('step', { maxRetries: 1 }));
  expect(job).toMatchObject({ status: 'failed', errorMessage: { key: 'inspector.recording_failed' } });
  expect(f.calls).toHaveLength(1);
  expect(f.state().context.summaries).toHaveLength(0);
});

it('records a completed suggested-turn request even if the answer exceeds the editor limit', async () => {
  const f = fixture(1, 2_500);
  f.setStoryReply('long response '.repeat(8_000));
  const { generationId } = f.coordinator.impersonate(f.state().revision, randomUUID(), f.chatId, randomUUID(), '');
  await expect.poll(() => f.store.generation(generationId)?.status).toBe('failed');
  expect(f.calls).toHaveLength(1);
  expect(f.store.requestHistory(f.chatId, { page: 1, limit: 10 }).items).toMatchObject([
    { requestId: generationId, kind: 'impersonate', status: 'succeeded', error: null },
  ]);
});

it('retains refused repair output for inspection without creating or selecting a candidate', async () => {
  const f = fixture(8);
  await f.idle(f.start('step'));
  f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Mira kept the key.', f.chatId);
  const before = f.state().context;
  f.setMode('refusal');
  const id = f.start('repair');
  expect((await f.idle(id)).status).toBe('failed');
  expect(f.coordinator.context.progress(id)).toEqual({ status: 'failed' });
  expect(f.store.contexts.details(id).steps.at(-1)).toMatchObject({
    status: 'failed', rejectedText: "I can't help with this.", result: null,
  });
  expect(f.state().context.selected).toEqual(before.selected);
  expect(f.state().context.summaries).toEqual(before.summaries);
  expect(() => f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'approve')).toThrow();
  await f.resume();
  expect(f.store.contexts.details(id).steps.at(-1)).toHaveProperty('rejectedText', "I can't help with this.");
  expect(JSON.stringify(f.store.contexts.details(id))).not.toContain('summary-secret');
  expect(() => validateContent(f.store.sqlite)).not.toThrow();
  f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'close');
  expect(f.state().context.selected).toEqual(before.selected);
});

// Legacy alternatives are seeded only into an isolated temporary database.
function retainedAlternative(f: ReturnType<typeof fixture>, source: SummaryNode, overrides: Partial<SummaryNode> = {}): SummaryNode {
  const node: SummaryNode = { ...structuredClone(source), id: randomUUID(), revision: 0, basedOn: undefined, corrections: undefined, prior: [], createdAt: new Date().toISOString(), ...overrides };
  f.store.sqlite.prepare('INSERT INTO summaries (id, revision, chat_id, data) VALUES (?, ?, ?, ?)').run(node.id, node.revision, f.chatId, JSON.stringify(node));
  return node;
}

it.each([
  ["I can't help with this.", undefined],
  ['К сожалению, я не могу выполнить этот запрос.', { version: 1, result: 'passed' }],
])('detects legacy refusal %j before prepared memory can be used', async (text, refusalCheck) => {
  const f = fixture(8);
  expect((await f.idle(f.start())).status).toBe('succeeded');
  const before = f.state();
  const ref = before.context.selected[0];
  const node = before.context.summaries.find(node => refKey(node) === refKey(ref));
  expect(node).toBeDefined();
  f.store.sqlite.prepare('UPDATE summaries SET data = ? WHERE chat_id = ? AND id = ? AND revision = ?')
    .run(JSON.stringify({ ...node, text, refusalCheck }), f.chatId, ref.id, ref.revision);
  const checked = f.state();
  expect(checked.context.summaries.find(node => refKey(node) === refKey(ref))).toEqual({
    ...node, text, refusalCheck: { version: summaryRefusalFilterVersion, result: 'suspected' },
  });
  expect(checked.context.selected).toEqual(before.context.selected);
  expect(checked.context.archivedTurnIds).toEqual(before.context.archivedTurnIds);
  expect(checked.revision).toBe(before.revision);
  expect(contextPlan(checked).ready).toBe(false);
  expect(() => assembleRequest(checked.connection!, checked.settings, checked.turns, checked.sources, checked.context)).toThrow(/refusal/i);
  expect(f.calls.length).toBe(before.context.jobs.reduce((count, job) => count + (job.generatedCount ?? 0), 0));
});

function legacyRefusal(f: ReturnType<typeof fixture>, node: SummaryNode) {
  f.store.sqlite.prepare('UPDATE summaries SET data = ? WHERE chat_id = ? AND id = ? AND revision = ?')
    .run(JSON.stringify({ ...node, text: "I can't help with this. Please try a different request.", refusalCheck: undefined }), f.chatId, node.id, node.revision);
  return f.state().context.summaries.find(saved => refKey(saved) === refKey(node))!;
}

describe('saved refusal recovery', () => {
  it.each(['child', 'prior', 'correction'] as const)('withholds refused previous %s text, supplies its clean replacement, and rejects an unresolved current source', kind => {
    const f = fixture(8), snapshot = f.state();
    const source: SummaryNode = { id: randomUUID(), revision: 0, level: 1, text: "I can't help with this.",
      turns: snapshot.turns.slice(0, 2).map(turn => ({ turnId: turn.id, userRevision: turn.user.revision, assistantRevision: turn.assistant.sourceRevision ?? turn.assistant.revision, complete: true })),
      children: [], prior: [], approved: true, manual: kind === 'correction', createdAt: '' };
    const replacement: SummaryNode = { ...source, revision: 1, text: 'Mira kept the brass key and Leon left the cellar closed.', basedOn: source };
    const consumer: SummaryNode = { ...source, id: randomUUID(), level: kind === 'child' ? 2 : 1,
      text: 'Mira waited for Leon beside the cellar.', manual: false,
      children: kind === 'child' ? [source] : [], prior: kind === 'prior' ? [source] : [], corrections: kind === 'correction' ? [source] : [] };
    const operation = { level: consumer.level, turnIds: consumer.turns.map(source => source.turnId), children: kind === 'child' ? [replacement] : [], repair: consumer };
    const current = { ...snapshot, context: { ...snapshot.context, summaries: [source, replacement, consumer] } };
    const inputs = repairInputs(current, operation, null);
    expect(inputs.reusable).toBe(false);
    expect(inputs.known).toBe(false);
    expect(inputs.changes.find(change => change.kind === kind)).toMatchObject({ before: null, after: replacement.text, beforeOmitted: 'unusable_summary' });
    const request = summaryRequest(current, operation, snapshot.connection!);
    expect(JSON.stringify(request.request.body)).not.toContain(source.text);
    expect(JSON.stringify(request.request.body)).toContain(replacement.text);
    const unresolved = { ...current, context: { ...current.context, summaries: [source, consumer] } };
    expect(() => summaryRequest(unresolved, { ...operation, children: kind === 'child' ? [source] : [] }, snapshot.connection!)).toThrow(/source summary may contain a refusal/);
  });

  it('persists checks without changing text/provenance, discovers them in Story, and retains a false-positive decision across restart', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    const node = legacyRefusal(f, f.state().context.summaries[0]);
    const before = f.state(), calls = f.calls.length;
    const history = f.store.contexts.details(before.context.jobs[0].id);
    f.store.sqlite.exec("CREATE TRIGGER reject_repeated_check BEFORE UPDATE ON summaries BEGIN SELECT RAISE(ABORT, 'cached summaries must not be rescanned'); END");
    expect(f.state().context.summaries).toEqual(before.context.summaries);
    f.store.sqlite.exec('DROP TRIGGER reject_repeated_check');
    const story = new StoryReader(f.store).read(f.chatId, { limit: 15, shift: 0 });
    expect(story.memory).toMatchObject({ refusalCount: 1, refusalBlocked: true });
    expect(() => f.store.begin(before.revision, randomUUID(), 'A new scene.', f.chatId)).toThrow(/refusal/);
    expect(f.state().turns).toEqual(before.turns);
    expect(f.state().revision).toBe(before.revision);
    // A restored check from an unknown detector version must not be trusted.
    f.store.sqlite.prepare("UPDATE summaries SET data = json_set(data, '$.refusalCheck.version', ?, '$.refusalCheck.result', 'passed') WHERE chat_id = ? AND id = ?")
      .run(summaryRefusalFilterVersion + 1, f.chatId, node.id);
    expect(f.state().context.summaries[0].refusalCheck).toEqual({ version: summaryRefusalFilterVersion, result: 'suspected' });
    f.store.contexts.resolveRefusals(f.chatId, before.revision, summaryRefusalFilterVersion, [node], 'keep');
    const kept = f.state();
    expect(refusalFindings(kept.context)).toEqual([]);
    expect(contextPlan(kept).stale).toEqual([]);
    expect(() => assembleRequest(kept.connection!, kept.settings, kept.turns, kept.sources, kept.context, { validateLimits: false })).not.toThrow();
    expect(kept.context.selected).toEqual(before.context.selected);
    expect(kept.context.summaries[0]).toMatchObject({ text: node.text, revision: node.revision, refusalCheck: { decision: 'keep' } });
    expect(f.store.contexts.details(before.context.jobs[0].id)).toEqual(history);
    expect(() => validateContent(f.store.sqlite)).not.toThrow();
    await f.resume();
    expect(f.state().context.summaries).toEqual(kept.context.summaries);
    expect(f.calls).toHaveLength(calls);
    f.store.contexts.editSummary(f.chatId, f.state().revision, node, "I cannot summarize this content.");
    expect(refusalFindings(f.state().context)).toHaveLength(1);
  });

  it('forces reconstruction with unchanged turns and withholds old refused inputs when repairing all required consumers', async () => {
    const f = fixture(24); await f.idle(f.start());
    const original = f.state();
    const source = original.context.summaries.find(node => node.level === 1)!;
    const node = legacyRefusal(f, source), calls = f.calls.length;
    const history = original.context.jobs.map(job => f.store.contexts.details(job.id));
    f.store.contexts.resolveRefusals(f.chatId, f.state().revision, summaryRefusalFilterVersion, [node], 'regenerate');
    expect(repairQueue(f.state().turns, f.state().context)[0].repair).toEqual({ id: node.id, revision: node.revision });
    f.setMode('unchanged');
    const id = f.start('repair');
    expect((await f.idle(id)).status).toBe('awaiting_review');
    expect(f.calls).toHaveLength(calls + 1);
    const rebuilt = JSON.parse(f.calls[calls].request.body.messages.at(-1)!.content);
    expect(rebuilt.previous_summary).toBeUndefined();
    expect(rebuilt.sources).toHaveLength(2);
    expect(JSON.stringify(rebuilt)).toContain(f.imported[0].user);
    const firstCandidate = f.state().context.summaries.find(node => !node.approved)!;
    expect(firstCandidate.id).toBe(node.id);
    let approvals = 0;
    while (f.store.contexts.job(id).status === 'awaiting_review' && approvals < 100) {
      f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'approve');
      await f.idle(id); approvals++;
    }
    expect(f.store.contexts.job(id).status).toBe('succeeded');
    expect(approvals).toBeGreaterThan(1);
    const recovery = f.calls.slice(calls).map(call => call.request.body);
    expect(JSON.stringify(recovery)).not.toContain(node.text);
    expect(JSON.stringify(recovery)).not.toContain("I can't help");
    const payloads = recovery.map(body => JSON.parse(body.messages.at(-1)!.content));
    expect(payloads.some(payload => payload.changes?.some((change: { before: string | null; beforeOmitted?: string }) => change.before === null && change.beforeOmitted === 'unusable_summary'))).toBe(true);
    expect(f.state().turns).toEqual(original.turns);
    expect(f.state().context.summaries.find(saved => refKey(saved) === refKey(node))?.text).toBe(node.text);
    expect(contextPlan(f.state()).stale).toEqual([]);
    expect(refusalFindings(f.state().context)).toEqual([]);
    expect(original.context.jobs.map(job => f.store.contexts.details(job.id))).toEqual(history);
    expect(() => validateContent(f.store.sqlite)).not.toThrow();
  });

  it('preserves approved recovery progress on Close and restart, and rejects late cancelled output', async () => {
    const f = fixture(24); await f.idle(f.start());
    const node = legacyRefusal(f, f.state().context.summaries.find(node => node.level === 1)!);
    f.store.contexts.resolveRefusals(f.chatId, f.state().revision, summaryRefusalFilterVersion, [node], 'regenerate');
    const id = f.start('repair'); await f.idle(id);
    const candidate = f.state().context.summaries.find(node => !node.approved)!;
    f.holdNext();
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'approve');
    await expect.poll(() => f.store.contexts.job(id).stepCount).toBe(2);
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'close');
    f.release();
    await f.resume();
    expect(f.state().context.summaries.find(node => refKey(node) === refKey(candidate))).toMatchObject({ approved: true });
    expect(f.state().context.summaries.filter(node => !node.approved)).toEqual([]);
    expect(contextPlan(f.state()).stale.length).toBeGreaterThan(0);
    const reopened = f.start('repair'); await f.idle(reopened);
    expect(f.store.contexts.job(reopened).status).toBe('awaiting_review');
    expect(f.state().context.summaries.find(node => !node.approved)?.id).not.toBe(candidate.id);
  });

  it('deletes the chronological suffix across layers atomically, preserves turns/requests, and rebuilds through Prepare', async () => {
    const f = fixture(24); await f.idle(f.start());
    const original = f.state();
    const node = legacyRefusal(f, original.context.summaries.find(node => node.level === 1 && node.turns[0].turnId === original.turns[2].id)!);
    const before = f.state(), calls = f.calls.length;
    const preview = summarySuffixDeletion(before.context, before.turns.map(turn => turn.id), [node]);
    expect(preview.boundary).toBe(2);
    expect(preview.deleted.some(summary => summary.level > 1 && summary.turns[0].turnId === original.turns[0].id)).toBe(true);
    const requests = before.context.jobs.flatMap(job => f.store.contexts.steps(job.id).map(step => step.request));
    expect(() => f.store.contexts.resolveRefusals(f.chatId, before.revision - 1, summaryRefusalFilterVersion, [node], 'delete')).toThrow(/changed/);
    expect(f.state()).toEqual(before);
    f.store.sqlite.exec("CREATE TRIGGER reject_refusal_deletion BEFORE DELETE ON summaries BEGIN SELECT RAISE(ABORT, 'synthetic delete failure'); END");
    expect(() => f.store.contexts.resolveRefusals(f.chatId, before.revision, summaryRefusalFilterVersion, [node], 'delete')).toThrow('synthetic delete failure');
    expect(f.state()).toEqual(before);
    f.store.sqlite.exec('DROP TRIGGER reject_refusal_deletion');
    f.store.contexts.resolveRefusals(f.chatId, before.revision, summaryRefusalFilterVersion, [node], 'delete');
    const deleted = f.state();
    expect(deleted.turns).toEqual(before.turns);
    expect(deleted.context.summaries.map(node => node.id).some(id => preview.deletedIds.has(id))).toBe(false);
    expect(deleted.context.selected).toEqual(preview.after.selected);
    expect(deleted.context.jobs.flatMap(job => f.store.contexts.steps(job.id).map(step => step.request))).toEqual(requests);
    expect(f.calls).toHaveLength(calls);
    await f.resume();
    expect(f.state().context.summaries).toEqual(deleted.context.summaries);
    expect((await f.idle(f.start())).status).toBe('succeeded');
    expect(contextPlan(f.state()).ready).toBe(true);
    expect(() => validateContent(f.store.sqlite)).not.toThrow();
  });

  it('does not block roleplay for unused alternatives or Summary-off, and rejects stale filter and busy review actions', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    const original = f.state();
    const inactive = retainedAlternative(f, original.context.summaries[0], { text: 'I cannot summarize this content.', refusalCheck: undefined });
    expect(new StoryReader(f.store).read(f.chatId, { shift: 0, limit: 15 }).memory).toMatchObject({ refusalCount: 1, refusalBlocked: false });
    expect(() => f.store.contexts.resolveRefusals(f.chatId, f.state().revision, summaryRefusalFilterVersion + 1, [inactive], 'keep')).toThrow(/filter changed/);
    const active = legacyRefusal(f, original.context.summaries[0]);
    const prompt = f.store.libraries().prompts.find(prompt => prompt.id === 'default')!;
    f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { name: prompt.name, blocks: prompt.blocks.filter(block => block.kind !== 'marker' || block.marker !== 'summary') }, prompt.id);
    expect(contextPlan(f.state()).stale).toEqual([]);
    expect(() => assembleRequest(f.state().connection!, f.state().settings, f.state().turns, f.state().sources, f.state().context, { validateLimits: false })).not.toThrow();
    f.holdNext();
    const generation = f.coordinator.start(f.state().revision, randomUUID(), 'A new scene.', f.chatId);
    expect(() => f.store.contexts.resolveRefusals(f.chatId, f.state().revision, summaryRefusalFilterVersion, [active], 'keep')).toThrow();
    f.coordinator.cancel(generation.generationId); f.release();
  });
});

it('resetting the built-in context preserves prepared memory and immutable request history across restart', async () => {
  const f = fixture(24, 500, true);
  f.holdNext();
  const jobId = f.start();
  await expect.poll(() => f.calls.length).toBe(1);
  const running = f.state();
  expect(() => f.store.saveLibrary(f.store.libraryRevision(), 'contexts', defaultContextPreset, 'default-context')).toThrow('memory preparation');
  expect(f.state()).toEqual(running);
  f.release();
  expect((await f.idle(jobId)).status).toBe('succeeded');
  const before = f.state();
  expect(before.context.selected.length).toBeGreaterThan(0);
  const details = before.context.jobs.map(job => f.store.contexts.details(job.id));
  const calls = f.calls.length;
  f.store.saveLibrary(f.store.libraryRevision(), 'contexts', defaultContextPreset, 'default-context');
  const reset = f.state();
  expect(reset).toEqual({ ...before, revision: before.revision + 1, context: { ...before.context, preset: reset.context.preset } });
  expect(reset.context.preset).toMatchObject(defaultContextPreset);
  expect(f.calls).toHaveLength(calls);
  expect(reset.context.jobs.map(job => f.store.contexts.details(job.id))).toEqual(details);
  await f.resume();
  expect(f.state()).toEqual(reset);
});

describe('chat Connection for summarization', () => {
  it.each(['step', 'prepare', 'automatic'] as const)('uses the chat model and credentials for %s preparation when the preset has no explicit Connection', async mode => {
    const f = fixture(12, 700);
    const { connection, settings } = f.state();
    if (!connection || !settings.connectionId) throw new Error('Missing fixture Connection');
    const extras = { min_p: 0.1, chat_template_kwargs: { enable_thinking: false } };
    f.store.saveLibrary(f.store.libraries().revision, 'connections', { ...connection, customParameters: extras }, settings.connectionId);
    const preset = f.state().context.preset!;
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...defaultContextPreset, connectionId: null, minTail: 2, batchSize: 2, promotionGroup: 2, retainedPerLevel: 1 }, preset.id);
    if (mode === 'automatic') {
      f.coordinator.start(f.state().revision, randomUUID(), 'Leon waits.', f.chatId);
      await expect.poll(() => f.state().generations[0].status).toBe('succeeded');
    } else {
      expect((await f.idle(f.start(mode))).status).toBe('succeeded');
    }
    expect(f.state().context.archivedTurnIds.length).toBeGreaterThan(0);
    expect(f.calls.length).toBeGreaterThan(0);
    expect(f.calls.every(call => call.request.body.model === 'story-model' && call.apiKey === 'story-secret')).toBe(true);
    expect(f.calls.map(call => call.request.body)).toEqual(f.calls.map(() => expect.objectContaining(extras)));
    const summary = f.state().context.summaries[0];
    f.store.editPart(f.state().revision, summary.turns[0].turnId, 'user', 'Mira kept her key.', f.chatId);
    const callCount = f.calls.length;
    const repaired = await f.idle(f.start('repair'));
    expect(['succeeded', 'awaiting_review']).toContain(repaired.status);
    expect(f.calls.length).toBeGreaterThan(callCount);
    expect(f.calls.slice(callCount).every(call => call.request.body.model === 'story-model' && call.apiKey === 'story-secret')).toBe(true);
    expect(f.calls.slice(callCount).map(call => call.request.body)).toEqual(f.calls.slice(callCount).map(() => expect.objectContaining(extras)));
  });
});

describe('summary deletion', () => {
  it('deletes every version and consumer atomically, preserves requests and restores a contiguous tail across restart', async () => {
    const f = fixture(24); await f.idle(f.start());
    const before = f.state();
    const target = before.context.summaries.find(node => node.level === 1)!;
    const edited = f.store.contexts.editSummary(f.chatId, before.revision, target, target.text + ' Manual correction.');
    const history = f.state().context.jobs.map(job => f.store.contexts.details(job.id));
    const originalTurns = f.state().turns;
    const callCount = f.calls.length;
    const revision = f.state().revision;
    // A failure after row deletion must roll back both deleted rows and selection.
    f.store.sqlite.exec("CREATE TRIGGER reject_deletion_state BEFORE UPDATE ON context_states BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
    expect(() => f.store.contexts.deleteSummary(f.chatId, revision, edited)).toThrow('test rollback');
    expect(f.state().revision).toBe(revision);
    expect(f.state().context.summaries.some(node => node.id === target.id)).toBe(true);
    expect(f.state().context.selected).toEqual(before.context.selected);
    expect(f.state().context.jobs.map(job => f.store.contexts.details(job.id))).toEqual(history);
    f.store.sqlite.exec('DROP TRIGGER reject_deletion_state');
    const result = f.store.contexts.deleteSummary(f.chatId, revision, edited);
    expect(result.deletedIds).toContain(target.id);
    expect(result.deletedIds.length).toBeGreaterThan(1);
    const after = f.state();
    expect(after.context.summaries.every(node => !result.deletedIds.includes(node.id))).toBe(true);
    expect(after.context.archivedTurnIds).toEqual([]);
    expect(after.context.selected).toEqual([]);
    expect(selectedContext(after.turns, after.context).verbatim).toEqual(originalTurns);
    expect(after.turns).toEqual(originalTurns);
    expect(after.context.jobs.map(job => f.store.contexts.details(job.id))).toEqual(history.map(detail => ({ ...detail, steps: detail.steps.map(step => step.result && result.deletedIds.includes(step.result.id) ? { ...step, resultDeleted: true } : step) })));
    expect(() => validateContent(f.store.sqlite)).not.toThrow();
    // Missing results remain invalid unless explicitly recorded as deleted.
    f.store.sqlite.exec("UPDATE context_steps SET data = json_remove(data, '$.resultDeleted') WHERE json_extract(data, '$.resultDeleted') = 1");
    expect(() => validateContent(f.store.sqlite)).toThrow();
    for (const id of result.deletedIds) f.store.sqlite.prepare("UPDATE context_steps SET data = json_set(data, '$.resultDeleted', json('true')) WHERE json_extract(data, '$.result.id') = ?").run(id);
    expect(f.calls).toHaveLength(callCount);
    expect(() => f.store.contexts.deleteSummary(f.chatId, revision, edited)).toThrow('chat changed');
    expect(() => f.store.contexts.deleteSummary(f.chatId, after.revision, edited)).toThrow('current approved summary');
    await f.resume();
    expect(f.state().context).toEqual(after.context);
  });

  it('rejects deletion while preparing or awaiting review and rejects a summary from another chat', async () => {
    const f = fixture(24); await f.idle(f.start());
    const target = f.state().context.summaries[0];
    const other = f.store.createChat({ title: 'Other', targetInputTokens: 500, connectionId: null, promptId: 'default', characterId: null, personaId: null, contextPresetId: null });
    expect(() => f.store.contexts.deleteSummary(other, f.store.snapshot(other).revision, target)).toThrow('current approved summary');
    f.store.editPart(f.state().revision, target.turns[0].turnId, 'user', 'Changed source', f.chatId);
    f.holdNext();
    const job = f.start('repair');
    await expect.poll(() => f.calls.at(-1)?.request.body.messages.at(-1)?.content).toContain('previous_summary');
    expect(() => f.store.contexts.deleteSummary(f.chatId, f.state().revision, target)).toThrow('memory preparation');
    f.release();
    expect((await f.idle(job)).status).toBe('awaiting_review');
    const before = f.state();
    expect(() => f.store.contexts.deleteSummary(f.chatId, before.revision, target)).toThrow('Close the repair review');
    expect(f.state()).toEqual(before);
  });
});

describe('manual summary edits', () => {
  it('replaces an edited promotion with finer memory and then originals as the target rises', async () => {
    const f = fixture(24);
    expect((await f.idle(f.start())).status).toBe('succeeded');
    const before = f.state();
    const parent = selectedContext(before.turns, before.context).summaries.filter(node => node.level === 2).at(-1);
    const connection = before.connection;
    if (!connection || parent?.level !== 2) throw new Error('Expected a selected Level 2 summary');
    const edit = 'Mira kept a silver duplicate in her boot.';
    const edited = f.store.contexts.editSummary(f.chatId, before.revision, parent, edit);
    const end = before.turns.findIndex(turn => turn.id === parent.turns.at(-1)?.turnId) + 1;
    const archivedTurnIds = before.turns.slice(0, end).map(turn => turn.id);
    const prefix = new Set(archivedTurnIds);
    const children = before.context.summaries.filter(node => node.level === 1 && node.turns.every(turn => prefix.has(turn.turnId)))
      .map(({ id, revision }) => ({ id, revision }));
    const childSelection = { ...before.context, selected: children, archivedTurnIds };
    const target = assembleRequest(connection, before.settings, before.turns, before.sources, childSelection, { validateLimits: false }).budget.inputTokens;
    const updateTarget = (targetInputTokens: number) => {
      const { title, connectionId, promptId, characterId, personaId, contextPresetId } = f.state().settings;
      f.store.updateChat(f.state().revision, f.chatId, { title, connectionId: connectionId ?? null, promptId: promptId ?? 'default', characterId: characterId ?? null, personaId: personaId ?? null, contextPresetId, targetInputTokens });
    };
    const calls = f.calls.length;
    updateTarget(target);
    const prepared = await f.idle(f.start());
    expect(prepared, prepared.error ?? '').toMatchObject({ status: 'succeeded', generatedCount: 0 });
    const finer = f.state();
    expect(finer.context.selected).toEqual(children);
    const request = assembleRequest(connection, finer.settings, finer.turns, finer.sources, finer.context);
    expect(request.budget.inputTokens).toBe(target);
    expect(JSON.stringify(request.body)).not.toContain(edit);

    updateTarget(50_000);
    expect(await f.idle(f.start())).toMatchObject({ status: 'succeeded', stepCount: 0 });
    await f.resume();
    const restored = f.state();
    expect(restored.context.selected).toEqual([]);
    expect(restored.context.archivedTurnIds).toEqual([]);
    expect(restored.context.summaries).toEqual(finer.context.summaries);
    expect(restored.context.summaries.find(node => refKey(node) === refKey(edited))).toMatchObject({ text: edit, manual: true });
    expect(restored.turns).toEqual(before.turns);
    expect(f.calls).toHaveLength(calls);

    updateTarget(before.settings.targetInputTokens);
    expect(await f.idle(f.start())).toMatchObject({ status: 'succeeded', generatedCount: 0 });
    expect(f.state().context.selected).toContainEqual(edited);
    expect(f.calls).toHaveLength(calls);
  });

  it('offers explicit repair for an unused stale edit without involving it in Prepare, single-step selection or Send', async () => {
    const f = fixture(24);
    expect((await f.idle(f.start())).status).toBe('succeeded');
    const source = f.state().context.summaries.find(node => node.level === 2)!;
    const child = f.state().context.summaries.find(node => refKey(node) === refKey(source.children[0]))!;
    const copiedChild = retainedAlternative(f, child);
    const correction = retainedAlternative(f, source, {
      manual: true, text: 'Mira kept the key; her sister has a duplicate.', children: [copiedChild, ...source.children.slice(1)],
    });
    f.store.contexts.editSummary(f.chatId, f.state().revision, copiedChild, 'Mira hid the key beneath the floor.');
    const before = f.state();
    expect(contextPlan(before)).toMatchObject({ blocked: null, stale: [], repairCount: 1 });

    const { title, connectionId, promptId, characterId, personaId, contextPresetId } = before.settings;
    f.store.updateChat(before.revision, f.chatId, { title, connectionId: connectionId ?? null, promptId: promptId ?? 'default', characterId: characterId ?? null, personaId: personaId ?? null, contextPresetId, targetInputTokens: 50_000 });
    const calls = f.calls.length;
    expect(await f.idle(f.start())).toMatchObject({ status: 'succeeded', stepCount: 0 });
    expect(await f.idle(f.start('step'))).toMatchObject({ status: 'succeeded', stepCount: 0 });
    expect(f.state().context.selected).toEqual([]);
    expect(f.state().context.summaries).toEqual(before.context.summaries);
    expect(f.calls).toHaveLength(calls);

    f.coordinator.start(f.state().revision, randomUUID(), 'Leon waits.', f.chatId);
    await expect.poll(() => f.state().generations[0]?.status).toBe('succeeded');
    expect(f.calls).toHaveLength(calls + 1);
    expect(f.calls.at(-1)?.request.body.model).toBe('story-model');
    expect(JSON.stringify(f.calls.at(-1)?.request.body)).not.toContain(correction.text);
    expect(f.state().context.summaries).toEqual(before.context.summaries);
  });

  it('repairs an existing correction dependency across cancellation, stale review and a failed approval transaction', async () => {
    const f = fixture(24); await f.idle(f.start());
    const source = f.state().context.summaries.find(node => node.level === 1)!;
    const correction = retainedAlternative(f, source, { manual: true, text: 'Author correction: Mira kept a silver duplicate.' });
    const consumer = selectedContext(f.state().turns, f.state().context).summaries.at(-1);
    if (!consumer) throw new Error('Expected a selected summary');
    // Older reviewed repairs could explicitly consume a manual correction.
    f.store.sqlite.prepare('UPDATE summaries SET data = ? WHERE chat_id = ? AND id = ? AND revision = ?')
      .run(JSON.stringify({ ...consumer, corrections: [{ id: correction.id, revision: correction.revision }] }), f.chatId, consumer.id, consumer.revision);
    const firstEdit = f.store.contexts.editSummary(f.chatId, f.state().revision, correction, correction.text + ' It is brass.');
    const obsolete = retainedAlternative(f, source, { turns: source.turns.map(turn => ({ ...turn, userRevision: 999 })) });
    const other = f.store.createChat({ title: 'Independent', targetInputTokens: 500, connectionId: null, promptId: 'default', characterId: null, personaId: null });
    const untouched = f.store.snapshot(other), before = f.state().context.selected;
    expect(repairQueue(f.state().turns, f.state().context).at(-1)?.repair).toEqual({ id: obsolete.id, revision: obsolete.revision });
    f.holdNext();
    const cancelled = f.start('repair');
    await expect.poll(() => f.store.contexts.steps(cancelled).length).toBe(1);
    f.coordinator.context.cancel(cancelled);
    f.release();
    expect((await f.idle(cancelled)).status).toBe('cancelled');
    expect(f.state().context.selected).toEqual(before);
    expect(f.state().context.summaries.some(node => !node.approved)).toBe(false);
    f.setMode('near');
    const id = f.start('repair');
    expect((await f.idle(id)).status).toBe('awaiting_review');
    const current = f.store.contexts.editSummary(f.chatId, f.state().revision, firstEdit, correction.text + ' It opens the cellar.');
    expect(() => f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'approve')).toThrow(/changed/i);
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'regenerate');
    expect((await f.idle(id)).status).toBe('awaiting_review');
    const step = f.store.contexts.steps(id).at(-1)!;
    expect(step.operation.repair).toEqual({ id: consumer.id, revision: consumer.revision });
    expect(JSON.stringify(step.request?.body)).toContain('It opens the cellar.');
    const pending = f.state();
    f.store.sqlite.exec("CREATE TRIGGER reject_editorial_approval BEFORE UPDATE ON context_states BEGIN SELECT RAISE(ABORT, 'synthetic editorial write failure'); END;");
    const command = randomUUID();
    expect(() => f.coordinator.context.repairAction(id, pending.revision, command, 'approve')).toThrow('synthetic editorial write failure');
    expect(f.state()).toEqual(pending);
    f.store.sqlite.exec('DROP TRIGGER reject_editorial_approval');
    f.coordinator.context.repairAction(id, pending.revision, command, 'approve');
    expect((await f.idle(id)).status).toBe('awaiting_review');
    expect(f.store.contexts.steps(id).at(-1)?.operation.repair?.id).toBe(obsolete.id);
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'close');
    const repaired = selectedContext(f.state().turns, f.state().context).summaries.at(-1);
    expect(repaired?.corrections).toEqual([current]);
    expect(f.store.snapshot(other)).toEqual(untouched);
    expect(f.state().context.summaries.find(node => refKey(node) === refKey(correction))?.text).toBe(correction.text);
  });

  it('regenerates a saved repair after reopen when its target is inactive', async () => {
    const f = fixture(8);
    await f.idle(f.start('step'));
    const before = f.state();
    const text = 'Mira kept the spare key.';
    const edited = f.store.contexts.editSummary(f.chatId, before.revision, before.context.selected[0], text);
    f.store.editPart(f.state().revision, before.turns[0].id, 'user', 'Mira loaned the key to Leon.', f.chatId);
    const id = f.start('repair');
    expect((await f.idle(id)).status).toBe('awaiting_review');
    const step = f.store.contexts.steps(id).at(-1)!;

    // Simulate a stored review whose target is now retained outside the cutoff.
    f.store.sqlite.prepare('UPDATE context_states SET data = ? WHERE chat_id = ?')
      .run(JSON.stringify({ selected: [], archivedTurnIds: [] }), f.chatId);
    await f.resume();
    expect(f.store.contexts.job(id).status).toBe('awaiting_review');
    const calls = f.calls.length;
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'regenerate');
    expect((await f.idle(id)).status).toBe('awaiting_review');
    expect(f.store.contexts.steps(id)).toMatchObject([
      { id: step.id, status: 'discarded', result: null },
      { status: 'candidate', operation: { repair: edited } },
    ]);
    expect(f.state().context.selected).toEqual([]);
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'approve');
    expect((await f.idle(id)).status).toBe('succeeded');
    expect(f.state().context.summaries.find(node => refKey(node) === refKey(edited))).toMatchObject({ text, manual: true });
    expect(f.state().context.summaries.every(node => node.approved)).toBe(true);
    expect(f.state().context.selected).toEqual([]);
    expect(f.calls).toHaveLength(calls + 1);
  });
});

describe('durable imported-session preparation', () => {
  it('upgrades legacy prompts without rewriting saved summaries, selections or preparation requests', async () => {
    const f = fixture(24);
    await f.idle(f.start());
    const node = f.state().context.summaries.find(node => node.level === 1)!;
    f.store.contexts.editSummary(f.chatId, f.state().revision, node, node.text + ' Author correction: Mira kept a duplicate.');
    const { id: _, revision: presetRevision, ...preset } = f.store.contextPreset(f.contextId)!;
    f.store.sqlite.prepare('UPDATE library SET data = ? WHERE id = ?').run(JSON.stringify({ ...preset, ...legacyContextPrompts }), f.contextId);
    f.store.sqlite.exec('DROP TABLE character_pictures; DROP TABLE picture_assets; DROP TRIGGER tagged_character_kind; DROP TABLE character_tags; DROP TABLE tags');
    f.store.sqlite.pragma('user_version = 5');
    const before = f.state();
    const records = () => ['summaries', 'context_states', 'context_jobs', 'context_steps', 'generations', 'credentials'].map(table => legacyRows(f.store.sqlite, table));
    const saved = records(), calls = f.calls.length;
    removeVariantSchema(f.store.sqlite);
    await f.resume();
    expect(records()).toEqual(saved);
    expect(f.calls).toHaveLength(calls);
    expect(f.state().turns).toEqual(before.turns);
    expect(f.state().revision).toBe(before.revision + 1);
    expect(f.state().context.preset).toMatchObject({
      extractionPrompt: legacyContextPreset.extractionPrompt, promotionPrompt: legacyContextPreset.promotionPrompt, revision: presetRevision + 1,
    });
  });
  it('treats a normalized identical summary save as a no-op while validating conflicts', async () => {
    const f = fixture(24); await f.idle(f.start());
    const node = f.state().context.summaries.find(node => node.level === 1)!;
    const before = f.state();
    expect(f.store.contexts.editSummary(f.chatId, before.revision, node, `\n ${node.text} \n`)).toEqual({ id: node.id, revision: node.revision });
    expect(f.state()).toEqual(before);
    expect(() => f.store.contexts.editSummary(f.chatId, before.revision - 1, node, node.text)).toThrow();
    const legacy = retainedAlternative(f, node, { id: node.id, revision: node.revision + 1, manual: true, basedOn: node });
    const historical = f.state();
    expect(f.store.contexts.editSummary(f.chatId, historical.revision, legacy, legacy.text)).toEqual({ id: legacy.id, revision: legacy.revision });
    expect(f.state()).toEqual(historical);
    expect(() => f.store.contexts.editSummary(f.chatId, historical.revision, node, node.text)).toThrow('current approved summary revision');
  });
  it('keeps all history verbatim when the complete request fits', async () => {
    const f = fixture(4, 10_000);
    expect((await f.idle(f.start())).status).toBe('succeeded');
    expect(f.calls).toHaveLength(0); expect(f.state().context.selected).toEqual([]);
  });

  it('prepares imported history, promotes uneven results, and resumes the exact committed selection', async () => {
    // A lower target reaches promotion with fewer durable writes on Windows runners.
    const f = fixture(16, 380);
    const original = f.state().turns;
    expect((await f.idle(f.start())).status).toBe('succeeded');
    const saved = f.state();
    expect(contextPlan(saved).ready).toBe(true);
    expect(saved.turns).toEqual(original);
    const extractionLengths = new Set(saved.context.summaries.filter(node => node.level === 1).map(node => node.text.length));
    expect(extractionLengths.size).toBeGreaterThan(1);
    const selected = selectedContext(saved.turns, saved.context).summaries;
    expect(selected.some(node => node.level > 1)).toBe(true);
    expect(selected.flatMap(node => node.turns.map(source => source.turnId))).toEqual(saved.context.archivedTurnIds);
    expect(f.calls.every(call => call.apiKey === 'summary-secret')).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('summary-secret');
    const steps = f.store.contexts.steps(saved.context.jobs[0].id);
    expect(steps.every(step => step.status === 'saved' && step.inputAfter! < step.inputBefore)).toBe(true);
    await f.resume();
    expect(f.state().context.selected).toEqual(saved.context.selected);
    expect(f.state().context.archivedTurnIds).toEqual(saved.context.archivedTurnIds);
    const calls = f.calls.length;
    expect((await f.idle(f.start())).status).toBe('succeeded');
    expect(f.calls).toHaveLength(calls);
  });

  it('automatically prepares before a roleplay request, using separate credentials and saved coverage', async () => {
    const f = fixture();
    f.coordinator.start(f.state().revision, randomUUID(), 'Leon puts the key in his pocket.', f.chatId);
    await expect.poll(() => f.state().generations[0].status, { timeout: 5_000 }).toBe('succeeded');
    const saved = f.state(), roleplay = f.calls.at(-1)!;
    expect(roleplay.apiKey).toBe('story-secret'); expect(roleplay.request.body.model).toBe('story-model');
    expect(f.calls.slice(0, -1).every(call => call.apiKey === 'summary-secret')).toBe(true);
    expect(saved.generations[0].request?.context?.selected).toEqual(saved.context.selected);
    expect(saved.generations[0].request?.body).toEqual(roleplay.request.body);
    expect(saved.turns.at(-1)?.complete).toBe(true);
    expect(saved.turns.at(-1)?.assistant.text).toBe('Leon pockets the brass key.');
  });

  it.each(['absent', 'disabled'] as const)('uses recent history with Summary %s, keeps saved memory, then prepares after re-enabling', async mode => {
    const f = fixture();
    await f.idle(f.start());
    const saved = structuredClone(f.state().context);
    const defaultPrompt = compactPrompt;
    const { assembleRequest } = await import('../src/core/prompt.js');
    const blocks = mode === 'absent' ? defaultPrompt.blocks.filter(block => block.id !== 'summary') : defaultPrompt.blocks.map(block => ({ ...block, enabled: block.id !== 'summary' }));
    f.store.saveLibrary(f.store.libraries().revision, 'prompts', { ...defaultPrompt, blocks }, 'default');
    expect(contextPlan(f.state())).toMatchObject({ ready: true, next: null, stale: [] });
    expect(() => f.start()).toThrow('Summaries are disabled');
    expect(f.state().context.jobs).toEqual(saved.jobs);
    const current = f.state();
    const text = 'Leon puts the brass key in his pocket.';
    const preview = assembleRequest(current.connection!, current.settings, [...current.turns, { id: 'draft', position: 49, complete: false, user: { id: 'draft-u', revision: 0, text }, assistant: { id: 'draft-a', revision: 0, text: '' } }], current.sources, current.context);
    const calls = f.calls.length;
    f.coordinator.start(current.revision, randomUUID(), text, f.chatId);
    await expect.poll(() => f.state().generations[0].status).toBe('succeeded');
    expect(f.calls.slice(calls).map(call => call.request.body.model)).toEqual(['story-model']);
    const sent = f.calls.at(-1)!.request;
    expect(sent.body).toEqual(preview.body);
    expect(sent.history?.mode).toBe('recent');
    expect(sent.budget.inputTokens).toBeLessThanOrEqual(current.settings.targetInputTokens);
    expect(sent.body.messages.some(message => message.content.includes('[Memory L'))).toBe(false);
    expect(f.state().context).toEqual(saved);
    f.store.saveLibrary(f.store.libraries().revision, 'prompts', defaultPrompt, 'default');
    expect((await f.idle(f.start())).status).toBe('succeeded');
    expect(contextPlan(f.state()).ready).toBe(true);
    expect(f.state().context.summaries).toEqual(expect.arrayContaining(saved.summaries));
    const preparedCalls = f.calls.length;
    expect((await f.idle(f.start())).status).toBe('succeeded');
    expect(f.calls).toHaveLength(preparedCalls);
  });

  it('allows continuation with unused stale memory while summaries are disabled, and requires repair when enabled', async () => {
    const f = fixture(); await f.idle(f.start());
    const defaultPrompt = compactPrompt;
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'The key was never given away.', f.chatId);
    expect(contextPlan(f.state()).stale.length).toBeGreaterThan(0);
    f.store.saveLibrary(f.store.libraries().revision, 'prompts', { ...defaultPrompt, blocks: defaultPrompt.blocks.filter(block => block.id !== 'summary') }, 'default');
    const memory = structuredClone(f.state().context), calls = f.calls.length;
    expect(contextPlan(f.state())).toMatchObject({ ready: true, stale: [] });
    f.coordinator.start(f.state().revision, randomUUID(), 'Leon waits.', f.chatId);
    await expect.poll(() => f.state().generations[0].status).toBe('succeeded');
    expect(f.calls).toHaveLength(calls + 1);
    expect(f.state().context).toEqual(memory);
    f.store.saveLibrary(f.store.libraries().revision, 'prompts', defaultPrompt, 'default');
    expect(contextPlan(f.state()).blocked).toContain('out of date');
    expect((await f.idle(f.start())).error).toContain('out of date');
  });

  it.each(['placeholder', 'image', 'refusal', 'length', 'huge'] as const)('keeps sources selected after %s output and retries only explicitly', async mode => {
    const f = fixture(); f.setMode(mode);
    const failed = await f.idle(f.start());
    expect(failed.status).toBe('failed'); expect(failed.error).toBeTruthy();
    expect(f.state().context.archivedTurnIds).toEqual([]); expect(f.state().context.summaries).toEqual([]);
    expect(f.calls).toHaveLength(1);
    expect(f.store.contexts.steps(failed.id)[0].status).toBe('failed');
    f.setMode('normal'); expect((await f.idle(f.start('step'))).status).toBe('succeeded');
    expect(f.state().context.archivedTurnIds).toHaveLength(2);
  });

  it('stops during a later request, retains saved progress and ignores late results', async () => {
    const f = fixture(); f.enableReasoning(); f.holdNext(2);
    const id = f.start();
    await expect.poll(() => f.calls.length).toBe(2);
    const saved = f.state().context;
    expect(saved.summaries).toHaveLength(1);
    expect(saved.archivedTurnIds).toEqual(f.state().turns.slice(0, 2).map(turn => turn.id));
    expect(saved.selected).toEqual([{ id: saved.summaries[0].id, revision: saved.summaries[0].revision }]);
    expect(() => f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Competing edit', f.chatId)).toThrow('preparation');
    f.coordinator.context.cancel(id); f.release();
    await f.idle(id);
    expect(f.state().context.selected).toEqual(saved.selected);
    expect(f.store.requestHistory(f.chatId, { page: 1, limit: 10 }).items.map(step => step.status))
      .toEqual(['cancelled', 'succeeded']);
    const cancelled = f.store.contexts.steps(id).at(-1)!;
    expect(inspectedReasoning(f.store.sqlite, f.chatId, 'memory', cancelled.id)).toBe('Considering … privately.');
    expect(cancelled.request?.response?.text).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.state().context.summaries).toHaveLength(1);
    expect((await f.idle(f.start())).status).toBe('succeeded');
    expect(f.state().context.summaries.some(node => refKey(node) === refKey(saved.summaries[0]))).toBe(true);
  });

  it('recovers interrupted preparation without issuing another model request', async () => {
    const f = fixture(); await f.idle(f.start('step')); f.enableReasoning(); f.holdNext();
    const id = f.start(), selected = f.state().context.selected;
    await expect.poll(() => f.calls.length).toBe(2);
    // Shut down while the provider still holds the request, then release the late result.
    const stopping = f.coordinator.shutdown(); f.release(); await stopping;
    await f.resume();
    expect(f.store.contexts.job(id).status).toBe('interrupted');
    expect(f.state().context.selected).toEqual(selected); expect(f.calls).toHaveLength(2);
    const [step] = f.store.contexts.steps(id);
    expect(step.status).toBe('interrupted');
    expect(inspectedReasoning(f.store.sqlite, f.chatId, 'memory', step.id)).toBe('Considering … privately.');
    expect(step.request?.response?.text).toBeUndefined();
  });

  it('ignores a late cancelled result after clearing memory', async () => {
    const f = fixture(); f.holdNext(); const id = f.start();
    await expect.poll(() => f.calls.length).toBe(1);
    f.coordinator.context.cancel(id);
    const turns = f.state().turns;
    f.store.contexts.clearMemory(f.chatId, f.state().revision);
    f.release(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.state().context.summaries).toEqual([]); expect(f.state().context.jobs).toEqual([]);
    expect(f.state().turns).toEqual(turns);
  });

  it('immediately cancels response-owned preparation and permits resolving the pending turn', async () => {
    const f = fixture(); f.holdNext();
    const { generationId } = f.coordinator.start(f.state().revision, randomUUID(), 'Leon waits.', f.chatId);
    await expect.poll(() => f.calls.length).toBe(1);
    f.coordinator.cancel(generationId);
    expect(f.state().context.jobs[0].status).toBe('cancelled');
    f.store.deleteTurn(f.state().revision, f.state().turns.at(-1)!.id, f.chatId);
    f.release(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.state().turns).toHaveLength(f.imported.length); expect(f.state().context.selected).toEqual([]);
  });

  it('rejects a stale asynchronous result before any coverage change', async () => {
    const f = fixture(); f.holdNext(); const id = f.start();
    await expect.poll(() => f.calls.length).toBe(1);
    f.store.sqlite.prepare('UPDATE turns SET user_revision = user_revision + 1 WHERE id = ?').run(f.state().turns[0].id);
    // Even a missed chat-revision bump must not bypass the captured part revisions.
    f.release();
    expect((await f.idle(id)).status).toBe('failed');
    expect(f.state().context.selected).toEqual([]); expect(f.state().context.summaries).toEqual([]);
  });

  it('rolls back the summary and cutoff together when the selection write fails', async () => {
    const f = fixture();
    f.store.sqlite.exec("CREATE TRIGGER synthetic_context_write_failure BEFORE INSERT ON context_states BEGIN SELECT RAISE(ABORT, 'synthetic_write_failure'); END");
    expect((await f.idle(f.start('step'))).status).toBe('failed');
    expect(f.state().context.summaries).toEqual([]); expect(f.state().context.archivedTurnIds).toEqual([]);
    f.store.sqlite.exec('DROP TRIGGER synthetic_context_write_failure');
    await f.idle(f.start('step')); expect(f.state().context.summaries).toHaveLength(1); expect(f.state().context.archivedTurnIds).toHaveLength(2);
  });

  it('fails before a model call when the fixed batch cannot fit the summary Connection', async () => {
    const f = fixture(), connectionId = f.state().context.preset!.connectionId!;
    f.store.saveLibrary(f.store.libraries().revision, 'connections', { ...f.store.connection(connectionId), contextWindow: 350, maxOutputTokens: 100 }, connectionId);
    const job = await f.idle(f.start());
    expect(job.status).toBe('failed'); expect(job.errorMessage?.key).toBe('errors.this_fixed_source_batch_and_summary_instructions_do'); expect(f.calls).toHaveLength(0);
    expect(f.state().context.archivedTurnIds).toEqual([]);
  });

  it('leaves the response pending when automatic preparation rejects output', async () => {
    const f = fixture(); f.behavior.autoRetryMemory = false; f.setMode('placeholder');
    f.coordinator.start(f.state().revision, randomUUID(), 'Leon waits.', f.chatId);
    await expect.poll(() => f.state().generations[0].status).toBe('failed');
    expect(f.state().turns.at(-1)?.complete).toBe(false); expect(f.calls).toHaveLength(1);
    expect(f.state().context.selected).toEqual([]);
    f.setMode('normal'); f.coordinator.start(f.state().revision, randomUUID(), undefined, f.chatId);
    await expect.poll(() => f.state().generations[0].status, { timeout: 5_000 }).toBe('succeeded');
    expect(f.state().turns).toHaveLength(f.imported.length + 1);
  });

  it('allows another chat to generate while the first chat is preparing, and blocks shared edits', async () => {
    const f = fixture(); f.holdNext(); const id = f.start();
    await expect.poll(() => f.calls.length).toBe(1);
    const first = f.state();
    const secondId = f.store.createChat({ title: 'Independent', targetInputTokens: 2_200, connectionId: first.settings.connectionId!, promptId: 'default', characterId: null, personaId: null, contextPresetId: f.contextId });
    seedTranscript(f.store, f.store.snapshot(secondId).revision, secondId, f.imported.slice(0, 8));
    f.coordinator.start(f.store.snapshot(secondId).revision, randomUUID(), 'A separate scene.', secondId);
    await expect.poll(() => f.store.snapshot(secondId).generations[0].status).toBe('succeeded');
    expect(f.store.contexts.job(id).status).toBe('running');
    expect(() => f.store.saveLibrary(f.store.libraries().revision, 'contexts', defaultContextPreset, f.contextId)).toThrow('preparation');
    f.coordinator.context.cancel(id); f.release();
  });

  it('restores the full originals on demand while retaining saved summaries', async () => {
    const f = fixture(); await f.idle(f.start());
    const saved = f.state(), selected = saved.context.selected, calls = f.calls.length;
    const settings = { title: saved.settings.title, targetInputTokens: 100_000, connectionId: saved.settings.connectionId!, promptId: 'default', characterId: null, personaId: null, contextPresetId: f.contextId };
    f.store.updateChat(saved.revision, f.chatId, settings);
    expect(f.state().context.selected).toEqual(selected);
    expect(() => f.store.updateChat(f.state().revision, f.chatId, { ...settings, contextPresetId: null })).toThrow('Clear memory');
    await f.idle(f.start());
    expect(f.calls).toHaveLength(calls); expect(f.state().context.selected).toEqual([]);
    expect(f.state().context.archivedTurnIds).toEqual([]);
    expect(f.state().context.jobs[0]).toMatchObject({ stepCount: 0, generatedCount: 0, reusedCount: 0 });
    expect(f.state().context.summaries).toEqual(saved.context.summaries);
    f.store.contexts.clearMemory(f.chatId, f.state().revision);
    expect(f.state().context.selected).toEqual([]); expect(f.state().context.archivedTurnIds).toEqual([]);
    expect(f.state().context.summaries).toEqual([]); expect(f.state().context.jobs).toEqual([]);
    expect(f.state().turns).toEqual(saved.turns);
    f.store.updateChat(f.state().revision, f.chatId, { ...settings, contextPresetId: null });
    expect(f.state().settings.contextPresetId).toBeNull();
  });

  it('replays compatible old batch and promotion boundaries after a size change', async () => {
    // This transcript reaches promotion without the SQLite writes of the 48-turn fixture.
    const targetInputTokens = 380;
    const f = fixture(16, targetInputTokens);
    expect((await f.idle(f.start())).status).toBe('succeeded');
    const saved = f.state();
    const selectedPromotion = saved.context.summaries.find(node =>
      node.level === 2 && saved.context.selected.some(ref => refKey(ref) === refKey(node)));
    expect(selectedPromotion).toMatchObject({ turns: saved.turns.slice(0, 4).map(sourceOf) });
    expect(selectedPromotion?.children).toHaveLength(2);
    const { id: _id, revision: _revision, ...preset } = saved.context.preset!;
    const settings = { title: saved.settings.title, connectionId: saved.settings.connectionId!, promptId: 'default', characterId: null, personaId: null, contextPresetId: f.contextId };
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...preset, batchSize: 3, promotionGroup: 5 }, f.contextId);
    f.store.updateChat(f.state().revision, f.chatId, { ...settings, targetInputTokens });
    const calls = f.calls.length;

    const prepared = await f.idle(f.start());
    expect(prepared).toMatchObject({ status: 'succeeded', generatedCount: 0, reusedCount: saved.context.summaries.length });
    expect(f.calls).toHaveLength(calls);
    const current = f.state();
    expect(current.context.summaries).toEqual(saved.context.summaries);
    expect(current.context.selected).toEqual(saved.context.selected);
    expect(current.context.archivedTurnIds).toEqual(saved.context.archivedTurnIds);
    expect(contextPlan(current).ready).toBe(true);
    expect((await f.idle(f.start())).status).toBe('succeeded');
    await f.resume();
    expect(f.state().context.selected).toEqual(current.context.selected);
    expect(f.calls).toHaveLength(calls);
  });

  it('keeps partial saved coverage before generating a batch at the new size', async () => {
    const f = fixture(12);
    for (let index = 0; index < 2; index++) expect((await f.idle(f.start('step'))).status).toBe('succeeded');
    const saved = f.state();
    const { id: _id, revision: _revision, ...preset } = saved.context.preset!;
    const settings = { title: saved.settings.title, connectionId: saved.settings.connectionId!, promptId: 'default', characterId: null, personaId: null, contextPresetId: f.contextId };
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...preset, batchSize: 3 }, f.contextId);
    f.store.updateChat(f.state().revision, f.chatId, { ...settings, targetInputTokens: 500 });
    const calls = f.calls.length;
    f.setMode('refusal');
    const prepared = await f.idle(f.start());
    expect(prepared.status).toBe('failed');
    expect(f.calls).toHaveLength(calls + 1);
    expect(f.calls[calls].request.coverage.map(turn => turn.turnId)).toEqual(saved.turns.slice(4, 7).map(turn => turn.id));
    await f.resume();
    expect(f.state().context.selected).toEqual(saved.context.selected);
    expect(f.state().context.archivedTurnIds).toEqual(saved.context.archivedTurnIds);
    expect(f.state().context.summaries).toEqual(saved.context.summaries);
  });

  it('activates an exact saved batch after a generated batch before a later request fails', async () => {
    const f = fixture(15);
    expect((await f.idle(f.start('step'))).status).toBe('succeeded');
    const saved = f.state();
    const { id: _id, revision: _revision, ...preset } = saved.context.preset!;
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...preset, batchSize: 3 }, f.contextId);
    const retained = retainedAlternative(f, saved.context.summaries[0], { turns: saved.turns.slice(5, 8).map(sourceOf) });
    f.setNextModes(['normal', 'refusal']);
    const calls = f.calls.length;

    const job = await f.idle(f.start());
    expect(job).toMatchObject({ status: 'failed', generatedCount: 1, reusedCount: 2 });
    expect(f.calls.slice(calls).map(call => call.request.coverage.map(turn => turn.turnId))).toEqual(
      [[2, 5], [8, 11]].map(([start, end]) => saved.turns.slice(start, end).map(turn => turn.id)),
    );
    const checkpoint = f.state();
    const [firstStep, failedStep] = f.store.contexts.steps(job.id);
    expect(failedStep.before.selected).toEqual([
      ...firstStep.after!.selected, { id: retained.id, revision: retained.revision },
    ]);
    expect(checkpoint.context.selected).toEqual(failedStep.before.selected);
    expect(checkpoint.context.archivedTurnIds).toEqual(saved.turns.slice(0, 8).map(turn => turn.id));
    expect(checkpoint.context.summaries).toHaveLength(3);
    await f.resume();
    expect(f.state().context.selected).toEqual(checkpoint.context.selected);
    expect(f.calls).toHaveLength(calls + 2);
  });

  it('activates completed batches while a later manual edit remains inactive', async () => {
    const f = fixture(12);
    const initial = f.state();
    const correction = retainedAlternative(f, {
      id: randomUUID(), revision: 0, level: 1, approved: true, manual: true, createdAt: '2026-10-20T00:00:00Z',
      text: 'Mira left the key with her sister.', turns: initial.turns.slice(4, 6).map(sourceOf), children: [], prior: [],
    });
    f.setNextModes(['normal', 'normal', 'refusal']);
    f.holdNext(2);
    const id = f.start();
    await expect.poll(() => f.calls.length).toBe(2);
    const staged = f.store.contexts.steps(id)[0];
    expect(staged.status).toBe('saved');
    expect(f.state().context.selected).toEqual([staged.result]);
    expect(f.state().context.archivedTurnIds).toEqual(initial.turns.slice(0, 2).map(turn => turn.id));

    f.release();
    expect(await f.idle(id)).toMatchObject({ status: 'failed', generatedCount: 2, reusedCount: 1 });
    const active = f.state();
    expect(active.context.selected).toContainEqual(staged.result);
    expect(active.context.archivedTurnIds).toEqual(initial.turns.slice(0, 6).map(turn => turn.id));
    expect(active.context.selected).toContainEqual({ id: correction.id, revision: correction.revision });
    expect(f.calls).toHaveLength(3);
  });

  it.each([{ minTail: 6 }, { minTailTokens: 6_000 }])('restores verbatim turns after raising the minimum to %j and retains an earlier correction', async minimum => {
    const f = fixture(24);
    await f.idle(f.start());
    const child = f.state().context.summaries.find(node => node.level === 1 && node.turns[0].turnId === f.state().turns[4].id)!;
    const corrected = f.store.contexts.editSummary(f.chatId, f.state().revision, child, `${child.text} Author correction: her sister owns a duplicate key.`);
    f.setMode('unchanged');
    expect((await f.idle(f.start('repair'))).status).toBe('succeeded');
    expect(contextPlan(f.state()).stale).toEqual([]);
    const { id: presetId, revision: _, ...preset } = f.state().context.preset!;
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...preset, ...minimum, connectionId: null }, presetId);
    const current = f.state();
    f.store.updateChat(current.revision, f.chatId, { title: current.settings.title, targetInputTokens: 50_000, connectionId: current.settings.connectionId!, promptId: 'default', characterId: null, personaId: null, contextPresetId: f.contextId });
    const before = f.state(), calls = f.calls.length;
    expect(contextPlan(before).blockedMessage?.key).toBe('diagnostics.the_saved_cutoff_no_longer_leaves_the_configured');
    const job = await f.idle(f.start());
    expect(job).toMatchObject({ status: 'succeeded', stepCount: 0, generatedCount: 0 });
    const after = f.state();
    expect(after.context.summaries).toEqual(before.context.summaries);
    expect(after.context.summaries.some(node => refKey(node) === refKey(corrected))).toBe(true);
    expect(after.context.selected).toEqual([]);
    expect(after.context.archivedTurnIds).toEqual([]);
    expect(after.turns).toEqual(before.turns);
    expect(f.calls).toHaveLength(calls);
    await f.resume();
    expect(f.state().context.selected).toEqual(after.context.selected);
  });

  it('reuses an existing batch and generates only missing groups when the saved tree cannot fit', async () => {
    const f = fixture(); await f.idle(f.start('step'));
    const saved = f.state(), cached = saved.context.summaries[0], calls = f.calls.length;
    // A request-local run can save a summary while leaving the live selection untouched.
    f.store.sqlite.prepare("UPDATE context_states SET data = ? WHERE chat_id = ?")
      .run(JSON.stringify({ selected: [], archivedTurnIds: [] }), f.chatId);
    const id = f.start(); expect((await f.idle(id)).status).toBe('succeeded');
    const steps = f.store.contexts.steps(id), requests = f.calls.slice(calls);
    const selection = { selected: [{ id: cached.id, revision: cached.revision }], archivedTurnIds: cached.turns.map(turn => turn.turnId) };
    expect(steps[0].before).toEqual(selection);
    expect(steps).toHaveLength(requests.length);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every(call => JSON.stringify(call.request.coverage.map(source => source.turnId)) !== JSON.stringify(cached.turns.map(source => source.turnId)))).toBe(true);
    expect(f.store.contexts.job(id).generatedCount).toBe(requests.length);
    expect(f.store.contexts.job(id).reusedCount).toBeGreaterThanOrEqual(1);
    expect(f.state().context.summaries.filter(node => node.id === cached.id)).toEqual([cached]);
    expect(f.store.contexts.sourceRequest(f.chatId, cached)?.body).toEqual(f.calls[0].request.body);
    expect(contextPlan(f.state()).ready).toBe(true);
  });

  it('finishes manual preparation in a repeatable selection after generating newly needed memory', async () => {
    const f = fixture(); await f.idle(f.start());
    for (let i = 0; i < 6; i++) {
      const generation = f.store.begin(f.state().revision, randomUUID(), `New turn ${i}. ` + 'Mira explains a new story detail. '.repeat(30), f.chatId);
      f.store.finish(generation.id, 'succeeded', 'Leon considers the new detail. '.repeat(40));
    }
    const current = f.state();
    f.store.updateChat(current.revision, f.chatId, { title: current.settings.title, targetInputTokens: 1_600, connectionId: current.settings.connectionId!, promptId: 'default', characterId: null, personaId: null, contextPresetId: f.contextId });
    const calls = f.calls.length;
    expect((await f.idle(f.start())).status).toBe('succeeded');
    const prepared = f.state();
    expect(f.calls.length).toBeGreaterThan(calls);
    expect(prepared.context.jobs[0].finalRefresh).toBeUndefined();
    const assembled = assembleRequest(prepared.connection!, prepared.settings, prepared.turns, prepared.sources, prepared.context);
    expect(prepared.context.jobs[0].outcome?.inputTokens).toBe(assembled.budget.inputTokens);
    const callsAfter = f.calls.length;
    await f.idle(f.start());
    expect(f.state().context.selected).toEqual(prepared.context.selected);
    expect(f.state().context.archivedTurnIds).toEqual(prepared.context.archivedTurnIds);
    expect(f.calls).toHaveLength(callsAfter);
  });

  it('keeps a fitting selection without a summarization Connection and rolls back a failed job insert', async () => {
    const f = fixture(); await f.idle(f.start());
    const original = f.state(), { id, revision: _, ...config } = original.context.preset!;
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...config, connectionId: null }, id);
    const settings = { title: original.settings.title, targetInputTokens: 3_500, connectionId: original.settings.connectionId!, promptId: 'default', characterId: null, personaId: null, contextPresetId: f.contextId };
    f.store.updateChat(f.state().revision, f.chatId, settings);
    const before = f.state(), calls = f.calls.length;
    f.store.sqlite.exec("CREATE TRIGGER reject_prepare BEFORE INSERT ON context_jobs WHEN json_extract(NEW.data, '$.mode') = 'prepare' BEGIN SELECT RAISE(ABORT, 'synthetic preparation failure'); END;");
    expect(() => f.start()).toThrow('synthetic preparation failure'); expect(f.state()).toEqual(before);
    f.store.sqlite.exec('DROP TRIGGER reject_prepare');
    expect((await f.idle(f.start())).status).toBe('succeeded');
    expect(f.state().context.archivedTurnIds.length).toBeLessThan(before.context.archivedTurnIds.length);
    expect(f.state().context.summaries).toEqual(before.context.summaries);
    expect(f.calls).toHaveLength(calls);
  });

  it('remeasures a retained-floor block after raising the target and can prepare again under changed settings', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    const saved = f.state();
    const { id: _presetId, revision: _presetRevision, ...preset } = saved.context.preset!;
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...defaultContextPreset, ...preset, minTail: 6 }, f.contextId);
    const current = f.state();
    const selection = { title: current.settings.title, connectionId: current.settings.connectionId ?? null, promptId: current.settings.promptId ?? 'default', characterId: current.settings.characterId ?? null, personaId: current.settings.personaId ?? null, contextPresetId: f.contextId };
    const tail = current.turns.filter(turn => !current.context.archivedTurnIds.includes(turn.id));
    const required = assembleRequest(current.connection!, current.settings, tail, current.sources, undefined, { validateLimits: false }).budget.inputTokens;
    f.store.updateChat(current.revision, f.chatId, { ...selection, targetInputTokens: required + 1 });
    const targetWarning = 'Memory can’t make this chat fit. Raise the input target to continue.';
    expect(contextPlan(f.state()).blocked).toBe(targetWarning);
    expect((await f.idle(f.start())).error).toBe(targetWarning);
    const blocked = f.state(), calls = f.calls.length;
    f.store.updateChat(blocked.revision, f.chatId, { ...selection, targetInputTokens: contextPlan(blocked).inputTokens + 100 });
    expect(contextPlan(f.state()).ready).toBe(true);
    expect((await f.idle(f.start())).status).toBe('succeeded'); expect(f.calls).toHaveLength(calls);
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...defaultContextPreset, ...preset, minTail: 2 }, f.contextId);
    f.store.updateChat(f.state().revision, f.chatId, { ...selection, targetInputTokens: required + 1 });
    expect(contextPlan(f.state()).next?.level).toBe(1);
    expect((await f.idle(f.start('step'))).status).toBe('succeeded');
  });

  it('points to Connection settings when raising the input target cannot free more room', async () => {
    const f = fixture(8);
    await f.idle(f.start('step'));
    const saved = f.state();
    if (!saved.context.preset || !saved.connection) throw new Error('Expected a configured chat');
    const { id: _presetId, revision: _presetRevision, ...preset } = saved.context.preset;
    f.store.saveLibrary(f.store.libraryRevision(), 'contexts', { ...preset, minTail: 6 }, f.contextId);
    const tail = saved.turns.slice(saved.context.archivedTurnIds.length);
    const connection = saved.connection;
    const required = assembleRequest(connection, saved.settings, tail, saved.sources, undefined, { validateLimits: false }).budget.inputTokens;
    const limit = required + 1;
    f.store.saveLibrary(f.store.libraryRevision(), 'connections', { ...connection, contextWindow: limit + connection.maxOutputTokens }, f.connectionId);
    const warning = 'This chat exceeds the Connection’s input limit. Check the model’s context window in Connection settings.';
    const calls = f.calls.length;
    for (const targetInputTokens of [limit, 9_999_999]) {
      const current = f.state();
      f.store.updateChat(current.revision, f.chatId, { title: current.settings.title, targetInputTokens, connectionId: f.connectionId, promptId: 'default', characterId: null, personaId: null, contextPresetId: f.contextId });
      expect(contextPlan(f.state())).toMatchObject({ effectiveLimit: limit, blocked: warning, next: null });
      expect(await f.idle(f.start())).toMatchObject({ status: 'failed', error: warning });
      expect(f.state().context.selected).toEqual(saved.context.selected);
    }
    expect(f.calls).toHaveLength(calls);
  });

  it('clears all layers and review candidates while retaining turns, selected preset and immutable roleplay requests', async () => {
    // A short transcript can still reach promotion with a smaller input target.
    const f = fixture(16, 380);
    const { generationId } = f.coordinator.start(f.state().revision, randomUUID(), 'Leon waits.', f.chatId);
    // Saving the reply can start a separate preparation job before edits are allowed again.
    await expect.poll(() => f.coordinator.hasActiveWork(), { timeout: 5_000 }).toBe(false);
    expect(f.store.generation(generationId)?.status).toBe('succeeded');
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Mira kept the key.', f.chatId);
    expect((await f.idle(f.start('repair'))).status).toBe('awaiting_review');
    const saved = f.state();
    expect(saved.context.summaries.some(node => node.level > 1)).toBe(true);
    expect(saved.context.summaries.some(node => !node.approved)).toBe(true);
    expect(saved.generations[0].request?.body.model).toBe('story-model');
    f.store.contexts.clearMemory(f.chatId, saved.revision);
    const cleared = f.state();
    expect(cleared.context.selected).toEqual([]); expect(cleared.context.archivedTurnIds).toEqual([]);
    expect(cleared.context.summaries).toEqual([]); expect(cleared.context.jobs).toEqual([]);
    expect(f.store.sqlite.prepare('SELECT COUNT(*) as count FROM context_steps').get()).toEqual({ count: 0 });
    expect(cleared.turns).toEqual(saved.turns); expect(cleared.generations).toEqual(saved.generations);
    expect(cleared.settings.contextPresetId).toBe(f.contextId);
    await f.resume(); expect(f.state().context.summaries).toEqual([]);
  });

  it('rejects duplicate command identities used for a different operation', async () => {
    const f = fixture(); const requestId = randomUUID();
    const first = f.coordinator.context.start(f.chatId, f.state().revision, requestId, 'step');
    expect(f.coordinator.context.start(f.chatId, 0, requestId, 'step')).toEqual(first);
    expect(() => f.coordinator.context.start(f.chatId, f.state().revision, requestId, 'prepare')).toThrow('another memory command');
    await f.idle(first.jobId); expect(f.calls).toHaveLength(1);
  });


});

describe('targeted repair with review', () => {
  it('restores the whole suffix when deleting a summary between two archived-deletion reviews', async () => {
    const f = fixture(8, 100);
    for (let i = 0; i < 3; i++) expect(await f.idle(f.start('step'))).toMatchObject({ status: 'succeeded' });
    const before = f.state();
    const [one, two, three, four, five, six] = before.turns;
    expect(before.context.selected).toHaveLength(3);
    for (const turn of [three, one]) f.store.deleteTurn(f.state().revision, turn.id, f.chatId);

    const repair = f.start('repair');
    expect((await f.idle(repair)).status).toBe('awaiting_review');
    f.coordinator.context.repairAction(repair, f.state().revision, randomUUID(), 'approve');
    expect(await f.idle(repair)).toMatchObject({ status: 'awaiting_review', reviewedCount: 1 });
    f.coordinator.context.repairAction(repair, f.state().revision, randomUUID(), 'close');
    const result = f.store.contexts.deleteSummary(f.chatId, f.state().revision, before.context.selected[2]);
    expect(result.restoredTurnIds).toEqual([five.id, six.id]);
    validateContent(f.store.sqlite);

    const resumed = f.start('repair');
    expect((await f.idle(resumed)).status).toBe('awaiting_review');
    f.coordinator.context.repairAction(resumed, f.state().revision, randomUUID(), 'approve');
    expect((await f.idle(resumed)).status).toBe('succeeded');
    const calls = f.calls.length;
    await f.resume();
    expect(f.calls).toHaveLength(calls);
    const after = f.state();
    expect(after.context.archivedTurnIds).toEqual([two.id, four.id]);
    expect(selectedContext(after.turns, after.context).verbatim).toEqual(before.turns.slice(4));
    expect(repairQueue(after.turns, after.context)).toEqual([]);
    validateContent(f.store.sqlite);
  });

  it('repairs retained summaries after a greeting edit and reuses them without rebuilding', async () => {
    const f = fixture(8, 50_000, false, 'Leon greets Mira and accepts the brass key. ' + 'The room remains quiet. '.repeat(15));
    const setMode = (memoryMode: 'maximum' | 'target') => {
      const { revision, settings } = f.state();
      f.store.updateChat(revision, f.chatId, { title: settings.title, targetInputTokens: settings.targetInputTokens, memoryMode,
        connectionId: f.connectionId, contextPresetId: f.contextId, promptId: 'default', characterId: null, personaId: null });
    };
    setMode('maximum');
    expect(await f.idle(f.start())).toMatchObject({ status: 'succeeded', generatedCount: 4 });
    const prepared = f.state();
    setMode('target');
    expect(await f.idle(f.start())).toMatchObject({ status: 'succeeded', stepCount: 0 });
    setMode('maximum');
    f.store.editPart(f.state().revision, prepared.turns[0].id, 'assistant', 'Leon greets Mira but refuses the key.', f.chatId);
    const before = f.state();
    expect(before.context.selected).toEqual([]);
    expect(before.context.archivedTurnIds).toEqual([]);
    expect(contextPlan(before)).toMatchObject({ stale: [], blocked: null, repairCount: 4 });

    const firstJob = f.start('repair');
    expect((await f.idle(firstJob)).status).toBe('awaiting_review');
    const firstStep = f.store.contexts.steps(firstJob)[0];
    expect(firstStep.operation).toMatchObject({ level: 1, repair: { id: prepared.context.summaries[0].id, revision: 0 } });
    expect(f.store.contexts.details(firstJob).repair?.currentSources).toContain('Leon greets Mira but refuses the key.');
    f.coordinator.context.repairAction(firstJob, f.state().revision, randomUUID(), 'approve');
    expect((await f.idle(firstJob)).status).toBe('awaiting_review');
    f.coordinator.context.repairAction(firstJob, f.state().revision, randomUUID(), 'close');
    expect(f.state().context.summaries.filter(node => !node.approved)).toEqual([]);
    const calls = f.calls.length;
    await f.resume();
    expect(f.calls).toHaveLength(calls);
    expect(contextPlan(f.state()).repairCount).toBe(3);

    const resumed = f.start('repair');
    for (const remaining of [3, 2, 1]) {
      expect((await f.idle(resumed)).status).toBe('awaiting_review');
      const details = f.store.contexts.details(resumed);
      expect(details.repair?.remaining).toBe(remaining);
      expect(details.steps.at(-1)!.operation.repair?.id).not.toBe(firstStep.operation.repair!.id);
      f.coordinator.context.repairAction(resumed, f.state().revision, randomUUID(), 'approve');
    }
    expect(await f.idle(resumed)).toMatchObject({ status: 'succeeded', reviewedCount: 3 });
    expect(f.calls).toHaveLength(calls + 3);
    const repaired = f.state();
    expect(repaired.context.selected).toEqual([]);
    expect(repaired.context.archivedTurnIds).toEqual([]);
    expect(repaired.turns).toEqual(before.turns);
    expect(repaired.context.summaries.filter(node => node.revision === 0)).toEqual(prepared.context.summaries);
    const replacements = repaired.context.summaries.filter(node => node.revision === 1);
    expect(replacements).toHaveLength(4);
    expect(replacements.every(node => node.approved && node.basedOn?.id === node.id)).toBe(true);
    const parent = replacements.find(node => node.level === 2)!;
    expect(parent.children).toEqual(prepared.context.summaries.find(node => node.id === parent.id)!.children.map(child => ({ ...child, revision: 1 })));
    expect(contextPlan(repaired).repairCount).toBe(0);
    expect(() => validateContent(f.store.sqlite)).not.toThrow();

    expect(await f.idle(f.start())).toMatchObject({ status: 'succeeded', generatedCount: 0, reusedCount: 4 });
    expect(f.calls).toHaveLength(calls + 3);
    expect(f.state().context.selected).toEqual(prepared.context.selected.map(ref => ({ ...ref, revision: 1 })));
  });

  it('checks every direct consumer of changed A even when another consumer returns unchanged, and reuses only unchanged input paths', async () => {
    const f = fixture(48); await f.idle(f.start());
    const before = f.state();
    const a = before.context.summaries.find(node => node.level === 1)!;
    f.store.contexts.editSummary(f.chatId, before.revision, a, a.text + ' An incidental word.');
    const queued = repairQueue(f.state().turns, f.state().context);
    const consumers = queued.filter(operation => {
      const node = f.state().context.summaries.find(node => refKey(node) === refKey(operation.repair!))!;
      return [...node.children, ...node.prior].some(ref => ref.id === a.id);
    }).map(operation => operation.repair!.id);
    expect(consumers.length).toBeGreaterThan(1);
    expect(queued.length).toBeGreaterThan(consumers.length);
    f.setMode('unchanged');
    const calls = f.calls.length, id = f.start('repair');
    expect((await f.idle(id)).status).toBe('succeeded');
    const steps = f.store.contexts.steps(id);
    expect(steps.filter(step => step.request).map(step => step.operation.repair!.id).sort()).toEqual(consumers.sort());
    expect(f.calls.length - calls).toBe(consumers.length);
    expect(steps.filter(step => step.repairOutcome === 'model_unchanged')).toHaveLength(consumers.length);
    expect(steps.filter(step => step.repairOutcome === 'inputs_unchanged')).toHaveLength(queued.length - consumers.length);
    expect(f.store.contexts.job(id)).toMatchObject({ unchangedCount: consumers.length, revalidatedCount: queued.length - consumers.length });
    expect(f.store.contexts.job(id).reviewedCount ?? 0).toBe(0);
    expect(f.state().context.summaries.some(node => !node.approved)).toBe(false);
    expect(contextPlan(f.state()).stale).toEqual([]);
    expect(f.state().context.archivedTurnIds).toEqual(before.context.archivedTurnIds);
    expect(f.state().context.selected.map(ref => ref.id)).toEqual(before.context.selected.map(ref => ref.id));
    await f.resume();
    expect(contextPlan(f.state()).stale).toEqual([]);
    expect(f.store.contexts.steps(id)).toEqual(steps);
  });

  it('uses the separate repair prompt, includes only actual accumulated changes, and keeps a new baseline for later repairs', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    const initial = f.state(), source = initial.turns[0];
    const { id: presetId, revision: _, ...preset } = initial.context.preset!;
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...preset, repairPrompt: 'Only repair the changed detail at level {{level}}. Keep every other word exactly.' }, presetId);
    f.store.editPart(f.state().revision, source.id, 'user', 'First change.', f.chatId);
    f.store.editPart(f.state().revision, source.id, 'user', 'Mira quietly kept the key.', f.chatId);
    f.setMode('near');
    const id = f.start('repair');
    expect((await f.idle(id)).status).toBe('awaiting_review');
    const request = f.store.contexts.steps(id)[0].request!;
    expect(request.body.messages).toHaveLength(2);
    expect(request.body.messages[0].content).toBe('Only repair the changed detail at level 1. Keep every other word exactly.');
    const payload = JSON.parse(request.body.messages[1].content);
    expect(payload.changes).toEqual([expect.objectContaining({ kind: 'user', id: source.id, before: source.user.text, after: 'Mira quietly kept the key.', beforeRevision: 0, afterRevision: 2 })]);
    expect(payload.sources).toBeUndefined();
    expect(payload.previous_summary).toBe(initial.context.summaries[0].text);
    expect(request.summarySources?.[0]).toMatchObject({ turnId: source.id, user: 'Mira quietly kept the key.' });
    expect(JSON.stringify(request.body)).not.toContain('summarySources');
    f.store.contexts.review(id, f.state().revision, true);
    f.store.editPart(f.state().revision, source.id, 'user', 'Mira quietly kept the silver key.', f.chatId);
    f.setMode('unchanged');
    const next = f.start('repair');
    expect((await f.idle(next)).status).toBe('succeeded');
    const change = JSON.parse(f.store.contexts.steps(next)[0].request!.body.messages[1].content).changes[0];
    expect(change).toMatchObject({ before: 'Mira quietly kept the key.', after: 'Mira quietly kept the silver key.', beforeRevision: 2, afterRevision: 3 });
    expect(f.store.contexts.job(next).unchangedCount).toBe(1);
    expect(f.state().context.summaries.filter(node => node.approved).at(-1)!.text).toBe(initial.context.summaries[0].text + '!');
  });

  it('revalidates reverted source text without a model or summarization Connection', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    const source = f.state().turns[0], before = f.state().context.summaries[0];
    f.store.editPart(f.state().revision, source.id, 'user', source.user.text + ' Temporary word.', f.chatId);
    f.store.editPart(f.state().revision, source.id, 'user', source.user.text, f.chatId);
    const { id, revision: _, ...preset } = f.state().context.preset!;
    f.store.saveLibrary(f.store.libraries().revision, 'contexts', { ...preset, connectionId: null }, id);
    const calls = f.calls.length, job = f.start('repair');
    expect((await f.idle(job)).status).toBe('succeeded');
    expect(f.calls).toHaveLength(calls);
    expect(f.store.contexts.job(job).revalidatedCount).toBe(1);
    const step = f.store.contexts.steps(job)[0];
    expect(step).toMatchObject({ request: null, repairOutcome: 'inputs_unchanged', status: 'saved' });
    const node = f.state().context.summaries.find(node => refKey(node) === refKey(step.result!))!;
    expect(node.text).toBe(before.text); expect(node.turns[0].userRevision).toBe(2);
    expect(f.store.contexts.sourceRequest(f.chatId, node)?.body).toEqual(f.store.contexts.sourceRequest(f.chatId, before)?.body);
    expect(contextPlan(f.state()).stale).toEqual([]);
  });

  it('does not auto-accept identical text when source coverage changed or the old text baseline is unavailable', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    f.store.deleteTurn(f.state().revision, f.state().turns[0].id, f.chatId);
    f.setMode('unchanged');
    let job = f.start('repair');
    expect((await f.idle(job)).status).toBe('awaiting_review');
    expect(f.store.contexts.steps(job)[0].repairOutcome).toBeUndefined();
    f.store.contexts.review(job, f.state().revision, true);
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Another correction.', f.chatId);
    // An older database may lack usable saved source text. This must require review.
    f.store.sqlite.prepare("UPDATE context_steps SET data = json_set(data, '$.request', null)").run();
    job = f.start('repair');
    expect((await f.idle(job)).status).toBe('awaiting_review');
    expect(f.store.contexts.steps(job)[0].repairOutcome).toBeUndefined();
    expect(f.store.contexts.job(job).unchangedCount ?? 0).toBe(0);
  });

  it.each(['model', 'local'] as const)('rolls back automatic %s repair on a persistence failure without retrying', async route => {
    const f = fixture(8); await f.idle(f.start('step'));
    const source = f.state().turns[0];
    f.store.editPart(f.state().revision, source.id, 'user', source.user.text + ' An irrelevant word.', f.chatId);
    if (route === 'local') f.store.editPart(f.state().revision, source.id, 'user', source.user.text, f.chatId);
    const before = f.state(), calls = f.calls.length;
    f.setMode('unchanged');
    f.store.sqlite.exec("CREATE TRIGGER reject_auto_repair BEFORE UPDATE ON context_states BEGIN SELECT RAISE(ABORT, 'synthetic repair persistence failure'); END;");
    const id = f.start('repair');
    expect((await f.idle(id)).status).toBe('failed');
    expect(f.state().context.selected).toEqual(before.context.selected);
    expect(f.state().context.summaries).toEqual(before.context.summaries);
    expect(contextPlan(f.state()).stale.length).toBeGreaterThan(0);
    expect(f.calls.length - calls).toBe(route === 'model' ? 1 : 0);
    f.store.sqlite.exec('DROP TRIGGER reject_auto_repair');
    expect((await f.idle(f.start('repair'))).status).toBe('succeeded');
  });

  it('fails an oversized complete repair change bundle without omitting inputs or calling the model', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    const summaryId = f.state().context.preset!.connectionId!;
    const { id, revision: _, hasApiKey: __, ...connection } = f.store.libraries().connections.find(connection => connection.id === summaryId)!;
    f.store.saveLibrary(f.store.libraries().revision, 'connections', { ...connection, contextWindow: 1_100 }, id);
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Mira kept the key.', f.chatId);
    const before = f.state(), calls = f.calls.length, job = f.start('repair');
    expect((await f.idle(job)).error).toContain('complete input changes');
    expect(f.calls).toHaveLength(calls);
    expect(f.state().context.summaries).toEqual(before.context.summaries);
    expect(f.store.contexts.steps(job)).toEqual([]);
  });

  it('approves and continues one durable queue, using corrected children and idempotent commands', async () => {
    const f = fixture(24); await f.idle(f.start());
    const child = f.state().context.summaries.find(node => node.level === 1)!;
    f.store.contexts.editSummary(f.chatId, f.state().revision, child, 'Mira retained her key. Her sister holds a duplicate.');
    const queue = repairQueue(f.state().turns, f.state().context);
    expect(queue.length).toBeGreaterThan(1);
    expect(new Set(queue.map(operation => refKey(operation.repair!))).size).toBe(queue.length);
    const id = f.start('repair'); await f.idle(id);
    let count = 0;
    while (f.store.contexts.job(id).status === 'awaiting_review' && count < 100) {
      const details = f.store.contexts.details(id);
      expect(details.repair!.remaining).toBeGreaterThan(0);
      expect(details.repair!.previousSources).not.toBeNull();
      const revision = f.state().revision, requestId = randomUUID();
      const text = count === 0 ? 'Mira kept the key. Her sister has a duplicate. Reviewed continuity detail.' : undefined;
      f.coordinator.context.repairAction(id, revision, requestId, 'approve', text);
      const calls = f.calls.length;
      f.coordinator.context.repairAction(id, revision, requestId, 'approve', text);
      expect(f.calls.length).toBe(calls);
      expect(() => f.coordinator.context.repairAction(id, revision, requestId, 'regenerate')).toThrow('another repair command');
      await f.idle(id); count++;
    }
    expect(count).toBe(queue.length);
    expect(f.store.contexts.job(id)).toMatchObject({ status: 'succeeded', reviewedCount: count });
    expect(contextPlan(f.state()).stale).toEqual([]);
    expect(f.calls.some(call => JSON.stringify(call.request.body.messages).includes('Reviewed continuity detail'))).toBe(true);
    expect(f.state().context.summaries.filter(node => !node.approved)).toEqual([]);
  });

  it('keeps a candidate after failed regeneration, replaces it only on success, and discards it on Close', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Mira kept her key.', f.chatId);
    const id = f.start('repair'); await f.idle(id);
    const candidate = f.state().context.summaries.find(node => !node.approved)!;
    const selection = f.state().context.selected;
    f.setMode('placeholder');
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'regenerate'); await f.idle(id);
    expect(f.store.contexts.job(id)).toMatchObject({ status: 'awaiting_review' });
    expect(f.store.contexts.job(id).error).toBeTruthy();
    expect(f.state().context.summaries.find(node => refKey(node) === refKey(candidate))).toEqual(candidate);
    await f.resume();
    expect(f.store.contexts.job(id).status).toBe('awaiting_review');
    f.setMode('normal');
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'regenerate'); await f.idle(id);
    expect(f.store.contexts.steps(id).filter(step => step.status === 'candidate')).toHaveLength(1);
    expect(f.store.contexts.steps(id).filter(step => step.status === 'discarded')).toHaveLength(1);
    expect(f.state().context.summaries.filter(node => !node.approved)).toHaveLength(1);
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'close');
    expect(f.store.contexts.job(id).status).toBe('cancelled');
    expect(f.state().context.summaries.filter(node => !node.approved)).toEqual([]);
    expect(f.state().context.selected).toEqual(selection);
    const discarded = f.store.contexts.steps(id).filter(step => step.status === 'discarded');
    expect(discarded).toHaveLength(2);
    const requests = f.store.requestHistory(f.chatId, { page: 1, limit: 10 }).items;
    for (const step of discarded) {
      expect(requests.find(request => request.requestId === step.id)).toMatchObject({ status: 'succeeded', error: null });
    }
    const calls = f.calls.length;
    const reopened = f.start('repair'); await f.idle(reopened);
    expect(f.calls.length).toBe(calls + 1);
    expect(f.store.contexts.steps(reopened)[0].operation.repair).toEqual({ id: candidate.id, revision: candidate.revision - 1 });
  });

  it('retains an approval when the next generation fails, and closing prevents a late result from saving', async () => {
    const f = fixture(24); await f.idle(f.start());
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Mira kept her key.', f.chatId);
    const id = f.start('repair'); await f.idle(id);
    f.setMode('placeholder');
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'approve', 'Approved and saved correction.'); await f.idle(id);
    expect(f.store.contexts.job(id)).toMatchObject({ status: 'failed', reviewedCount: 1 });
    expect(f.state().context.summaries.some(node => node.approved && node.text === 'Approved and saved correction.')).toBe(true);
    f.setMode('normal'); f.holdNext();
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'regenerate');
    expect(f.store.contexts.job(id).status).toBe('running');
    await expect.poll(() => f.coordinator.context.progress(id)).toEqual({ status: 'running', phase: 'connecting' });
    const saved = f.state().context.summaries;
    const requestId = randomUUID(), revision = f.state().revision;
    f.coordinator.context.repairAction(id, revision, requestId, 'close');
    f.coordinator.context.repairAction(id, revision, requestId, 'close');
    f.release(); await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.store.contexts.job(id)).toMatchObject({ status: 'cancelled', reviewedCount: 1 });
    expect(f.coordinator.context.progress(id)).toEqual({ status: 'cancelled' });
    expect(f.state().context.summaries).toEqual(saved);
    expect(f.state().context.jobs.some(job => job.status === 'running')).toBe(false);
  });

  it('cannot approve an old candidate after source changes and a failed regeneration', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'First correction.', f.chatId);
    const id = f.start('repair'); await f.idle(id);
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Second correction.', f.chatId);
    expect(() => f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'approve')).toThrow('changed');
    f.setMode('placeholder');
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'regenerate'); await f.idle(id);
    expect(f.store.contexts.job(id).status).toBe('failed');
    expect(f.state().context.summaries.filter(node => !node.approved)).toEqual([]);
    expect(() => f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'approve')).toThrow('no longer awaits review');
  });

  it('does not disturb another review when closing or restarting an older failed repair', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Mira kept her key.', f.chatId);
    f.setMode('placeholder');
    const older = f.start('repair'); await f.idle(older);
    f.setMode('normal');
    const current = f.start('repair'); await f.idle(current);
    expect(() => f.coordinator.context.repairAction(older, f.state().revision, randomUUID(), 'regenerate')).toThrow('Another repair');
    const saved = f.state();
    f.coordinator.context.repairAction(older, 0, randomUUID(), 'close');
    expect(f.state().revision).toBe(saved.revision);
    expect(f.state().context.summaries).toEqual(saved.context.summaries);
    expect(f.store.contexts.job(current).status).toBe('awaiting_review');
    f.coordinator.context.repairAction(current, f.state().revision, randomUUID(), 'approve'); await f.idle(current);
    expect(f.store.contexts.job(current).status).toBe('succeeded');
  });

  it('recovers a candidate after interrupted regeneration without orphaning it', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Mira kept her key.', f.chatId);
    const id = f.start('repair'); await f.idle(id);
    const candidate = f.state().context.summaries.find(node => !node.approved)!;
    f.holdNext();
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'regenerate');
    await expect.poll(() => f.coordinator.context.progress(id)).toMatchObject({ phase: 'connecting' });
    // Persist the same interruption transition used on restart before releasing the late stream.
    f.store.contexts.finish(id, 'interrupted', 'Synthetic server interruption.');
    f.release(); await new Promise(resolve => setTimeout(resolve, 20));
    await f.resume();
    expect(f.store.contexts.job(id).status).toBe('awaiting_review');
    expect(f.state().context.summaries.find(node => refKey(node) === refKey(candidate))).toEqual(candidate);
    expect(() => f.start('repair')).toThrow('existing repair candidate');
    f.coordinator.context.repairAction(id, f.state().revision, randomUUID(), 'close');
    expect(f.state().context.summaries.filter(node => !node.approved)).toEqual([]);
  });

  it('repairs changed children before parents, preserves manual corrections, and pauses continuation until review', async () => {
    const f = fixture(24); await f.idle(f.start());
    const original = f.state().context.selected;
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Mira kept the key instead of giving it away.', f.chatId);
    expect(contextPlan(f.state()).stale.length).toBeGreaterThan(0);
    let reviewed = 0, corrected = false;
    while (contextPlan(f.state()).stale.length && reviewed < 100) {
      const before = f.state().context.selected, id = f.start('repair');
      expect((await f.idle(id)).status).toBe('awaiting_review');
      expect(f.state().context.selected).toEqual(before);
      const candidate = f.store.contexts.steps(id).at(-1)!;
      const node = f.state().context.summaries.find(node => candidate.result && refKey(node) === refKey(candidate.result))!;
      expect(node.approved).toBe(false);
      const override = !corrected ? 'Mira kept her brass key. Leon never received it. Author correction: her sister owns a duplicate.' : undefined;
      f.store.contexts.review(id, f.state().revision, true, override);
      if (override) corrected = true;
      reviewed++;
    }
    expect(reviewed).toBeGreaterThan(1); expect(reviewed).toBeLessThan(100);
    expect(contextPlan(f.state()).stale).toEqual([]);
    expect(f.state().context.selected).not.toEqual(original);
    expect(f.state().context.summaries.some(node => node.approved && node.manual && node.text.includes('her sister'))).toBe(true);
    expect(f.calls.some(call => JSON.stringify(call.request.body.messages).includes('her sister'))).toBe(true);
    expect(f.state().context.summaries.some(node => refKey(node) === refKey(original[0]))).toBe(true);
  });

  it('rejects approval after another edit, and allows discarding the obsolete candidate', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Changed handoff.', f.chatId);
    const before = f.state().context.selected, id = f.start('repair'); await f.idle(id);
    await f.resume(); expect(f.store.contexts.job(id).status).toBe('awaiting_review');
    f.store.editPart(f.state().revision, f.state().turns.at(-1)!.id, 'user', 'Another edit.', f.chatId);
    expect(() => f.store.contexts.review(id, f.state().revision, true)).toThrow('changed');
    expect(f.state().context.selected).toEqual(before);
    f.store.contexts.review(id, f.state().revision, false);
    expect(f.store.contexts.job(id).status).toBe('cancelled');
  });

  it('lets a manual child correction invalidate parents and uses that corrected version in repair', async () => {
    const f = fixture(24); await f.idle(f.start());
    const selected = new Set(f.state().context.selected.map(refKey));
    const child = f.state().context.summaries.find(node => node.level === 1 && !selected.has(refKey(node)))!;
    expect(child).toBeDefined();
    const original = f.state().context.selected;
    const ref = f.store.contexts.editSummary(f.chatId, f.state().revision, child, 'Mira retained her key. Author note: her sister holds a duplicate.');
    expect(f.state().context.selected).toEqual(original);
    expect(contextPlan(f.state()).stale.length).toBeGreaterThan(0);
    expect(f.store.contexts.sourceRequest(f.chatId, ref)).not.toBeNull();
    let jobId = f.start('repair'); await f.idle(jobId);
    let step = f.store.contexts.steps(jobId)[0];
    expect(JSON.stringify(step.request?.body.messages)).toContain('her sister');
    let repairs = 0;
    while (step.operation.level === 1 && repairs++ < 100) {
      f.store.contexts.review(jobId, f.state().revision, true);
      jobId = f.start('repair'); await f.idle(jobId); step = f.store.contexts.steps(jobId)[0];
    }
    expect(step.operation.level).toBeGreaterThan(1);
    expect(step.request?.body.messages.at(-1)?.content).toContain('her sister');
    expect(f.state().context.summaries.some(node => refKey(node) === refKey(child) && node.text === child.text)).toBe(true);
    expect(() => f.store.contexts.editSummary(f.chatId, f.state().revision, child, 'Overwriting an old revision.')).toThrow('current approved');
  });

  it('shows the earlier memory supplied when reconstructing a refused summary', async () => {
    const f = fixture(24); await f.idle(f.start());
    const node = legacyRefusal(f, f.state().context.summaries.find(node => node.level === 1 && node.prior.length > 0)!);
    f.store.contexts.resolveRefusals(f.chatId, f.state().revision, summaryRefusalFilterVersion, [node], 'regenerate');
    const id = f.start('repair'); await f.idle(id);
    const details = f.store.contexts.details(id);
    const input = JSON.parse(details.steps[0].request!.body.messages.at(-1)!.content);
    expect(input.earlier_memory.length).toBeGreaterThan(0);
    for (const prior of input.earlier_memory) expect(details.repair?.currentPrior).toContain(prior.text);
    expect(details.repair?.previousPrior).toBe(details.repair?.currentPrior);
  });

  it('revalidates a display-image edit locally but sends a later prose edit to the model', async () => {
    const f = fixture(8);
    const turn = f.state().turns[0];
    const edit = (text: string) => f.store.editPart(f.state().revision, turn.id, 'user', text, f.chatId);
    edit(turn.user.text + '\n\n![scene](one.png)');
    await f.idle(f.start('step'));
    const calls = f.calls.length;
    edit(turn.user.text + '\n\n![scene](two.png)');
    expect(await f.idle(f.start('repair'))).toMatchObject({ status: 'succeeded', revalidatedCount: 1 });
    expect(f.calls).toHaveLength(calls);
    edit('Mira keeps the key.\n\n![scene](three.png)');
    const id = f.start('repair'); await f.idle(id);
    const changes = JSON.parse(f.store.contexts.steps(id)[0].request!.body.messages.at(-1)!.content).changes;
    expect(changes).toEqual([expect.objectContaining({ before: turn.user.text, after: 'Mira keeps the key.' })]);
    expect(f.calls).toHaveLength(calls + 1);
  });

  it('revalidates child and earlier-memory consumers locally after adding a display image to a summary', async () => {
    const f = fixture(24); await f.idle(f.start());
    const source = f.state().context.summaries.find(node => node.level === 1)!;
    f.store.contexts.editSummary(f.chatId, f.state().revision, source, source.text + '\n\n![scene](tower.png)');
    const queued = repairQueue(f.state().turns, f.state().context);
    expect(queued.some(operation => operation.level === 1)).toBe(true);
    expect(queued.some(operation => operation.level > 1)).toBe(true);
    const calls = f.calls.length;
    expect(await f.idle(f.start('repair'))).toMatchObject({ status: 'succeeded', revalidatedCount: queued.length });
    expect(f.calls).toHaveLength(calls);
    expect(repairQueue(f.state().turns, f.state().context)).toEqual([]);
  });

  it('reviews deleted source coverage without calling the model for an empty batch', async () => {
    const f = fixture(8); await f.idle(f.start('step'));
    const replacement = 'Mira hides the key behind the painting.';
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', replacement, f.chatId);
    const first = f.start('repair'); await f.idle(first);
    f.store.contexts.review(first, f.state().revision, true);
    for (const id of [...f.state().context.archivedTurnIds]) f.store.deleteTurn(f.state().revision, id, f.chatId);
    const calls = f.calls.length, id = f.start('repair'); await f.idle(id);
    expect(f.calls).toHaveLength(calls);
    expect(f.store.contexts.details(id).repair?.previousSources).toContain(replacement);
    f.store.contexts.review(id, f.state().revision, true);
    expect(f.state().context.selected).toEqual([]); expect(f.state().context.archivedTurnIds).toEqual([]);
  });
});


describe('opt-in summary request retries', () => {
  it('finishes over 100 model attempts in one preparation, including a retry on attempt 101', async () => {
    const batches = 101;
    const f = fixture((batches + 2) * 2 + 2);
    f.setMode('uniform');
    f.setNextModes([...Array<'uniform'>(99).fill('uniform'), 'refusal', 'uniform']);
    const before = f.state();
    const summaries = Array.from({ length: batches }, (_, index): SummaryNode => ({
      id: randomUUID(), revision: 0, level: 1, approved: true, manual: false, createdAt: '2026-10-20T00:00:00Z',
      text: uniformSummary, turns: before.turns.slice(index * 2, index * 2 + 2).map(sourceOf), children: [], prior: [],
    }));
    const archivedTurnIds = summaries.flatMap(node => node.turns.map(turn => turn.turnId));
    const anticipated = { ...before.context, summaries, archivedTurnIds, selected: summaries };
    const input = assembleRequest(before.connection!, before.settings, before.turns, before.sources, anticipated, { validateLimits: false }).budget.inputTokens;
    f.store.updateChat(before.revision, f.chatId, { ...before.settings, connectionId: before.settings.connectionId ?? null, promptId: before.settings.promptId ?? 'default', characterId: null, personaId: null, targetInputTokens: input });
    const job = await f.idle(f.start('prepare', { maxRetries: 1 }), 20_000);
    expect(job).toMatchObject({ status: 'succeeded', stepCount: batches + 1, reusedCount: 0, generatedCount: batches,
      working: { inputTokens: input, operation: null } });
    const steps = f.store.contexts.steps(job.id);
    expect(steps).toHaveLength(batches + 1);
    expect(steps[99].status).toBe('failed');
    expect(steps[100].operation).toEqual(steps[99].operation);
    expect(steps.at(-1)?.after?.archivedTurnIds).toEqual(archivedTurnIds);
    expect(f.state().context.archivedTurnIds).toEqual(archivedTurnIds);
    expect(f.state().context.summaries).toHaveLength(batches);
    expect(f.calls).toHaveLength(batches + 1);
  }, 22_000);

  it('replays a long saved history without making paid requests or rewriting an unchanged selection', async () => {
    const batches = 500;
    const f = fixture(batches * 2 + 2);
    const before = f.state();
    const prototype: SummaryNode = {
      id: randomUUID(), revision: 0, level: 1, approved: true, manual: false, createdAt: '2026-10-20T00:00:00Z',
      text: uniformSummary, turns: [], children: [], prior: [],
    };
    const summaries = Array.from({ length: batches }, (_, index) => retainedAlternative(f, prototype, {
      turns: before.turns.slice(index * 2, index * 2 + 2).map(sourceOf),
      text: index % 2 ? 'Mira kept the key!  \n' : 'Leon wrote: «Keep it.»',
    }));
    const archivedTurnIds = before.turns.slice(0, batches * 2).map(turn => turn.id);
    const selected = summaries.map(({ id, revision }) => ({ id, revision }));
    const anticipated = { ...before.context, summaries, archivedTurnIds, selected };
    const input = assembleRequest(before.connection!, before.settings, before.turns, before.sources, anticipated, { validateLimits: false }).budget.inputTokens;
    f.store.updateChat(before.revision, f.chatId, { ...before.settings, connectionId: before.settings.connectionId ?? null, promptId: before.settings.promptId ?? 'default', characterId: null, personaId: null, targetInputTokens: input });
    const job = await f.idle(f.start());
    expect(job).toMatchObject({ status: 'succeeded', generatedCount: 0, reusedCount: batches, stepCount: 0, outcome: { inputTokens: input } });
    const saved = f.state().context;
    expect(saved).toMatchObject({ selected, archivedTurnIds });
    const repeated = await f.idle(f.start());
    expect(repeated).toMatchObject({ status: 'succeeded', reusedCount: batches, stepCount: 0, outcome: job.outcome });
    expect(f.store.contexts.steps(repeated.id)).toEqual([]);
    expect(f.state().context.revision).toBe(saved.revision);
    expect(f.state().context.summaries).toEqual(saved.summaries);
    expect(f.calls).toEqual([]);
  });

  it('limits retries per request and retains every failed attempt without changing coverage', async () => {
    const f = fixture(8); f.setMode('refusal');
    const before = f.state();
    const id = f.start('prepare', { maxRetries: 2 });
    expect((await f.idle(id)).status).toBe('failed');
    expect(f.calls).toHaveLength(3);
    expect(f.state().context.selected).toEqual(before.context.selected);
    expect(f.state().context.archivedTurnIds).toEqual([]);
    expect(f.state().context.summaries).toEqual([]);
    const steps = f.store.contexts.steps(id);
    expect(steps).toHaveLength(3);
    expect(steps.every(step => step.status === 'failed' && step.error?.includes('refused'))).toBe(true);
    const attempts = f.store.requestHistory(f.chatId, { page: 1, limit: 3 }).items;
    expect(attempts.map(item => item.attemptNumber)).toEqual([3, 2, undefined]);
    expect(attempts.every(item => item.summaryRange?.first === 1 && item.summaryRange.last === 2)).toBe(true);
    const copy = { name: 'Another ending', revision: f.state().revision, requestId: randomUUID() };
    const source = f.store.forkSource(f.chatId, copy);
    const branch = f.store.commitBranch(f.chatId, copy, source, source.snapshot.context);
    const duplicated = f.store.requestHistory(branch, { page: 1, limit: 3 }).items;
    expect(duplicated.map(item => item.attemptNumber)).toEqual([3, 2, undefined]);
    expect(duplicated.map(item => item.summaryRange)).toEqual(attempts.map(item => item.summaryRange));
    expect(steps.map(step => step.request)).toEqual([steps[0].request, steps[0].request, steps[0].request]);
    expect(JSON.stringify(steps)).not.toContain('summary-secret');
  });

  it.each([true, false])('handles Russian refusal with retry enabled = %s', async retry => {
    const f = fixture(8);
    f.setNextModes(['russian-refusal', 'uniform']);
    const id = f.start('step', retry ? { maxRetries: 1 } : undefined);
    expect((await f.idle(id)).status).toBe(retry ? 'succeeded' : 'failed');
    const steps = f.store.contexts.steps(id);
    expect(steps.map(step => step.status)).toEqual(retry ? ['failed', 'saved'] : ['failed']);
    expect(steps[0]).toMatchObject({ errorMessage: { key: 'summary_rejection.refused_summary' }, result: null });
    expect(f.state().context.summaries.map(summary => summary.text)).toEqual(retry ? [uniformSummary] : []);
    expect(f.state().context.archivedTurnIds).toEqual(retry ? f.state().turns.slice(0, 2).map(turn => turn.id) : []);
    expect(f.calls).toHaveLength(retry ? 2 : 1);
    if (retry) expect(f.calls[1].request).toEqual(f.calls[0].request);
  });

  it('resets the retry allowance for the next source batch and saves each replacement once', async () => {
    const f = fixture(8);
    f.setNextModes(['refusal', 'normal', 'placeholder', 'normal']);
    const id = f.start('prepare', { maxRetries: 1 });
    expect((await f.idle(id)).status).toBe('succeeded');
    const steps = f.store.contexts.steps(id);
    expect(steps.filter(step => step.status === 'failed')).toHaveLength(2);
    expect(steps.filter(step => step.status === 'saved').length).toBeGreaterThanOrEqual(2);
    expect(steps[0].operation).toEqual(steps[1].operation);
    expect(steps[2].operation).toEqual(steps[3].operation);
    expect(steps[0].operation.turnIds).not.toEqual(steps[2].operation.turnIds);
    expect(new Set(f.state().context.archivedTurnIds).size).toBe(f.state().context.archivedTurnIds.length);
    expect(contextPlan(f.state()).ready).toBe(true);
  });

  it('stops retries during the delay and rejects further calls after restart', async () => {
    const f = fixture(8); f.setMode('refusal');
    const id = f.start('step', { maxRetries: 0 });
    await expect.poll(() => f.coordinator.context.progress(id)).toMatchObject({ retrying: true, working: { operation: { level: 1 } } });
    expect(f.store.contexts.steps(id)[0]?.status).toBe('failed');
    f.coordinator.context.cancel(id);
    await f.resume();
    expect(f.calls).toHaveLength(1);
    expect(f.store.contexts.job(id).status).toBe('cancelled');
    expect(f.state().context.archivedTurnIds).toEqual([]);
  });

  it('interrupts retries on shutdown without resuming paid work on restart', async () => {
    const f = fixture(8); f.setMode('refusal');
    const id = f.start('step', { maxRetries: 0 });
    await expect.poll(() => f.store.contexts.steps(id)[0]?.status).toBe('failed');
    await f.resume();
    expect(f.calls).toHaveLength(1);
    expect(f.store.contexts.job(id)).toMatchObject({ status: 'interrupted', retry: { maxRetries: 0 } });
    expect(f.state().context.summaries).toEqual([]);
  });

  it('retries transport failures without exposing upstream details, then commits one summary', async () => {
    const f = fixture(8); f.setNextModes(['transport', 'normal']);
    const id = f.start('step', { maxRetries: 1 });
    expect((await f.idle(id)).status).toBe('succeeded');
    expect(f.calls).toHaveLength(2);
    expect(f.state().context.summaries).toHaveLength(1);
    const steps = f.store.contexts.steps(id);
    expect(steps.map(step => step.status)).toEqual(['failed', 'saved']);
    expect(steps[0].error).toContain('failed or timed out');
    expect(JSON.stringify(steps)).not.toContain('private-upstream-body');
  });

  it('retains a saved batch when retries for a later batch are exhausted', async () => {
    const f = fixture(8); f.setMode('refusal'); f.setNextModes(['normal']);
    const id = f.start('prepare', { maxRetries: 1 });
    expect((await f.idle(id)).status).toBe('failed');
    expect(f.calls).toHaveLength(3);
    expect(f.store.contexts.steps(id).map(step => step.status)).toEqual(['saved', 'failed', 'failed']);
    expect(f.state().context.summaries).toHaveLength(1);
    expect(f.state().context.archivedTurnIds).toEqual(f.state().turns.slice(0, 2).map(turn => turn.id));
    expect(f.state().context.selected).toEqual(f.store.contexts.steps(id)[0].after?.selected);
  });

  it('validates saved retry settings at the backup import boundary while accepting older jobs', async () => {
    const f = fixture(8);
    const id = f.start('step', { maxRetries: 10 });
    await f.idle(id);
    expect(() => validateContent(f.store.sqlite)).not.toThrow();
    f.store.sqlite.prepare("UPDATE context_jobs SET data = json_set(data, '$.retry.maxRetries', -1) WHERE id = ?").run(id);
    expect(() => validateContent(f.store.sqlite)).toThrow();
    f.store.sqlite.prepare("UPDATE context_jobs SET data = json_remove(data, '$.retry') WHERE id = ?").run(id);
    expect(() => validateContent(f.store.sqlite)).not.toThrow();
  });

  it('includes retry settings in command idempotency', async () => {
    const f = fixture(8); f.holdNext();
    const requestId = randomUUID();
    const revision = f.state().revision;
    const id = f.coordinator.context.start(f.chatId, revision, requestId, 'step', undefined, { maxRetries: 10 }).jobId;
    expect(f.coordinator.context.start(f.chatId, revision, requestId, 'step', undefined, { maxRetries: 10 }).jobId).toBe(id);
    expect(() => f.coordinator.context.start(f.chatId, revision, requestId, 'step', undefined, { maxRetries: 1 })).toThrow(/identity/);
    f.release();
    expect((await f.idle(id)).status).toBe('succeeded');
    expect(f.calls).toHaveLength(1);
  });
});
