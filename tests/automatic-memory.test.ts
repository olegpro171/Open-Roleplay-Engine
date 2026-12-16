import { openStoryStore } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../src/persistence/store.js';
import { GenerationCoordinator } from '../src/server/coordinator.js';
import type { Provider } from '../src/provider/openai.js';
import { defaultChatBehavior, type ChatBehavior } from '../src/shared/chat-behavior.js';
import { defaultContextPreset } from '../src/shared/context.js';
import { assembleRequest } from '../src/core/prompt.js';
import { fitsInputTarget } from '../src/core/input-target.js';
import { contextPlan } from '../src/core/context-plan.js';
import { validateContent } from '../src/persistence/backup-validation.js';
import { connectionEvents } from '../src/persistence/cache-events.js';
import { compactPrompt } from './support/compact-prompt.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
function fixture(behavior: Partial<ChatBehavior> = {}, completedTurns = 8) {
  const folder = mkdtempSync(join(tmpdir(), 'ore-auto-memory-'));
  const filename = join(folder, 'chat.sqlite');
  let store = openStoryStore(filename);
  store.saveLibrary(store.libraryRevision(), 'prompts', compactPrompt, 'default');
  const settings: ChatBehavior = { ...defaultChatBehavior, autoRetryMemory: false, ...behavior };
  const calls: string[] = [];
  let releaseSummary: (() => void) | undefined;
  let holdSummaryAt = Number.POSITIVE_INFINITY, failSummaries = 0, reply = 'Leon waits. ', summaryText = 'Mira kept the brass key.';
  const provider: Provider = { async stream(request, key, signal, onText) {
    const summary = request.body.model === 'summary';
    calls.push(request.body.model);
    expect(request.body).not.toHaveProperty('cacheForecast');
    expect(request.body).not.toHaveProperty('cacheOrigin');
    expect(request.body).not.toHaveProperty('pricing');
    expect(key).toBe(summary ? 'summary-secret' : 'story-secret');
    if (summary && calls.filter(model => model === 'summary').length >= holdSummaryAt) await new Promise<void>(resolve => {
      releaseSummary = resolve;
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    if (summary && failSummaries-- > 0) throw new Error('private upstream error');
    onText(summary ? summaryText : reply);
    return { finishReason: 'stop' };
  } };
  const connection = { name: 'Story', endpoint: 'http://localhost:1234/v1', model: 'story', contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} };
  const storyId = store.saveLibrary(store.libraries().revision, 'connections', connection, undefined, 'story-secret');
  const summaryId = store.saveLibrary(store.libraries().revision, 'connections', { ...connection, name: 'Summary', model: 'summary' }, undefined, 'summary-secret');
  const presetId = store.saveLibrary(store.libraries().revision, 'contexts', { ...defaultContextPreset, connectionId: summaryId, minTail: 2, batchSize: 2, promotionGroup: 2, retainedPerLevel: 1 });
  const chatId = store.createChat({ title: 'Automatic memory', connectionId: storyId, promptId: 'default', characterId: null, personaId: null, contextPresetId: presetId, targetInputTokens: 20_000 });
  seedTranscript(store, store.snapshot(chatId).revision, chatId, Array.from({ length: completedTurns }, (_, index) => ({ user: sourceText(index), assistant: 'Leon waits by the door. '.repeat(12), complete: true })));
  let coordinator = new GenerationCoordinator(store, provider, () => settings);
  const state = () => store.snapshot(chatId);
  const target = (value: number, memoryMode = state().settings.memoryMode) => store.updateChat(state().revision, chatId, { ...state().settings, connectionId: storyId, promptId: 'default', characterId: null, personaId: null, contextPresetId: presetId, memoryMode, targetInputTokens: value });
  const estimate = (text?: string) => {
    const snapshot = state();
    const turns = text === undefined ? snapshot.turns : [...snapshot.turns, { id: 'draft', position: completedTurns + 1, complete: false, user: { id: 'draft-u', text, revision: 0 }, assistant: { id: 'draft-a', text: '', revision: 0 } }];
    if (!snapshot.connection) throw new Error('Missing test Connection');
    return assembleRequest(snapshot.connection, snapshot.settings, turns, snapshot.sources, snapshot.context, { validateLimits: false }).budget.inputTokens;
  };
  const send = (text = 'Mira opens the door.', requestId = randomUUID()) => coordinator.start(state().revision, requestId, text, chatId).generationId;
  const regenerate = () => {
    const current = state();
    const latest = current.turns.at(-1);
    if (!latest) throw new Error('No turn to regenerate');
    return coordinator.regenerate(current.revision, randomUUID(), latest.id, chatId).generationId;
  };
  const idle = async () => { await expect.poll(() => coordinator.hasActiveWork(), { timeout: 8_000 }).toBe(false); };
  cleanups.push(async () => { await coordinator.shutdown(); store.close(); rmSync(folder, { recursive: true, force: true }); });
  return { get store() { return store; }, get coordinator() { return coordinator; }, state, settings, target, estimate, send, regenerate, idle, calls, chatId, presetId,
    cache(limit?: number) {
      store.updateChat(state().revision, chatId, { ...state().settings, connectionId: storyId, promptId: 'default', characterId: null,
        personaId: null, contextPresetId: presetId, memoryMode: 'cache', targetInputTokens: 1, cacheInputLimit: limit });
    },
    prices(output?: number, cached = 0.2) {
      for (const id of [storyId, summaryId]) {
        const value = store.connection(id);
        const pricing = id === storyId ? { input: 2, cached, output: 10 } : output === undefined ? undefined : { input: 0.01, cached: 0, output };
        store.saveLibrary(store.libraryRevision(), 'connections', { ...value, pricing: pricing && { ...pricing, endpoint: value.endpoint, model: value.model } }, id);
      }
    },
    hold(after = 1) { holdSummaryAt = after; }, fail(count: number) { failSummaries = count; }, reply(text: string) { reply = text; },
    release() { holdSummaryAt = Number.POSITIVE_INFINITY; releaseSummary?.(); },
    summary(text: string) { summaryText = text; },
    physicalWindow(value: number) { const current = store.connection(storyId); store.saveLibrary(store.libraries().revision, 'connections', { ...current, contextWindow: value }, storyId); },
    async restart() { await coordinator.shutdown(); store.close(); store = new Store(filename); coordinator = new GenerationCoordinator(store, provider, () => settings); },
  };
}

const sourceText = (index: number) => `Mira offers the key, turn ${index}. ` + 'The cellar remains closed. '.repeat(12);

it.each([
  [999, 1000, true, 100, true], [1000, 1000, false, 0, true],
  [1001, 1000, true, 100, true], [1099, 1000, true, 100, true],
  [1100, 1000, true, 100, false], [1001, 1000, false, 100, false],
  [1001, 1000, true, 0, false], [1001, 1000, true, Number.MAX_SAFE_INTEGER, true],
])('checks input %i against target %i with allowance %s/%i', (input, target, allowInputOvershoot, maximumOvershootTokens, expected) => {
  expect(fitsInputTarget(input, target, { allowInputOvershoot, maximumOvershootTokens })).toBe(expected);
});

it.each([-1, 0, 99, 100])('orders requests correctly when Send exceeds the target by %i tokens', async excess => {
  const f = fixture();
  f.target(f.estimate('Mira opens the door.') - excess);
  f.send();
  await f.idle();
  expect(f.state().generations[0].status).toBe('succeeded');
  if (excess < 100) expect(f.calls[0]).toBe('story');
  else expect(f.calls[0]).toBe('summary');
  expect(contextPlan(f.state()).ready).toBe(true);
  expect(f.state().context.jobs.every(job => !job.automatic || !job.generationId && !job.refresh && !job.finalRefresh)).toBe(true);
  expect(() => validateContent(f.store.sqlite)).not.toThrow();
  const request = f.state().generations[0].request;
  expect(request?.budget.targetInputTokens).toBe(f.state().settings.targetInputTokens);
  expect(JSON.stringify(request)).not.toContain('secret');
});

it('checks after a below-target request too, includes the saved response, and allows stopping the independent job', async () => {
  const f = fixture();
  f.target(f.estimate('Mira opens the door.') + 10);
  f.reply('Leon describes the room. '.repeat(100));
  f.hold();
  const id = f.send();
  await expect.poll(() => f.calls).toEqual(['story', 'summary']);
  const state = f.state(), job = state.context.jobs[0];
  expect(state.generations[0]).toMatchObject({ id, status: 'succeeded', error: null });
  expect(state.turns.at(-1)?.complete).toBe(true);
  expect(job).toMatchObject({ status: 'running', generationId: null, automatic: true });
  expect(() => f.regenerate()).toThrow('memory preparation');
  f.coordinator.context.cancel(job.id);
  await f.idle();
  expect(f.state().context.jobs[0].status).toBe('cancelled');
  expect(f.state().generations[0].status).toBe('succeeded');
  f.settings.maximumOvershootTokens = Number.MAX_SAFE_INTEGER;
  f.send('Next input');
  await expect.poll(() => f.state().generations[0].status).toBe('succeeded');
});

it.each([false, true])('accepts Send during automatic preparation and rechecks the submitted input (long draft: %s)', async long => {
  const f = fixture({ allowInputOvershoot: false });
  f.target(f.estimate('Mira opens the door.'));
  f.hold();
  f.send();
  await expect.poll(() => f.calls).toEqual(['story', 'summary']);
  const { revision, context } = f.state();
  const job = context.jobs[0];
  const text = long ? 'A map of the cellar. '.repeat(60) : 'Mira inspects the map.';
  const requestId = randomUUID();
  const submit = () => f.coordinator.start(revision, requestId, text, f.chatId).generationId;
  expect(() => f.coordinator.start(revision - 1, requestId, text, f.chatId)).toThrow(expect.objectContaining({ code: 'revision_conflict' }));
  const id = submit();
  expect(submit()).toBe(id);
  expect(() => f.send('Another turn')).toThrow(expect.objectContaining({ code: 'generation_running' }));
  expect(() => f.coordinator.context.cancel(job.id)).toThrow(expect.objectContaining({ code: 'response_owns_preparation' }));
  expect(f.state().context.jobs[0]).toMatchObject({ id: job.id, generationId: id, status: 'running' });
  expect(f.state().turns.at(-1)).toMatchObject({ complete: false, user: { text } });
  expect(f.calls).toEqual(['story', 'summary']);
  f.release();
  await f.idle();
  const state = f.state();
  expect(state.generations[0]).toMatchObject({ id, status: 'succeeded' });
  expect(state.generations[0].request?.body.messages.at(-1)).toEqual({ role: 'user', content: text });
  expect(state.generations[0].request?.context?.archivedTurnIds).toHaveLength(long ? 4 : 2);
  expect(f.store.contexts.job(job.id)).toMatchObject({ status: 'succeeded', generatedCount: 1 });
  expect(f.calls).toEqual(long ? ['story', 'summary', 'summary', 'story'] : ['story', 'summary', 'story']);
  expect(() => validateContent(f.store.sqlite)).not.toThrow();
});

it.each(['cancelled', 'interrupted', 'failed'] as const)('keeps one pending turn when inherited preparation is %s', async status => {
  const f = fixture({ maximumOvershootTokens: Number.MAX_SAFE_INTEGER });
  f.target(500);
  f.hold(2);
  const first = f.send();
  await expect.poll(() => f.calls).toEqual(['story', 'summary', 'summary']);
  const saved = f.state().context;
  const requestId = randomUUID();
  const id = f.send('Mira looks around.', requestId);
  if (status === 'cancelled') f.coordinator.cancel(id);
  else if (status === 'interrupted') await f.restart();
  else { f.fail(1); f.release(); }
  await f.idle();
  const state = f.state();
  expect(state.generations).toMatchObject([{ id, status, request: null }, { id: first, status: 'succeeded' }]);
  expect(state.turns.at(-1)).toMatchObject({ complete: false, user: { text: 'Mira looks around.' } });
  expect(state.context.jobs[0]).toMatchObject({ id: saved.jobs[0].id, generationId: id, status });
  expect(state.context.selected).toEqual(saved.selected);
  expect(state.context.summaries).toEqual(saved.summaries);
  expect(f.send('Mira looks around.', requestId)).toBe(id);
  expect(f.calls).toEqual(['story', 'summary', 'summary']);
});

function blockFailureWrites(store: Store, count = Infinity, owner: 'memory' | 'response' = 'memory') {
  let attempts = 0;
  store.sqlite.function('reject_failure', () => Number(++attempts <= count));
  const target = owner === 'memory' ? "context_jobs WHEN json_extract(NEW.data, '$.status')" : 'generations WHEN NEW.status';
  store.sqlite.exec(`CREATE TEMP TRIGGER reject_failure BEFORE UPDATE ON ${target} = 'failed' AND reject_failure()
    BEGIN SELECT RAISE(ABORT, 'synthetic status write failure'); END`);
  return { attempts: () => attempts, allow: () => store.sqlite.exec('DROP TRIGGER reject_failure') };
}

it.each([
  ['joined', 'memory'], ['joined', 'response'], ['generation', 'memory'], ['manual', 'memory'],
] as const)('releases %s preparation after a failed %s status write without repeating paid work', async (mode, owner) => {
  const f = fixture({}, 6);
  f.target(20_000, 'maximum');
  f.hold(2);
  const prepare = () => f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'prepare');
  if (mode === 'generation') f.send();
  else prepare();
  await expect.poll(() => f.calls).toEqual(['summary', 'summary']);
  const saved = f.state().context;
  if (mode === 'joined') f.send();
  const fault = blockFailureWrites(f.store, 1, owner);
  f.fail(1);
  f.release();
  await f.idle();

  const state = f.state();
  expect(state.context.jobs[0]).toMatchObject({ id: saved.jobs[0].id, status: 'failed',
    errorMessage: { key: 'errors.the_summary_request_failed_or_timed_out_its' } });
  expect(fault.attempts()).toBeGreaterThan(1);
  expect(state.context.selected).toEqual(saved.selected);
  expect(f.store.contexts.steps(saved.jobs[0].id)).toMatchObject([{ status: 'saved' }, { status: 'failed' }]);
  expect(f.calls).toEqual(['summary', 'summary']);
  f.store.ensureIdle(f.chatId);
  if (mode === 'manual') prepare();
  else {
    expect(state.generations).toMatchObject([{ status: 'failed', request: null }]);
    expect(state.turns.at(-1)?.complete).toBe(false);
    f.coordinator.start(state.revision, randomUUID(), undefined, f.chatId);
  }
  await f.idle();
  expect(f.state().context.jobs[0].status).toBe('succeeded');
  expect(f.state().turns.at(-1)?.complete).toBe(true);
  expect(f.calls).toEqual(['summary', 'summary', 'summary', ...(mode === 'manual' ? [] : ['story'])]);
});

it.each(['recovery', 'restart', 'cancellation'] as const)('retains ownership while memory status writes fail until %s', async action => {
  const f = fixture({}, 4);
  f.target(20_000, 'maximum');
  const fault = blockFailureWrites(f.store);
  f.fail(1);
  const { jobId } = f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'prepare');
  await expect.poll(fault.attempts).toBeGreaterThan(1);
  expect(f.coordinator.hasActiveWork()).toBe(true);
  expect(f.store.contexts.job(jobId).status).toBe('running');
  const before = f.state();
  expect(() => f.send()).toThrow(expect.objectContaining({ code: 'inactive_context_job' }));
  expect(f.state()).toEqual(before);
  if (action === 'restart') await f.restart();
  else if (action === 'cancellation') f.coordinator.context.cancel(jobId);
  else fault.allow();
  await f.idle();
  const expected = { recovery: 'failed', restart: 'interrupted', cancellation: 'cancelled' };
  expect(f.store.contexts.job(jobId).status).toBe(expected[action]);
  f.store.ensureIdle(f.chatId);
  expect(f.calls).toEqual(['summary']);
});

it('rolls back a failed cancellation of joined preparation so Cancel reply can be retried', async () => {
  const f = fixture({}, 4);
  f.target(20_000, 'maximum');
  f.hold();
  const { jobId } = f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'prepare');
  await expect.poll(() => f.calls).toEqual(['summary']);
  const id = f.send();
  const before = f.state();
  f.store.sqlite.exec(`CREATE TEMP TRIGGER reject_cancel BEFORE UPDATE ON context_jobs
    WHEN json_extract(NEW.data, '$.status') = 'cancelled'
    BEGIN SELECT RAISE(ABORT, 'synthetic cancel failure'); END`);
  expect(() => f.coordinator.cancel(id)).toThrow('synthetic cancel failure');
  expect(f.state()).toEqual(before);
  f.store.sqlite.exec('DROP TRIGGER reject_cancel');
  f.coordinator.cancel(id);
  await f.idle();
  expect(f.store.contexts.job(jobId).status).toBe('cancelled');
  expect(f.store.generation(id)?.status).toBe('cancelled');
  expect(f.state().turns.at(-1)?.complete).toBe(false);
  expect(f.calls).toEqual(['summary']);
});

it('keeps the draft and independent job if accepting Send rolls back', async () => {
  const f = fixture();
  f.target(f.estimate('Mira opens the door.'));
  f.hold();
  f.send();
  await expect.poll(() => f.calls).toEqual(['story', 'summary']);
  const before = f.state();
  const draft = { baseRevision: 0, edit: { editorId: randomUUID(), sequence: 1 } };
  const saved = f.store.drafts.save(f.chatId, { ...draft, text: 'Mira looks around.' }).draft;
  f.store.sqlite.exec("CREATE TEMP TRIGGER reject_clear BEFORE UPDATE ON composer_drafts BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
  expect(() => f.coordinator.start(before.revision, randomUUID(), saved.text, f.chatId, draft)).toThrow('fixture failure');
  expect(f.state()).toEqual(before);
  expect(f.store.drafts.read(f.chatId)).toEqual(saved);
  f.release();
  await f.idle();
  expect(f.state().context.jobs[0]).toMatchObject({ status: 'succeeded', generationId: null });
  expect(f.calls).toEqual(['story', 'summary']);
});

it.each(['target', 'maximum', 'cache'] as const)('joins manual Prepare in %s mode without repeating a summary', async mode => {
  const f = fixture({ allowInputOvershoot: false }, 4);
  const limit = f.estimate() - 1;
  if (mode === 'cache') f.cache(limit);
  else f.target(limit, mode);
  f.hold();
  const revision = f.state().revision;
  const command = randomUUID();
  const prepare = () => f.coordinator.context.start(f.chatId, revision, command, 'prepare');
  const { jobId } = prepare();
  await expect.poll(() => f.calls).toEqual(['summary']);
  const step = f.store.contexts.steps(jobId)[0];
  const text = 'Mira picks up the lantern.';
  const requestId = randomUUID();
  const id = f.send(text, requestId);
  expect(f.send(text, requestId)).toBe(id);
  expect(prepare()).toEqual({ jobId });
  expect(f.store.contexts.job(jobId)).toMatchObject({ generationId: id, status: 'running' });
  expect(f.store.contexts.job(jobId).automatic).toBeUndefined();
  expect(f.state().turns.at(-1)).toMatchObject({ complete: false, user: { text } });
  expect(f.calls).toEqual(['summary']);
  f.release();
  await f.idle();
  const state = f.state();
  expect(f.store.contexts.steps(jobId)).toMatchObject([{ id: step.id, status: 'saved', request: { body: step.request?.body } }]);
  expect(state.generations).toMatchObject([{ id, status: 'succeeded' }]);
  expect(state.generations[0].request?.body.messages.at(-1)).toEqual({ role: 'user', content: text });
  expect(state.generations[0].request?.context?.archivedTurnIds).toEqual(state.turns.slice(0, 2).map(turn => turn.id));
  expect(f.calls).toEqual(['summary', 'story']);
  expect(() => validateContent(f.store.sqlite)).not.toThrow();
});

it('keeps manual progress on Cancel reply and blocks another Send during preparation with pending input', async () => {
  const f = fixture();
  f.target(20_000, 'maximum');
  f.hold(2);
  const prepare = () => f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'prepare');
  const { jobId } = prepare();
  await expect.poll(() => f.calls).toEqual(['summary', 'summary']);
  const saved = f.state().context.selected;
  expect(saved).toHaveLength(1);
  const id = f.send();
  f.coordinator.cancel(id);
  await f.idle();
  expect(f.store.contexts.job(jobId).status).toBe('cancelled');
  expect(f.state().context.selected).toEqual(saved);
  expect(f.state().turns.at(-1)?.complete).toBe(false);
  const next = prepare();
  await expect.poll(() => f.calls).toEqual(['summary', 'summary', 'summary']);
  expect(() => f.send('Another turn')).toThrow(expect.objectContaining({ code: 'pending_turn' }));
  expect(f.store.contexts.job(next.jobId).generationId).toBeNull();
  f.release();
  await f.idle();
  expect(f.store.contexts.job(next.jobId).status).toBe('succeeded');
  expect(f.state().generations).toMatchObject([{ id, status: 'cancelled' }]);
  expect(f.calls).not.toContain('story');
});

it.each(['step', 'repair'] as const)('still rejects Send during %s', async mode => {
  const f = fixture();
  f.target(500);
  if (mode === 'repair') {
    f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'step');
    await f.idle();
    f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'Mira lost the key.', f.chatId);
  }
  const priorCalls = f.calls.length;
  f.hold();
  const { jobId } = f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), mode);
  await expect.poll(() => f.calls.length).toBe(priorCalls + 1);
  expect(() => f.send()).toThrow(expect.objectContaining({ code: 'context_running' }));
  expect(f.store.contexts.job(jobId).generationId).toBeNull();
  expect(f.state().generations).toEqual([]);
});

it('does not turn physical overflow into preparation even with an enormous allowance', async () => {
  const f = fixture({ maximumOvershootTokens: Number.MAX_SAFE_INTEGER });
  f.target(200);
  f.physicalWindow(1_100);
  f.send();
  await f.idle();
  expect(f.calls).toEqual([]);
  expect(f.state().context.jobs).toEqual([]);
  expect(f.state().generations[0]).toMatchObject({ status: 'failed', errorMessage: { key: 'errors.the_estimated_input_plus_reserved_output_exceeds_the' } });
});

it('rejects physical overflow below the working target without any summary request', async () => {
  const f = fixture();
  f.physicalWindow(1_100);
  f.send();
  await f.idle();
  expect(f.calls).toEqual([]);
  expect(f.state().generations[0].status).toBe('failed');
  expect(f.state().context.jobs).toHaveLength(0);
});

it.each([true, false])('uses configured retries for %s post-response preparation and preserves the response on failure', async autoRetryMemory => {
  const f = fixture({ autoRetryMemory, memoryMaxRetries: 1 });
  f.target(f.estimate('Mira opens the door.'));
  f.fail(2);
  f.send();
  await f.idle();
  expect(f.calls).toEqual(autoRetryMemory ? ['story', 'summary', 'summary'] : ['story', 'summary']);
  expect(f.state().context.jobs[0].status).toBe('failed');
  expect(f.state().generations[0]).toMatchObject({ status: 'succeeded', error: null });
  expect(f.state().turns.at(-1)?.complete).toBe(true);
  expect(f.store.contexts.running(f.chatId)).toBe(false);
  expect(JSON.stringify(f.state())).not.toContain('private upstream error');
});

it('uses configured retries before sending and stops preparing as soon as the input fits', async () => {
  const f = fixture({ allowInputOvershoot: false, autoRetryMemory: true, memoryMaxRetries: 1 });
  f.target(f.estimate('Mira opens the door.') - 1);
  f.fail(1);
  f.send();
  await f.idle();
  expect(f.calls).toEqual(['summary', 'summary', 'story']);
  expect(f.state().context.jobs[0].retry).toEqual({ maxRetries: 1 });
  expect(f.state().generations[0].status).toBe('succeeded');
});

it('preserves committed summaries after interruption and never resumes paid work on restart or reads', async () => {
  const f = fixture({ maximumOvershootTokens: Number.MAX_SAFE_INTEGER });
  f.target(500);
  f.hold();
  const requestId = randomUUID();
  const id = f.send('Mira opens the door.', requestId);
  await expect.poll(() => f.calls).toEqual(['story', 'summary']);
  await f.restart();
  expect(f.state().context.jobs[0].status).toBe('interrupted');
  expect(f.state().generations[0]).toMatchObject({ id, status: 'succeeded' });
  expect(f.store.contexts.running(f.chatId)).toBe(false);
  expect(f.send('Mira opens the door.', requestId)).toBe(id);
  await f.idle();
  f.state(); f.estimate();
  expect(f.calls).toEqual(['story', 'summary']);
});

it('does not prepare on reads or settings/source edits, or after an under-target completion', async () => {
  const f = fixture();
  f.state(); f.estimate();
  f.store.editPart(f.state().revision, f.state().turns[0].id, 'user', 'An edited source.', f.chatId);
  f.target(15_000);
  expect(f.calls).toEqual([]);
  expect(f.state().context.jobs).toEqual([]);
  f.send();
  await f.idle();
  expect(f.calls).toEqual(['story']);
  expect(f.state().context.jobs).toEqual([]);
});

it('keeps preparing across several fixed batches until the complete input fits', async () => {
  const f = fixture({ maximumOvershootTokens: Number.MAX_SAFE_INTEGER });
  f.target(500);
  f.send();
  await f.idle();
  expect(f.calls[0]).toBe('story');
  expect(f.calls.filter(model => model === 'summary').length).toBeGreaterThan(1);
  expect(f.state().context.jobs[0]).toMatchObject({ status: 'succeeded', automatic: true });
  expect(contextPlan(f.state()).inputTokens).toBeLessThanOrEqual(500);
  expect(f.state().turns).toHaveLength(9);
  expect(f.state().context.archivedTurnIds.length % 2).toBe(0);
  expect(() => validateContent(f.store.sqlite)).not.toThrow();
});

it('retains active progress after interrupting post-reply preparation', async () => {
  const f = fixture({ maximumOvershootTokens: Number.MAX_SAFE_INTEGER });
  f.target(500);
  f.hold(2);
  f.send();
  await expect.poll(() => f.calls).toEqual(['story', 'summary', 'summary']);
  const { context: committed, turns } = f.state();
  expect(committed.summaries).toHaveLength(1);
  expect(committed.archivedTurnIds).toEqual(turns.slice(0, 2).map(turn => turn.id));
  expect(committed.selected).toEqual([{ id: committed.summaries[0].id, revision: 0 }]);
  await f.restart();
  expect(f.state().context.summaries).toEqual(committed.summaries);
  expect(f.state().context.selected).toEqual(committed.selected);
  expect(f.state().context.archivedTurnIds).toEqual(committed.archivedTurnIds);
  expect(f.state().context.jobs[0].status).toBe('interrupted');
  expect(f.state().generations[0].status).toBe('succeeded');
  expect(f.calls).toHaveLength(3);
});

it('checks the saved replacement after a successful regeneration', async () => {
  const f = fixture();
  f.target(f.estimate() + 20);
  f.reply('Leon describes the room. '.repeat(100));
  f.hold();
  f.coordinator.regenerate(f.state().revision, randomUUID(), f.state().turns.at(-1)?.id ?? '', f.chatId);
  await expect.poll(() => f.calls).toEqual(['story', 'summary']);
  expect(f.state().generations[0]).toMatchObject({ kind: 'regeneration', status: 'succeeded' });
  expect(f.state().context.jobs[0]).toMatchObject({ automatic: true, generationId: null, status: 'running' });
});

it('does not start post-response preparation when the response fails acceptance', async () => {
  const f = fixture({ maximumOvershootTokens: Number.MAX_SAFE_INTEGER });
  f.target(500);
  f.reply('');
  f.send();
  await f.idle();
  expect(f.state().generations[0].status).toBe('failed');
  expect(f.state().context.jobs).toHaveLength(0);
  expect(f.calls).toEqual(['story']);
});

it.each(['prepare', 'send', 'regenerate', 'post-reply'] as const)('takes the same two full batches for %s after a sharp target drop', async trigger => {
  const f = fixture({ allowInputOvershoot: trigger === 'post-reply', maximumOvershootTokens: 20_000 }, trigger === 'regenerate' ? 8 : 7);
  const input = sourceText(7);
  // Give the regeneration fixture room for its required prior response and framing
  // so the same two earlier batches still need compression.
  const limit = trigger === 'regenerate' ? 850 : 700;
  f.target(limit);
  if (trigger === 'prepare') {
    const pending = f.store.begin(f.state().revision, randomUUID(), input, f.chatId);
    f.store.finish(pending.id, 'failed', '');
    f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'prepare');
  } else if (trigger === 'regenerate') {
    f.regenerate();
  } else {
    f.send(input);
  }
  await f.idle();
  const state = f.state();
  const job = state.context.jobs.find(job => trigger === 'regenerate' ? job.generationId !== null : job.automatic === (trigger === 'post-reply' ? true : undefined));
  expect(job).toMatchObject({ status: 'succeeded', generatedCount: 2, reusedCount: 0 });
  if (!job) throw new Error('No preparation job');
  const steps = f.store.contexts.steps(job.id);
  expect(steps.map(step => step.operation)).toEqual([0, 2].map(start => ({
    level: 1, turnIds: state.turns.slice(start, start + 2).map(turn => turn.id), children: [],
  })));
  expect(steps[1].inputBefore).toBe(steps[0].inputAfter);
  for (const step of steps) expect(step.inputAfter).toBeLessThan(step.inputBefore);
  expect(steps[1].inputAfter).toBeLessThanOrEqual(limit);
  if (trigger === 'regenerate') {
    const generation = state.generations[0];
    expect(generation).toMatchObject({ status: 'succeeded', kind: 'regeneration' });
    expect(generation.request?.budget.inputTokens).toBe(steps[1].inputAfter);
    expect(generation.request?.body.messages.at(-2)).toEqual({ role: 'user', content: input });
    expect(generation.request?.body.messages.at(-1)?.content).toContain('1. Leon waits by the door.');
    const followUp = state.context.jobs.find(job => job.automatic);
    expect(followUp).toMatchObject({ status: 'succeeded', generatedCount: 0, reusedCount: 2 });
  } else if (trigger === 'prepare') {
    expect(state.turns.at(-1)?.complete).toBe(false);
  } else {
    expect(state.generations[0].status).toBe('succeeded');
  }
  expect(state.context.archivedTurnIds).toEqual(state.turns.slice(0, 4).map(turn => turn.id));
  expect(f.calls).toEqual(trigger === 'prepare' ? ['summary', 'summary'] : trigger === 'post-reply'
    ? ['story', 'summary', 'summary'] : ['summary', 'summary', 'story']);
});

it('records a no-savings attempt and leaves Send pending without dispatching the reply', async () => {
  const f = fixture({ allowInputOvershoot: false, autoRetryMemory: true });
  f.target(700);
  f.summary('A vault contains forty sealed maps. '.repeat(60) + 'Leon held the brass key.');
  f.send();
  await f.idle();
  const state = f.state();
  const job = state.context.jobs[0];
  expect(job).toMatchObject({ status: 'failed', errorMessage: { key: 'errors.the_summary_did_not_reduce_the_assembled_input' } });
  expect(state.turns.at(-1)).toMatchObject({ complete: false, user: { text: 'Mira opens the door.' } });
  expect(state.generations[0]).toMatchObject({ status: 'failed', request: null });
  expect(state.context.selected).toEqual([]);
  expect(state.context.summaries).toEqual([]);
  expect(f.store.contexts.steps(job.id)).toMatchObject([{ status: 'failed', request: { body: { model: 'summary' } }, result: null, after: null }]);
  expect(f.calls).toEqual(['summary']);
});

it('Stops Send during a retry delay and resumes its existing pending turn only on explicit Retry', async () => {
  const f = fixture({ allowInputOvershoot: false, autoRetryMemory: true });
  f.target(700);
  f.fail(1);
  const id = f.send();
  await expect.poll(() => {
    const job = f.state().context.jobs[0];
    return job && f.store.contexts.steps(job.id)[0]?.status;
  }).toBe('failed');
  f.coordinator.cancel(id);
  await f.idle();
  const stopped = f.state();
  expect(stopped.generations[0]).toMatchObject({ status: 'cancelled', request: null });
  expect(stopped.context.jobs[0]).toMatchObject({ status: 'cancelled' });
  expect(stopped.context.selected).toEqual([]);
  expect(stopped.turns.at(-1)?.complete).toBe(false);
  expect(f.calls).toEqual(['summary']);
  const { generationId } = f.coordinator.start(stopped.revision, randomUUID(), undefined, f.chatId);
  await f.idle();
  const resumed = f.state();
  expect(resumed.generations[0]).toMatchObject({ id: generationId, status: 'succeeded' });
  expect(resumed.turns).toHaveLength(stopped.turns.length);
  expect(resumed.turns.at(-1)).toMatchObject({ id: stopped.turns.at(-1)?.id, complete: true });
  expect(f.calls).toEqual(['summary', 'summary', 'summary', 'story']);
});

it('keeps active Send progress when Stop rejects a late summary', async () => {
  const f = fixture({ allowInputOvershoot: false });
  f.target(700);
  f.hold(2);
  const id = f.send();
  await expect.poll(() => f.calls).toEqual(['summary', 'summary']);
  const before = f.state();
  const job = before.context.jobs[0];
  const steps = f.store.contexts.steps(job.id);
  expect(steps).toMatchObject([
    { status: 'saved', after: { selected: [{ id: before.context.summaries[0].id, revision: 0 }], archivedTurnIds: before.turns.slice(0, 2).map(turn => turn.id) } },
    { status: 'running', request: { body: { model: 'summary' } }, result: null, after: null },
  ]);
  expect(before.context.selected).toEqual(steps[0].after?.selected);
  expect(before.context.archivedTurnIds).toEqual(steps[0].after?.archivedTurnIds);

  f.coordinator.cancel(id);
  await f.idle();
  const stopped = f.state();
  expect(stopped.context.jobs[0]).toMatchObject({ status: 'cancelled', generatedCount: 1 });
  expect(stopped.context.summaries).toEqual(before.context.summaries);
  expect(stopped.context.selected).toEqual(before.context.selected);
  expect(stopped.turns.at(-1)).toEqual(before.turns.at(-1));
  expect(stopped.turns.at(-1)?.complete).toBe(false);
  expect(f.calls).toEqual(['summary', 'summary']);

  f.hold(Number.POSITIVE_INFINITY);
  f.coordinator.start(stopped.revision, randomUUID(), undefined, f.chatId);
  await f.idle();
  const resumed = f.state();
  expect(resumed.generations[0].status).toBe('succeeded');
  expect(resumed.turns).toHaveLength(stopped.turns.length);
  expect(resumed.context.selected[0]).toEqual(steps[0].result);
  expect(f.calls).toEqual(['summary', 'summary', 'summary', 'story']);
});

it.each(['stop', 'restart'] as const)('keeps the previous reply and reusable results after regeneration %s', async outcome => {
  const f = fixture({ allowInputOvershoot: false });
  f.target(700);
  f.hold(2);
  const committed = f.state();
  const id = f.regenerate();
  await expect.poll(() => f.calls).toEqual(['summary', 'summary']);
  const before = f.state();
  const working = f.store.generation(id)?.contextSelection;
  expect(working?.archivedTurnIds).toEqual(committed.context.archivedTurnIds);
  expect(f.store.contexts.steps(before.context.jobs[0].id)[0].after?.archivedTurnIds).toEqual(committed.turns.slice(0, 2).map(turn => turn.id));
  expect(before.context.summaries).toHaveLength(1);
  expect(before.context.selected).toEqual(committed.context.selected);
  expect(before.turns.at(-1)).toEqual(committed.turns.at(-1));
  if (outcome === 'stop') {
    f.coordinator.cancel(id);
    await f.idle();
  } else {
    await f.restart();
  }
  const stopped = f.state();
  const status = outcome === 'stop' ? 'cancelled' : 'interrupted';
  expect(stopped.generations[0]).toMatchObject({ id, status, request: null });
  expect(stopped.context.jobs[0]).toMatchObject({ status });
  expect(stopped.turns.at(-1)).toEqual(committed.turns.at(-1));
  expect(stopped.context.selected).toEqual(committed.context.selected);
  expect(stopped.context.summaries).toEqual(before.context.summaries);
  expect(f.store.generation(id)?.contextSelection).toEqual(working);
  expect(f.calls).toEqual(['summary', 'summary']);

  f.hold();
  const retryId = f.regenerate();
  await expect.poll(() => f.calls).toHaveLength(3);
  const resumed = f.state();
  expect(resumed.context.jobs[0]).toMatchObject({ generationId: retryId, reusedCount: 1, generatedCount: 0 });
  expect(f.store.contexts.steps(resumed.context.jobs[0].id)).toMatchObject([{ status: 'running', before: { archivedTurnIds: committed.turns.slice(0, 2).map(turn => turn.id) } }]);
  expect(f.store.generation(retryId)?.contextSelection?.selected).toEqual(working?.selected);
  expect(resumed.context.selected).toEqual(committed.context.selected);
  expect(resumed.turns.at(-1)).toEqual(committed.turns.at(-1));
  f.coordinator.cancel(retryId);
  await f.idle();
});

it('finishes every eligible extraction and promotion before Send and only prepares again at the next batch boundary', async () => {
  const f = fixture();
  f.target(20_000, 'maximum');
  expect(contextPlan(f.state()).inputTokens).toBeLessThan(20_000);
  expect(f.calls).toEqual([]);
  f.send();
  await f.idle();
  const state = f.state();
  expect(f.calls).toEqual(['summary', 'summary', 'summary', 'summary', 'story']);
  const request = state.generations[0].request!;
  expect(request.context?.archivedTurnIds).toEqual(state.turns.slice(0, 6).map(turn => turn.id));
  expect(request.body.messages.filter(message => message.content.includes('[Memory')).map(message => message.content))
    .toEqual([expect.stringMatching(/\[Memory L2, turns 1–4\][\s\S]*\[Memory L1, turns 5–6\]/)]);
  expect(request.body.messages.at(-1)?.content).toBe('Mira opens the door.');
  expect(request.budget).toMatchObject({ memoryMode: 'maximum', targetInputTokens: 20_000 });
  expect(state.context.jobs).toHaveLength(1);
  expect(contextPlan(state)).toMatchObject({ ready: true, effectiveLimit: 99_000 });
  await f.restart();
  expect(f.state().settings.memoryMode).toBe('maximum');
  f.send('One more turn.');
  await f.idle();
  expect(f.calls.slice(5)).toEqual(['story', 'summary']);
  expect(f.state().context.jobs[0]).toMatchObject({ automatic: true, status: 'succeeded', generatedCount: 1 });
  expect(() => validateContent(f.store.sqlite)).not.toThrow();
  f.target(20_000, 'target');
  f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'prepare');
  await f.idle();
  expect(f.state().context.selected).toEqual([]);
  const saved = f.state().context.summaries;
  f.target(20_000, 'maximum');
  f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'prepare');
  await f.idle();
  expect(f.state().context.archivedTurnIds).toHaveLength(8);
  expect(f.state().context.summaries).toEqual(saved);
  expect(f.calls).toHaveLength(7);
  expect(f.store.generation(state.generations[0].id)?.request).toEqual(request);
});

it('keeps completed compression and the pending Send on interruption without dispatching a roleplay request', async () => {
  const f = fixture();
  f.target(20_000, 'maximum');
  f.hold(2);
  f.send();
  await expect.poll(() => f.calls).toEqual(['summary', 'summary']);
  await f.restart();
  const state = f.state();
  expect(state.context.archivedTurnIds).toEqual(state.turns.slice(0, 2).map(turn => turn.id));
  expect(state.context.jobs[0].status).toBe('interrupted');
  expect(state.turns.at(-1)?.complete).toBe(false);
  expect(state.generations[0].request).toBeNull();
  expect(f.calls).toEqual(['summary', 'summary']);
});

it('ignores the saved target in maximum mode and reports exhausted compression at the physical limit', async () => {
  const f = fixture({ allowInputOvershoot: false }, 2);
  f.target(1, 'maximum');
  f.send();
  await f.idle();
  expect(f.calls).toEqual(['story']);
  f.physicalWindow(1_010);
  f.send();
  await f.idle();
  const state = f.state();
  expect(state.generations[0]).toMatchObject({ status: 'failed', request: null });
  expect(state.context.jobs[0].errorMessage?.key).toBe('memory.compact_over_capacity');
  const plan = contextPlan(state);
  expect(plan.blockedMessage?.params?.excess).toBe(plan.inputTokens - 10);
  expect(plan.overflowEstimate?.budget.inputTokens).toBe(plan.inputTokens);
  expect(plan.overflowEstimate?.allocations.history).toBeGreaterThan(0);
  expect(f.calls).toEqual(['story']);
});

it('uses the saved target for recent history when Summary is disabled in a maximum-compression chat', async () => {
  const f = fixture();
  f.target(300, 'maximum');
  f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt,
    blocks: compactPrompt.blocks.map(block => block.kind === 'marker' && block.marker === 'summary' ? { ...block, enabled: false } : block) }, 'default');
  f.send();
  await f.idle();
  expect(f.calls).toEqual(['story']);
  const request = f.state().generations[0].request!;
  expect(request.history?.mode).toBe('recent');
  expect(request.history!.verbatimTurnIds.length).toBeLessThan(8);
  expect(request.budget.inputTokens).toBeLessThanOrEqual(300);
  expect(request.budget.memoryMode).toBeUndefined();
});

it.each(['regenerate', 'continue', 'impersonate'] as const)('finishes eligible compression for the %s request view before dispatch', async action => {
  const f = fixture();
  f.target(20_000, 'maximum');
  const latest = f.state().turns.at(-1)!;
  const revision = f.state().revision;
  const id = action === 'regenerate' ? f.regenerate() : action === 'continue'
    ? f.coordinator.continueResponse(revision, randomUUID(), latest.id, f.chatId).generationId
    : f.coordinator.impersonate(revision, randomUUID(), f.chatId, randomUUID(), 'Mention the key.').generationId;
  await f.idle();
  const generation = f.store.generation(id);
  expect(generation?.status).toBe('succeeded');
  const request = generation!.request!;
  const cutoff = action === 'regenerate' ? 4 : 6;
  expect(request.context?.archivedTurnIds).toEqual(f.state().turns.slice(0, cutoff).map(turn => turn.id));
  expect(request.budget.memoryMode).toBe('maximum');
  expect(f.calls.indexOf('story')).toBe(action === 'regenerate' ? 2 : 4);
  if (action === 'impersonate') {
    expect(f.state().turns.at(-1)).toEqual(latest);
    expect(f.state().context.jobs).toHaveLength(1);
  }
});

it('saves one below-target step at a time and promotes only the archived prefix for Summary-only input', async () => {
  const f = fixture({}, 12);
  f.target(20_000, 'maximum');
  for (let i = 1; i <= 3; i++) {
    f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'step');
    await f.idle();
    expect(f.state().context.archivedTurnIds).toHaveLength(i * 2);
    expect(f.calls).toHaveLength(i);
  }
  f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt,
    blocks: compactPrompt.blocks.filter(block => block.kind !== 'marker' || block.marker !== 'messages') }, 'default');
  const plan = contextPlan(f.state());
  expect(plan.next).toMatchObject({ level: 2, turnIds: f.state().context.archivedTurnIds.slice(0, 4) });
  f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), 'prepare');
  await f.idle();
  expect(f.state().context.archivedTurnIds).toHaveLength(6);
  expect(contextPlan(f.state())).toMatchObject({ next: null, ready: true, verbatimTurnIds: [] });
  expect(f.calls).toEqual(['summary', 'summary', 'summary', 'summary']);
});

it('Cache-first uses capacity without prices, defers paid work and enforces its own exact limit', async () => {
  const f = fixture({ allowInputOvershoot: true, maximumOvershootTokens: 10_000 });
  f.cache(f.estimate('Wake up.'));
  f.send('Wake up.');
  await f.idle();
  expect(f.calls).toEqual(['story']);
  const first = f.state().generations[0].request!;
  expect(first.budget).toMatchObject({ memoryMode: 'cache', targetInputTokens: 1, cacheInputLimit: first.budget.inputTokens });
  expect(first.cacheForecast).toMatchObject({ reason: 'pricing', chosen: 0 });
  expect(f.state().context.jobs).toEqual([]);
  f.prices(); // Unknown memory pricing is distinct from free preparation.
  f.cache(f.estimate('Run!') - 1);
  expect(contextPlan(f.state()).next).not.toBeNull();
  f.send('Run!');
  await f.idle();
  expect(f.calls).toEqual(['story', 'summary', 'story']);
  expect(f.state().context.archivedTurnIds).toHaveLength(2);
  expect(f.state().context.jobs).toHaveLength(1);
  const second = f.state().generations[0].request!;
  expect(second.cacheForecast?.reason).toBe('limit');
  expect(second.budget.inputTokens).toBeLessThanOrEqual(second.budget.cacheInputLimit!);
  await f.restart();
  expect(f.state().generations[0].request).toEqual(second);
  expect(() => validateContent(f.store.sqlite)).not.toThrow();
  expect(f.calls).toHaveLength(3);
});

it('Cache-first dispatches profitable extractions on a cold request, then waits with a warm prefix', async () => {
  const f = fixture({}, 6);
  f.prices(0.01, 0);
  // Keep the protected tail comparable to the original story. Two very
  // short replies leave almost no cached prose to rebuild after extraction.
  f.reply('Leon waits by the door. '.repeat(24));
  f.cache();
  const id = f.send();
  await f.idle();
  expect(f.calls).toEqual(['summary', 'summary', 'story']);
  const request = f.store.generation(id)!.request!;
  expect(request.cacheForecast).toMatchObject({ reason: 'prepare', chosen: 2 });
  expect(request.cacheForecast!.candidates[2].forecastCost).toBeLessThan(request.cacheForecast!.candidates[0].forecastCost!);
  expect(request.body.messages.at(-1)?.content).toEqual('Mira opens the door.');
  expect(request.body.messages.find(item => item.content.includes('[Memory'))?.content)
    .toMatch(/turns 1–2\][\s\S]*Mira kept the brass key[\s\S]*turns 3–4\]/);
  const committed = f.state().context;
  f.send('Wait here.');
  await f.idle();
  expect(f.state().context.jobs).toHaveLength(1);
  expect(contextPlan(f.state()).next?.turnIds).toHaveLength(2);
  const comparison = f.coordinator.context.forecast(f.store.engineSnapshot(f.chatId))!;
  // Appending another L1 leaves the previous two summaries warm. Replacing
  // them with a promotion would change the start of the memory block.
  expect(comparison.candidates[1].cachedTokens).toBeGreaterThan(comparison.candidates[2].cachedTokens);
  f.send('Look back.');
  await f.idle();
  expect(f.calls).toEqual(['summary', 'summary', 'story', 'story', 'story']);
  expect(f.state().generations[0].request!.cacheForecast).toMatchObject({ reason: 'wait', chosen: 0 });
  expect(f.state().context.selected).toEqual(committed.selected);
  expect(f.state().context.revision).toBe(committed.revision);
  expect(f.state().context.jobs).toHaveLength(1);
  expect(() => validateContent(f.store.sqlite)).not.toThrow();
});

it('Cache-first can pay for an extraction even with a warm cache when little protected prose needs rebuilding', async () => {
  const f = fixture({}, 6);
  f.prices(0.01, 0);
  f.cache();
  f.send(); await f.idle();
  f.send('Wait here.'); await f.idle();
  f.send('Look back.'); await f.idle();
  expect(f.calls).toEqual(['summary', 'summary', 'story', 'story', 'summary', 'story']);
  const plan = f.state().generations[0].request!.cacheForecast!;
  expect(plan).toMatchObject({ reason: 'prepare', chosen: 1 });
  const [keep, update] = plan.candidates;
  expect(keep.cachedTokens).toBeGreaterThan(update.cachedTokens);
  expect(update.inputCost! + update.memoryCost!).toBeGreaterThan(keep.inputCost!);
  expect(update.forecastCost).toBeLessThan(keep.forecastCost!);
  expect(update.breakEvenIn).toBeGreaterThan(0);
  expect(update.breakEvenIn).toBeLessThan(plan.horizon);
});

it.each(['regenerate', 'continue', 'impersonate'] as const)('Cache-first measures the %s request and preserves its required turns', async action => {
  const f = fixture({}, 6);
  f.prices(0.01);
  f.cache();
  const original = f.state().turns;
  const revision = f.state().revision;
  const id = action === 'regenerate' ? f.regenerate() : action === 'continue'
    ? f.coordinator.continueResponse(revision, randomUUID(), original.at(-1)!.id, f.chatId).generationId
    : f.coordinator.impersonate(revision, randomUUID(), f.chatId, randomUUID(), 'Mention the key.').generationId;
  await f.idle();
  const generation = f.store.generation(id)!;
  expect(generation.status).toBe('succeeded');
  const steps = action === 'regenerate' ? 1 : 2;
  expect(generation.request?.cacheForecast).toMatchObject({ reason: 'prepare', chosen: steps });
  const events = connectionEvents(f.store.sqlite, f.state().settings.connectionId!);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ kind: action, id, chat: f.chatId, finished: expect.any(Number) });
  expect(generation.request?.context?.archivedTurnIds).toEqual(original.slice(0, steps * 2).map(turn => turn.id));
  expect(f.calls).toEqual([...Array(steps).fill('summary'), 'story']);
  if (action === 'impersonate') expect(f.state().turns).toEqual(original);
});

it('Cache-first respects a manual step, reuses approved summaries at zero charge, and preserves the committed cutoff', async () => {
  const f = fixture({}, 4);
  f.prices(100_000);
  f.cache();
  const prepare = (mode: 'prepare' | 'step') => f.coordinator.context.start(f.chatId, f.state().revision, randomUUID(), mode);
  prepare('prepare'); await f.idle();
  expect(f.calls).toEqual([]);
  prepare('step'); await f.idle();
  expect(f.calls).toEqual(['summary']);
  const active = f.state().context.selected;
  expect(active).toHaveLength(1);
  f.target(20_000, 'target');
  prepare('prepare'); await f.idle();
  expect(f.state().context.selected).toHaveLength(0);
  f.cache();
  const forecast = f.coordinator.context.forecast(f.store.engineSnapshot(f.chatId))!;
  expect(forecast.chosen).toBe(1);
  expect(forecast.candidates[1]).toMatchObject({ memoryCost: 0, paid: 0 });
  prepare('prepare'); await f.idle();
  expect(f.state().context.selected).toEqual(active);
  const revision = f.state().context.revision;
  prepare('prepare'); await f.idle();
  expect(f.state().context.revision).toBe(revision);
  expect(f.calls).toEqual(['summary']);
});

it('Cache-first keeps completed steps after cancellation and waits for an explicit retry across restart', async () => {
  const f = fixture();
  f.prices(0);
  f.cache();
  f.hold(2);
  const generation = f.send();
  await expect.poll(() => f.calls).toEqual(['summary', 'summary']);
  f.coordinator.cancel(generation);
  await f.idle();
  expect(f.state().generations[0].status).toBe('cancelled');
  expect(f.state().turns.at(-1)?.complete).toBe(false);
  expect(f.state().context.archivedTurnIds).toHaveLength(2);
  const connectionId = f.state().context.preset!.connectionId!;
  const events = connectionEvents(f.store.sqlite, connectionId);
  expect(events).toHaveLength(2);
  expect(events[0]).toMatchObject({ kind: 'summary', finished: null, facts: null });
  expect(events[1].facts?.summary?.visible).toBeGreaterThan(0);
  await f.restart();
  expect(connectionEvents(f.store.sqlite, connectionId)).toEqual(events);
  expect(f.state().context.archivedTurnIds).toHaveLength(2);
  expect(f.calls).toHaveLength(2);
  f.hold(Infinity);
  f.coordinator.start(f.state().revision, randomUUID(), undefined, f.chatId);
  await f.idle();
  expect(f.state().generations[0].status).toBe('succeeded');
  expect(f.state().context.summaries.filter(node => node.level === 1)).toHaveLength(3);
  expect(f.calls.filter(model => model === 'story')).toHaveLength(1);
});
