import { openStoryStore } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';
import { databaseSchemaVersion } from '../src/shared/build-info.js';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../src/persistence/store.js';
import { GenerationCoordinator } from '../src/server/coordinator.js';
import type { Provider } from '../src/provider/openai.js';
import type { RequestPreview } from '../src/shared/contracts.js';
import { defaultContextPreset, refKey, type SummaryNode } from '../src/shared/context.js';
import { sourceOf, staleSummaries } from '../src/core/context.js';
import { compactPrompt } from './support/compact-prompt.js';
import { defaultContinuationInstruction as continuationInstruction } from '../src/shared/default-prompt.js';
import { removeContinuationSchema } from './support/schema-18.js';
import { validateContent } from '../src/persistence/backup-validation.js';
import { prepareTranscriptExport } from '../src/server/transcript-export.js';
import { defaultInstructions } from '../src/shared/library.js';
import { defaultRegenerationInstructions as framing } from '../src/shared/default-prompt.js';
import { appendContinuation } from '../src/shared/text.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0)) await dispose(); });
function required<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error('Missing variant fixture value');
  return value;
}
function fixture(count = 1) {
  const directory = mkdtempSync(join(tmpdir(), 'ore-variants-')), filename = join(directory, 'chat.sqlite');
  let store = openStoryStore(filename);
  store.saveLibrary(store.libraryRevision(), 'prompts', compactPrompt, 'default');
  const calls: RequestPreview[] = [];
  let output = 'Alternative B.', reasoning = '', fail = false, hold = false, release: (() => void) | undefined;
  const provider: Provider = { async stream(request, _key, _signal, onText, onReasoning) {
    calls.push(request);
    if (fail) throw new Error('synthetic upstream failure with secret');
    const text = request.body.model === 'summary' ? 'Mira owns the key.' : output;
    onText(text);
    if (reasoning) onReasoning?.(reasoning);
    if (hold) await new Promise<void>(resolve => { release = resolve; });
    return { finishReason: 'stop', usage: { inputTokens: 9, outputTokens: 3, totalTokens: 12 } };
  } };
  store.saveSettings(store.snapshot().revision, { name: 'Story', endpoint: 'http://localhost/v1', model: 'story', contextWindow: 100_000, maxOutputTokens: 1000, customParameters: {} }, store.snapshot().settings, 'synthetic-variant-secret');
  seedTranscript(store, store.snapshot().revision, 'main', Array.from({ length: count }, (_, index) => ({ user: `Input ${index}. ${'Old scene detail. '.repeat(count > 1 ? 30 : 0)}`, assistant: index === count - 1 ? 'Original A.' : `Earlier response ${index}. ${'More detail. '.repeat(30)}`, complete: true })));
  let coordinator = new GenerationCoordinator(store, provider);
  const state = () => store.snapshot();
  const regen = (requestId = randomUUID(), guidance?: string, includePreviousSwipes?: boolean) => coordinator.regenerate(state().revision, requestId, required(state().turns.at(-1)).id, 'main', { guidance, includePreviousSwipes }).generationId;
  const extend = (requestId = randomUUID()) => coordinator.continueResponse(state().revision, requestId, required(state().turns.at(-1)).id, 'main').generationId;
  const idle = async () => { await expect.poll(() => state().generations[0]?.status, { timeout: 5000 }).not.toBe('running'); };
  const select = (id: string, turnId = required(state().turns.at(-1)).id) => store.selectVariant(state().revision, turnId, id, 'main');
  cleanup.push(async () => { release?.(); await coordinator.shutdown(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { get store() { return store; }, get coordinator() { return coordinator; }, filename, calls, state, regen, extend, idle, select,
    output(value: string, thoughts = '') { output = value; reasoning = thoughts; },
    fail(value = true) { fail = value; }, hold() { hold = true; }, release() { hold = false; release?.(); },
    async reopen() { release?.(); await coordinator.shutdown(); store.close(); store = new Store(filename); coordinator = new GenerationCoordinator(store, provider); },
  };
}

describe('continuing a selected response', () => {
  it('keeps existing paragraph breaks and preserves imported line endings at the join', () => {
    expect(appendContinuation('First reply.\r\n\r\n', 'Next paragraph.')).toBe('First reply.\r\n\r\nNext paragraph.');
    expect(appendContinuation('First reply.\r\n', 'Next paragraph.')).toBe('First reply.\r\n\nNext paragraph.');
    expect(appendContinuation('First reply.\r', 'Next paragraph.')).toBe('First reply.\r\rNext paragraph.');
  });
  it('uses a previous version as the base and places the synthetic input before depth-zero and post-history blocks', async () => {
    const f = fixture();
    f.regen();
    await f.idle();
    const original = required(f.state().turns[0].variants?.[0]);
    f.select(original.id);
    f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt, blocks: [
      ...compactPrompt.blocks, { id: 'after', name: 'After history', kind: 'text', enabled: true, role: 'system', text: 'Post-history instruction.' },
    ] }, 'default');
    f.store.saveAuthorNote('main', { revision: f.state().revision, settings: { prompt: 'Author note.', depth: 0, role: 'system' } });
    const before = f.state(), requestId = randomUUID();
    f.output('\n\nThe door opens.\n');
    const id = f.extend(requestId);
    expect(f.coordinator.continueResponse(before.revision, requestId, before.turns[0].id, 'main').generationId).toBe(id);
    expect(f.state().turns).toEqual(before.turns);
    await f.idle();
    const after = f.state(), target = after.turns[0];
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1].body.messages.slice(-5)).toEqual([
      { role: 'user', content: before.turns[0].user.text },
      { role: 'assistant', content: 'Original A.' },
      { role: 'user', content: continuationInstruction },
      { role: 'system', content: 'Author note.' },
      { role: 'system', content: 'Post-history instruction.' },
    ]);
    expect(f.calls[1].coverage).toEqual([sourceOf(before.turns[0])]);
    expect(after.turns).toHaveLength(1);
    expect(target).toMatchObject({ id: before.turns[0].id, complete: true, user: before.turns[0].user });
    expect(target.variants?.map(variant => variant.text)).toEqual(['Original A.', 'Alternative B.', 'Original A.\n\nThe door opens.']);
    expect(target.assistant.variantId).toBe(target.variants?.[2].id);
    expect(after.generations[0]).toMatchObject({ kind: 'continuation', status: 'succeeded', partialText: 'The door opens.', request: f.calls[1] });
    expect(() => validateContent(f.store.sqlite)).not.toThrow();

    const copy = { revision: after.revision, requestId: randomUUID(), name: 'Copy' };
    const source = f.store.forkSource('main', copy);
    const copied = f.store.commitBranch('main', copy, source, source.snapshot.context);
    const copyState = f.store.snapshot(copied);
    expect(copyState.turns[0].variants?.map(variant => variant.text)).toEqual(target.variants?.map(variant => variant.text));
    expect(copyState.generations[0].request?.body).toEqual(f.calls[1].body);
    expect(f.store.generation(copyState.generations[0].id)?.continuationVariantId).toBe(copyState.turns[0].variants?.[0].id);
    expect(() => validateContent(f.store.sqlite)).not.toThrow();

    f.coordinator.start(after.revision, randomUUID(), 'I step back.');
    await f.idle();
    expect(f.calls[2].body.messages).toContainEqual({ role: 'assistant', content: 'Original A.\n\nThe door opens.' });
    expect(f.calls[2].body.messages).not.toContainEqual({ role: 'user', content: continuationInstruction });
  });

  it('preserves the selected reply on cancellation, restart, blank output and overflow', async () => {
    const f = fixture(), original = f.state().turns[0];
    f.hold();
    f.output('Partial addition.', 'Unfinished reasoning.');
    const cancelled = f.extend();
    await expect.poll(() => f.state().generations[0].partialText).toBe('Partial addition.');
    expect(f.coordinator.reasoningText(cancelled)).toBe('Unfinished reasoning.');
    expect(() => f.extend()).toThrow('current response');
    f.coordinator.cancel(cancelled);
    f.release();
    expect(f.state().turns[0]).toEqual(original);
    expect(f.state().generations[0]).toMatchObject({ status: 'cancelled', partialText: '', reasoningText: '', request: f.calls[0] });

    const revision = f.state().revision, requestId = randomUUID();
    const { id } = f.store.beginCompletedResponse(revision, requestId, original.id, 'main', 'continuation');
    f.store.checkpoint(id, 'Interrupted addition.');
    const calls = f.calls.length;
    await f.reopen();
    expect(f.coordinator.continueResponse(revision, requestId, original.id, 'main').generationId).toBe(id);
    expect(f.calls).toHaveLength(calls);
    expect(f.state().generations[0]).toMatchObject({ status: 'interrupted', partialText: 'Interrupted addition.', errorMessage: { key: 'continue.interrupted' } });
    expect(f.state().generations.find(generation => generation.id === cancelled)).toMatchObject({
      status: 'cancelled', partialText: '', reasoningText: '', request: f.calls[0],
    });

    for (const [text, key] of [[' \n ', 'continue.empty_response'], ['x'.repeat(100_000), 'continue.reply_too_long']]) {
      f.output(text);
      f.extend();
      await f.idle();
      expect(f.state().generations[0]).toMatchObject({ status: 'failed', errorMessage: { key } });
      expect(f.state().turns[0]).toEqual(original);
    }
  });

  it('prepares earlier history without compacting the continuation target at a zero minimum tail', async () => {
    const f = fixture(3), before = f.state(), target = before.turns[2];
    const connection = required(before.connection);
    const summaryId = f.store.saveLibrary(f.store.libraryRevision(), 'connections', { ...connection, name: 'Memory', model: 'summary' });
    const contextPresetId = f.store.saveLibrary(f.store.libraryRevision(), 'contexts', { ...defaultContextPreset, connectionId: summaryId, batchSize: 1, minTail: 0 });
    f.store.saveSettings(before.revision, connection, { ...before.settings, targetInputTokens: 260, contextPresetId });
    f.extend();
    await f.idle();
    const after = f.state();
    expect(after.generations[0].status, after.generations[0].error ?? '').toBe('succeeded');
    expect(after.context.archivedTurnIds).toEqual(before.turns.slice(0, 2).map(turn => turn.id));
    const summaries = f.calls.filter(call => call.body.model === 'summary');
    expect(summaries).toHaveLength(2);
    for (const summary of summaries) {
      expect(summary.coverage.some(source => source.turnId === target.id)).toBe(false);
      expect(JSON.stringify(summary.body)).not.toContain(continuationInstruction);
    }
    expect(f.calls.at(-1)?.history?.verbatimTurnIds).toEqual([target.id]);
    expect(f.calls.at(-1)?.body.messages).toContainEqual({ role: 'assistant', content: target.assistant.text });
    expect(f.calls.at(-1)?.body.messages).toContainEqual({ role: 'user', content: continuationInstruction });
  });

  it('drops older whole turns in recent-history mode and fails before transport if the target cannot fit', async () => {
    const f = fixture(3), before = f.state(), target = before.turns[2];
    const connection = required(before.connection);
    f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt,
      blocks: compactPrompt.blocks.filter(block => block.id !== 'summary'),
    }, 'default');
    f.store.saveSettings(f.state().revision, connection, { ...before.settings, targetInputTokens: 260 });
    f.extend();
    await f.idle();
    expect(f.state().generations[0]).toMatchObject({ kind: 'continuation', status: 'succeeded' });
    expect(f.calls[0].history).toEqual({ mode: 'recent', verbatimTurnIds: [target.id] });
    expect(f.calls[0].body.messages.slice(-3)).toEqual([
      { role: 'user', content: target.user.text },
      { role: 'assistant', content: target.assistant.text },
      { role: 'user', content: continuationInstruction },
    ]);
    const current = f.state();
    f.store.saveSettings(current.revision, connection, { ...current.settings, targetInputTokens: 20 });
    f.extend();
    await f.idle();
    expect(f.state().generations[0]).toMatchObject({ kind: 'continuation', status: 'failed', request: null });
    expect(f.calls).toHaveLength(1);
    expect(f.state().turns).toEqual(current.turns);
  });

  it('rejects an archived target until recent-history mode can include its original', async () => {
    const f = fixture(), before = f.state(), target = before.turns[0], connection = required(before.connection);
    f.store.editPart(before.revision, target.id, 'assistant', 'The keeper considers the keys. '.repeat(100));
    const summaryId = f.store.saveLibrary(f.store.libraryRevision(), 'connections', { ...connection, name: 'Memory', model: 'summary' });
    const contextPresetId = f.store.saveLibrary(f.store.libraryRevision(), 'contexts', { ...defaultContextPreset, connectionId: summaryId, batchSize: 1, minTail: 0 });
    f.store.saveSettings(f.state().revision, connection, { ...before.settings, targetInputTokens: 120, contextPresetId });
    const { jobId } = f.coordinator.context.start('main', f.state().revision, randomUUID(), 'prepare');
    await expect.poll(() => f.store.contexts.job(jobId).status).toBe('succeeded');
    expect(f.state().context.archivedTurnIds).toEqual([target.id]);
    expect(() => f.extend()).toThrow('archived in memory');
    expect(f.calls).toHaveLength(1);

    f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt,
      blocks: compactPrompt.blocks.filter(block => block.id !== 'summary'),
    }, 'default');
    const recent = f.state();
    f.store.saveSettings(recent.revision, connection, { ...recent.settings, targetInputTokens: 2_000 });
    f.extend();
    await f.idle();
    expect(f.state().generations[0].status).toBe('succeeded');
    expect(f.calls[1].history?.verbatimTurnIds).toEqual([target.id]);
    expect(f.state().context.archivedTurnIds).toEqual([target.id]);
  });

  it('upgrades a populated schema 18 with preserved replies, attempts and request bodies', async () => {
    const f = fixture();
    f.regen();
    await f.idle();
    const before = f.state();
    removeContinuationSchema(f.store.sqlite);
    f.store.sqlite.pragma('user_version = 18');
    await f.reopen();
    expect(f.store.sqlite.pragma('user_version', { simple: true })).toBe(databaseSchemaVersion);
    expect(f.state()).toEqual(before);
    expect(f.store.sqlite.pragma('foreign_key_check')).toEqual([]);
    f.extend();
    await f.idle();
    expect(f.state().generations[0]).toMatchObject({ kind: 'continuation', status: 'succeeded' });
  });
});

describe('durable response variants', () => {
  it('keeps exact equal generated text on the same content baseline and rejects a delayed stale result', async () => {
    const f = fixture(), original = f.state().turns[0];
    f.output(original.assistant.text); f.regen(); await f.idle();
    expect(f.state().turns[0].variants).toHaveLength(2);
    expect(f.state().turns[0].assistant.sourceRevision).toBe(original.assistant.sourceRevision);
    const selected = f.state().turns[0];
    f.output('Delayed different response'); f.hold(); f.regen();
    await expect.poll(() => f.state().generations[0].partialText).toBe('Delayed different response');
    // Simulate an intervening revision at the commit boundary, bypassing UI locks.
    f.store.bumpRevision(); f.release(); await f.idle();
    expect(f.state().generations[0].status).toBe('failed');
    expect(f.state().turns[0]).toEqual(selected);
  });
  it('regenerates only the latest turn, frames its previous response as an alternative, selects atomically and preserves per-variant history', async () => {
    const f = fixture(2), before = f.state(), target = before.turns[1], original = required(target.variants?.[0]);
    const requestId = randomUUID(), id = f.regen(requestId);
    expect(f.coordinator.regenerate(before.revision, requestId, target.id, 'main').generationId).toBe(id);
    expect(f.state().turns[1]).toEqual(target);
    await f.idle();
    const after = f.state(), replacement = required(after.turns[1].variants?.[1]);
    expect(after.turns).toHaveLength(2);
    expect(after.turns[1].complete).toBe(true);
    expect(after.turns[1].assistant).toMatchObject({ text: 'Alternative B.', variantId: replacement.id });
    expect(replacement.generationId).toBe(id);
    expect(after.generations[0].usage).toEqual({ inputTokens: 9, outputTokens: 3, totalTokens: 12 });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].body.messages.slice(-2)).toEqual([
      { role: 'user', content: target.user.text },
      { role: 'user', content: [framing.before, '1. Original A.', framing.after].join('\n\n') },
    ]);
    expect(f.calls[0].coverage.at(-1)).toMatchObject({ complete: false });
    expect(() => f.coordinator.regenerate(after.revision, randomUUID(), before.turns[0].id, 'main')).toThrow('latest completed');
    f.select(original.id);
    expect(f.state().turns[1].assistant.text).toBe('Original A.');
    expect(f.state().turns[1].assistant.revision).toBeGreaterThan(after.turns[1].assistant.revision);
    expect(f.state().turns[1].assistant.sourceRevision).toBe(target.assistant.sourceRevision);
    f.select(replacement.id);
    expect(f.state().generations[0].request).toEqual(after.generations[0].request);
    await f.reopen();
    expect(f.state().turns[1]).toEqual({ ...after.turns[1], assistant: { ...after.turns[1].assistant, revision: after.turns[1].assistant.revision + 2 } });
    expect(JSON.stringify(f.state())).not.toContain('synthetic-variant-secret');
    expect(f.store.sqlite.pragma('foreign_key_check')).toEqual([]);
  });

  it('uses edited alternatives in swipe order and literal attempt guidance after the depth-zero note', async () => {
    const f = fixture();
    f.output('Second alternative.', 'Private reasoning.'); f.regen(); await f.idle();
    const turn = f.state().turns[0];
    f.store.editPart(f.state().revision, turn.id, 'assistant', 'Edited B. {{user}}\n\n![portrait](https://example.test/portrait.png)');
    f.output('Image-only alternative.'); f.regen(); await f.idle();
    f.store.editPart(f.state().revision, turn.id, 'assistant', '![poster](https://example.test/poster.png)');
    f.select(required(turn.variants?.[0]).id);
    f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt,
      regenerationInstructions: { before: 'Options for {{CHAR}}:', after: 'Try again, {{user}}.', guidance: 'Keep {{ Guidance }}' },
      blocks: [...compactPrompt.blocks, { kind: 'text', enabled: true, role: 'assistant', id: 'later', name: 'Later', text: 'Post-history.' }],
    }, 'default');
    f.store.saveAuthorNote('main', { revision: f.state().revision, settings: { prompt: 'Author note.', role: 'system', depth: 0 } });
    f.output('Cancelled fragment.', 'Cancelled reasoning.'); f.hold();
    const cancelled = f.regen();
    await expect.poll(() => f.store.generation(cancelled)?.partialText).toBe('Cancelled fragment.');
    f.coordinator.cancel(cancelled); f.release();
    await expect.poll(() => f.coordinator.hasActiveWork()).toBe(false);
    const before = f.state(), requestId = randomUUID(), guidance = 'the key, {{char}}, {{guidance}} and $&.';
    f.output('They lock the door.');
    const id = f.regen(requestId, guidance);
    expect(f.regen(requestId, guidance)).toBe(id);
    expect(() => f.regen(requestId, 'Different command')).toThrow('identity');
    await f.idle();
    const request = required(f.store.generation(id)?.request);
    expect(request.body.messages.slice(-4)).toEqual([
      { role: 'user', content: before.turns[0].user.text },
      { role: 'system', content: 'Author note.' },
      { role: 'user', content: 'Options for Character:\n\n1. Original A.\n\n2. Edited B. {{user}}\n\nTry again, You.\n\nKeep ' + guidance },
      { role: 'assistant', content: 'Post-history.' },
    ]);
    const { recordedAt, response, responseReceived, ...assembled } = request;
    expect(assembled).toEqual(f.calls.at(-1));
    expect({ recordedAt, response, responseReceived }).toMatchObject({ recordedAt: expect.any(String), responseReceived: true, response: { finishReason: 'stop' } });
    const exported = prepareTranscriptExport(f.store, tmpdir(), 'main', f.state().revision);
    try {
      expect(readFileSync(exported.source.path, 'utf8').trim().split('\n').slice(1).map(line => JSON.parse(line).mes))
        .toEqual([turn.user.text, 'They lock the door.']);
    } finally { exported.source.cleanup(); }
    f.coordinator.start(f.state().revision, randomUUID(), 'I wait.');
    await f.idle();
    expect(f.calls.at(-1)?.body.messages.slice(-5)).toEqual([
      { role: 'user', content: turn.user.text }, { role: 'assistant', content: 'They lock the door.' },
      { role: 'user', content: 'I wait.' }, { role: 'system', content: 'Author note.' }, { role: 'assistant', content: 'Post-history.' },
    ]);
    expect(f.store.generation(id)?.request).toEqual(request);
  });

  it.each([true, false])('omits the entire action when Messages is disabled or absent (disabled: %s)', async disabled => {
    const f = fixture();
    const blocks = compactPrompt.blocks.flatMap(block => block.id !== 'messages' ? [block] : disabled ? [{ ...block, enabled: false }] : []);
    f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt, blocks }, 'default');
    f.regen(undefined, 'Keep the key.'); await f.idle();
    expect(f.calls[0].body.messages).toEqual([{ role: 'system', content: defaultInstructions }]);
  });

  it.each([0, 2])('keeps only safe summary coverage when regenerating without Messages (initial tail: %i)', async minTail => {
    const f = fixture(4);
    const connection = required(f.state().connection);
    const memory = f.store.saveLibrary(f.store.libraryRevision(), 'connections', { ...connection, name: 'Memory', model: 'summary' });
    const preset = { ...defaultContextPreset, connectionId: memory, batchSize: 2, minTail };
    const contextPresetId = f.store.saveLibrary(f.store.libraryRevision(), 'contexts', preset);
    f.store.saveSettings(f.state().revision, connection, { ...f.state().settings, contextPresetId, memoryMode: 'maximum' });
    f.coordinator.context.start('main', f.state().revision, randomUUID(), 'prepare');
    await expect.poll(() => f.coordinator.hasActiveWork()).toBe(false);
    const saved = f.state().context;
    expect(saved.archivedTurnIds).toHaveLength(4 - minTail);
    if (!minTail) f.store.saveLibrary(f.store.libraryRevision(), 'contexts', { ...preset, minTail: 2 }, contextPresetId);
    const blocks = compactPrompt.blocks.filter(block => block.id !== 'messages');
    f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt, blocks }, 'default');
    f.regen(undefined, undefined, false);
    await f.idle();
    expect(f.calls.slice(saved.selected.length).map(request => request.body.messages)).toEqual([[
      { role: 'system', content: defaultInstructions },
      { role: 'system', content: '[Memory L1, turns 1–2]\nMira owns the key.' },
    ]]);
    expect(f.state().context.selected).toEqual(saved.selected);
  });

  it.each([true, false])('rejects required alternatives and guidance that exceed capacity before story dispatch (managed: %s)', async managed => {
    const f = fixture(3);
    const before = f.state(), target = before.turns[2], connection = required(before.connection);
    const memory = f.store.saveLibrary(f.store.libraryRevision(), 'connections', { ...connection, name: 'Memory', model: 'summary' });
    const contextPresetId = f.store.saveLibrary(f.store.libraryRevision(), 'contexts', { ...defaultContextPreset, connectionId: memory, batchSize: 1, minTail: 0 });
    if (!managed) f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt, blocks: compactPrompt.blocks.filter(block => block.id !== 'summary') }, 'default');
    f.store.saveSettings(f.state().revision, connection, { ...before.settings, targetInputTokens: 400, contextPresetId });
    const guidance = 'Keep the distinct iron key. '.repeat(300);
    f.regen(undefined, guidance); await f.idle();
    expect(f.state().generations[0]).toMatchObject({ status: 'failed', request: null, error: expect.stringMatching(/input|capacity|target/i) });
    expect(f.calls.filter(call => call.body.model === 'story')).toEqual([]);
    expect(f.state().turns[2]).toEqual(target);
    if (managed) expect(f.calls.length).toBeGreaterThan(0);
    for (const call of f.calls) {
      expect(call.coverage.map(source => source.turnId)).not.toContain(target.id);
      expect(JSON.stringify(call.body)).not.toMatch(/distinct iron key|Original A|meaningfully different/);
    }
  });

  it.each([true, false])('fits the edited input alone when saved swipes exceed the target (managed: %s)', async managed => {
    const f = fixture(), before = f.state(), current = before.turns[0], connection = required(before.connection);
    f.store.editPart(before.revision, current.id, 'assistant', 'A long discarded answer. '.repeat(400));
    f.store.editPart(f.state().revision, current.id, 'user', 'I left the key behind.');
    const blocks = compactPrompt.blocks.filter(block => managed || block.id !== 'summary');
    f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt, blocks }, 'default');
    const contextPresetId = f.store.saveLibrary(f.store.libraryRevision(), 'contexts', defaultContextPreset);
    f.store.saveSettings(f.state().revision, connection, { ...before.settings, targetInputTokens: 140, contextPresetId });
    const target = f.state();
    f.regen(); await f.idle();
    expect(f.state().generations[0]).toMatchObject({ status: 'failed', request: null });
    expect(f.calls).toHaveLength(0);
    const jobs = f.state().context.jobs.length;
    const id = randomUUID(), attempt = f.regen(id, undefined, false);
    await f.idle();
    expect(f.state().generations[0]).toMatchObject({ id: attempt, status: 'succeeded' });
    expect(f.state().context.jobs.filter(job => job.generationId === attempt)).toHaveLength(0);
    expect(f.state().context.jobs.length).toBe(jobs);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].body.messages).toEqual([
      { role: 'system', content: defaultInstructions }, { role: 'user', content: 'I left the key behind.' },
    ]);
    expect(f.state().turns[0].variants?.[0]).toEqual(target.turns[0].variants?.[0]);
    await f.reopen();
    expect(f.regen(id, undefined, false)).toBe(attempt);
    expect(() => f.regen(id)).toThrow('identity');
    expect(f.calls).toHaveLength(1);
    expect(f.store.generation(attempt)?.request).toEqual({ ...f.calls[0], recordedAt: expect.any(String),
      responseReceived: true, response: expect.objectContaining({ finishReason: 'stop' }) });
  });

  it('reserves the action before choosing the recent-history suffix', async () => {
    const f = fixture(3), before = f.state(), current = before.turns[2];
    f.store.saveLibrary(f.store.libraryRevision(), 'prompts', { ...compactPrompt, blocks: compactPrompt.blocks.filter(block => block.id !== 'summary') }, 'default');
    f.store.saveSettings(f.state().revision, required(before.connection), { ...before.settings, targetInputTokens: 400 });
    const guidance = 'Keep the bell. '.repeat(30);
    f.regen(undefined, guidance); await f.idle();
    expect(f.state().generations[0].status).toBe('succeeded');
    const [request] = f.calls;
    expect(request.history).toEqual({ mode: 'recent', verbatimTurnIds: [current.id] });
    expect(request.body.messages).toEqual([
      { role: 'system', content: defaultInstructions }, { role: 'user', content: current.user.text },
      { role: 'user', content: [framing.before, '1. Original A.', framing.after,
        'Follow the player’s guidance for this version, including any parts they want to keep: ' + guidance].join('\n\n') },
    ]);
  });

  it('counts an unselected swipe at the exact physical boundary and rejects one token less', async () => {
    const f = fixture();
    f.output('An unselected long route through the marsh. '.repeat(60)); f.regen(); await f.idle();
    const [turn] = f.state().turns;
    f.select(required(turn.variants?.[0]).id);
    // Keep the variant set identical across measurements by failing the accepted provider calls.
    f.fail(); f.regen(undefined, '   '); await f.idle();
    const measured = required(f.calls.at(-1)), before = f.state(), base = required(before.connection);
    expect(measured.body.messages.at(-1)).toEqual({ role: 'user',
      content: [framing.before, '1. Original A.', '2. ' + required(turn.variants?.[1]).text, framing.after].join('\n\n') });
    const window = measured.budget.inputTokens + base.maxOutputTokens;
    f.store.saveSettings(before.revision, { ...base, contextWindow: window }, before.settings);
    f.regen(); await f.idle();
    expect(f.calls).toHaveLength(3);
    expect(f.calls[2].body.messages).toEqual(measured.body.messages);
    f.store.saveSettings(f.state().revision, { ...base, contextWindow: window - 1 }, before.settings);
    f.regen(); await f.idle();
    expect(f.state().generations[0]).toMatchObject({ status: 'failed', request: null, error: expect.stringMatching(/context window/i) });
    expect(f.calls).toHaveLength(3);
    expect(f.state().turns).toEqual(before.turns);
  });

  it('keeps the selected response on failure, empty output, cancellation, late completion and restart', async () => {
    const f = fixture(), original = f.state().turns[0];
    f.fail(); f.regen(); await f.idle();
    expect(f.state().turns[0]).toEqual(original);
    expect(JSON.stringify(f.state())).not.toContain('upstream failure with secret');
    f.fail(false); f.output('  '); f.regen(); await f.idle();
    expect(f.state().generations[0].status).toBe('failed');
    expect(f.state().turns[0]).toEqual(original);
    f.output('Late B.'); f.hold(); const id = f.regen();
    await expect.poll(() => f.state().generations[0].partialText).toBe('Late B.');
    expect(() => f.select(required(original.variants?.[0]).id)).toThrow('current response');
    expect(() => f.coordinator.start(f.state().revision, randomUUID(), 'Another turn')).toThrow('current response');
    f.coordinator.cancel(id); f.release();
    await f.idle(); await f.reopen();
    expect(f.state().turns[0]).toEqual(original);
    // Simulate a process interruption using a persisted running command and no dispatch.
    f.store.beginRegeneration(f.state().revision, randomUUID(), original.id, 'main');
    const count = f.calls.length;
    await f.reopen();
    expect(f.state().generations[0]).toMatchObject({ status: 'interrupted', errorMessage: { key: 'outcome.regenerationInterrupted' } });
    expect(f.calls).toHaveLength(count);
    expect(f.state().turns[0]).toEqual(original);
    f.regen(); await f.idle();
    expect(f.state().turns[0].variants).toHaveLength(2);
  });

  it('keeps variants after new turns, protects revisions and chat ownership, and deletes them with the turn', async () => {
    const f = fixture(); f.regen(); await f.idle();
    const target = f.state().turns[0], a = required(target.variants?.[0]), b = required(target.variants?.[1]);
    f.coordinator.start(f.state().revision, randomUUID(), 'Later input'); await f.idle();
    const later = f.state().turns[1];
    f.select(a.id, target.id);
    expect(f.state().turns[1]).toEqual(later);
    expect(() => f.store.selectVariant(0, target.id, b.id, 'main')).toThrow('changed on another device');
    expect(() => f.select(required(later.variants?.[0]).id, target.id)).toThrow('not available');
    const other = f.store.createChat({ title: 'Independent', targetInputTokens: 32000, connectionId: null, promptId: 'default', characterId: null, personaId: null });
    expect(() => f.store.selectVariant(f.store.snapshot(other).revision, target.id, b.id, other)).toThrow('not available');
    const revision = f.state().revision;
    f.select(a.id, target.id); expect(f.state().revision).toBe(revision);
    f.store.deleteTurn(revision, target.id);
    expect(f.store.sqlite.prepare('SELECT * FROM response_variants WHERE turn_id = ?').all(target.id)).toEqual([]);
    expect(f.state().generations.some(generation => generation.turnId === target.id)).toBe(false);
  });

  it('rolls back response selection and the generated variant if a completion write fails', async () => {
    const f = fixture(), original = f.state().turns[0];
    f.store.sqlite.exec("CREATE TRIGGER reject_variant BEFORE INSERT ON response_variants BEGIN SELECT RAISE(ABORT, 'synthetic variant write failure'); END");
    f.regen(); await f.idle();
    expect(f.state().generations[0].status).toBe('failed');
    expect(f.state().turns[0]).toEqual(original);
    f.store.sqlite.exec('DROP TRIGGER reject_variant');
    f.regen(); await f.idle(); expect(f.state().turns[0].variants).toHaveLength(2);
  });

  it.each([false, true])('reconstructs an archived latest turn and restores memory on A → B → A (manual: %s)', async manual => {
    const f = fixture(12);
    const ending = required(f.state().turns.at(-1));
    f.store.editPart(f.state().revision, ending.id, 'user', 'Regenerate input');
    f.store.editPart(f.state().revision, ending.id, 'assistant', 'Original A. ' + 'A long scene ending. '.repeat(300));
    const connectionId = f.store.saveLibrary(f.store.libraryRevision(), 'connections', { name: 'Summary', endpoint: 'http://localhost/v1', model: 'summary', contextWindow: 100000, maxOutputTokens: 1000, customParameters: {} });
    const preset = f.store.saveLibrary(f.store.libraryRevision(), 'contexts', { ...defaultContextPreset, connectionId, minTail: 0, batchSize: 2, promotionGroup: 2, retainedPerLevel: 0 });
    f.store.updateChat(f.state().revision, 'main', { title: 'Archived variants', connectionId: 'main', promptId: 'default', characterId: null, personaId: null, targetInputTokens: 400, contextPresetId: preset });
    const jobId = f.coordinator.context.start('main', f.state().revision, randomUUID(), 'prepare').jobId;
    await expect.poll(() => f.store.contexts.job(jobId).status, { timeout: 5000 }).toBe('succeeded');
    if (manual) {
      const state = f.state();
      const target = required(state.turns.at(-1));
      const consumer = required(state.context.selected.map(ref => state.context.summaries.find(node => refKey(node) === refKey(ref)))
        .find(node => node?.turns.some(source => source.turnId === target.id)));
      f.store.contexts.editSummary('main', state.revision, consumer, 'Manual correction for the ending.');
    }
    f.store.updateChat(f.state().revision, 'main', { ...f.state().settings, connectionId: 'main', promptId: 'default',
      characterId: null, personaId: null, contextPresetId: preset, targetInputTokens: 2_500 });
    const before = f.state(), target = required(before.turns.at(-1)), steps = f.store.contexts.steps(jobId);
    expect(before.context.archivedTurnIds).toContain(target.id);
    f.regen(); await f.idle();
    expect(f.state().generations[0], JSON.stringify(f.state().generations[0])).toMatchObject({ status: 'succeeded' });
    expect(f.state().context.selected).toEqual(before.context.selected);
    expect(f.state().context.archivedTurnIds).toEqual(before.context.archivedTurnIds);
    expect(staleSummaries(f.state().turns, f.state().context).size).toBeGreaterThan(0);
    const modelCalls = f.calls.length;
    f.select(required(target.variants?.[0]).id);
    expect(f.calls).toHaveLength(modelCalls);
    expect(staleSummaries(f.state().turns, f.state().context).size).toBe(0);
    // Browsing and switching do not rewrite historical preparation inputs.
    expect(f.store.contexts.steps(jobId)).toEqual(steps);
    if (manual) {
      expect(f.state().context.summaries.find(node => node.manual)?.text).toBe('Manual correction for the ending.');
      expect(JSON.stringify(f.calls.filter(call => call.body.model !== 'summary').at(-1)?.body)).not.toContain('Manual correction for the ending.');
    }
  });
});

it.each([false, true])('upgrades populated schema 10 atomically and preserves legacy provenance (rollback: %s)', async failMigration => {
  const f = fixture(2);
  f.coordinator.start(f.state().revision, randomUUID(), 'A generated turn'); await f.idle();
  const completed = f.state();
  const generatedTurn = required(completed.turns.at(-1));
  f.store.editPart(f.state().revision, generatedTurn.id, 'assistant', 'An edited generated response');
  const memory: SummaryNode = { id: 'legacy-memory', revision: 0, level: 1, text: 'Prior scene.', turns: completed.turns.slice(0, 2).map(sourceOf), children: [], prior: [], approved: true, manual: false, createdAt: '' };
  f.store.sqlite.prepare('INSERT INTO summaries(id, revision, chat_id, data) VALUES (?, ?, ?, ?)').run(memory.id, 0, 'main', JSON.stringify(memory));
  f.store.sqlite.prepare('INSERT INTO context_states(chat_id, revision, data) VALUES (?, ?, ?)').run('main', 3, JSON.stringify({ selected: [{ id: memory.id, revision: 0 }], archivedTurnIds: memory.turns.map(source => source.turnId) }));
  const pending = f.store.begin(f.state().revision, randomUUID(), 'An unresolved turn');
  f.store.finish(pending.id, 'failed', 'Partial text', 'Synthetic failure');
  const before = f.state();
  await f.coordinator.shutdown();
  const { removeVariantSchema, legacyRows } = await import('./support/legacy-variants.js');
  removeVariantSchema(f.store.sqlite);
  f.store.sqlite.pragma('user_version = 10');
  const tables = ['turns', 'generations', 'chats', 'credentials', 'summaries', 'context_states'];
  const records = Object.fromEntries(tables.map(table => [table, legacyRows(f.store.sqlite, table)]));
  if (failMigration) f.store.sqlite.exec("CREATE TRIGGER reject_variant_migration BEFORE UPDATE ON turns BEGIN SELECT RAISE(ABORT, 'synthetic migration failure'); END");
  f.store.close();
  if (failMigration) {
    expect(() => new Store(f.filename)).toThrow('synthetic migration failure');
    const db = new Database(f.filename);
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(10);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'response_variants'").get()).toBeUndefined();
      expect(Object.fromEntries(tables.map(table => [table, legacyRows(db, table)]))).toEqual(records);
      db.exec('DROP TRIGGER reject_variant_migration');
    } finally { db.close(); }
  }
  await f.reopen();
  const after = f.state();
  expect(f.store.sqlite.pragma('user_version', { simple: true })).toBe(databaseSchemaVersion);
  expect(Object.fromEntries(tables.map(table => [table, legacyRows(f.store.sqlite, table)]))).toEqual(records);
  expect(after.turns.map(turn => ({ id: turn.id, complete: turn.complete, user: turn.user, text: turn.assistant.text, revision: turn.assistant.revision })))
    .toEqual(before.turns.map(turn => ({ id: turn.id, complete: turn.complete, user: turn.user, text: turn.assistant.text, revision: turn.assistant.revision })));
  expect(after.turns.slice(0, -1).every(turn => turn.variants?.length === 1 && turn.assistant.sourceRevision === turn.assistant.revision)).toBe(true);
  expect(after.turns.at(-1)?.variants).toEqual([]);
  expect(after.generations).toEqual(before.generations);
  expect(after.turns[2].variants?.[0].generationId).toBe(before.generations.find(generation => generation.status === 'succeeded')?.id);
  expect(after.context).toEqual(before.context);
  expect(staleSummaries(after.turns, after.context).size).toBe(0);
  expect(after.revision).toBe(before.revision);
  expect(f.store.sqlite.pragma('foreign_key_check')).toEqual([]);
});

describe('handwritten responses', () => {
  it('keeps selected memory intact until a manual alternative becomes active and restores freshness on return', () => {
    const f = fixture(2);
    const first = f.state().turns[0];
    const node: SummaryNode = { id: randomUUID(), revision: 0, level: 1, text: 'The first scene.', turns: [sourceOf(first)],
      children: [], prior: [], approved: true, manual: false, createdAt: '' };
    f.store.sqlite.prepare('INSERT INTO summaries(id, revision, chat_id, data) VALUES (?, ?, ?, ?)').run(node.id, 0, 'main', JSON.stringify(node));
    f.store.sqlite.prepare('INSERT INTO context_states(chat_id, revision, data) VALUES (?, ?, ?)').run('main', 1, JSON.stringify({
      selected: [{ id: node.id, revision: 0 }], archivedTurnIds: [first.id],
    }));
    const stale = () => staleSummaries(f.state().turns, f.state().context).size;
    const saved = f.store.writeManual('main', { requestId: randomUUID(), revision: f.state().revision,
      turnId: first.id, select: false, text: 'Another path.' });
    expect(stale()).toBe(0);
    f.select(saved.variantId, first.id);
    expect(stale()).toBe(1);
    f.select(required(first.assistant.variantId), first.id);
    expect(stale()).toBe(0);
    f.store.writeManual('main', { requestId: randomUUID(), revision: f.state().revision, turnId: first.id, select: true, text: 'Third path.' });
    expect(stale()).toBe(1);
    expect(f.calls).toEqual([]);
  });

  it('adds an unselected version without touching the live reply and keeps memory sources distinct through edit and regeneration', async () => {
    const f = fixture();
    const before = f.state(), first = before.turns[0];
    const input = { requestId: randomUUID(), revision: before.revision, turnId: first.id, select: false, text: '\nA quiet hello.\n' };
    const saved = f.store.writeManual('main', input);
    expect(f.state().turns[0].assistant).toEqual(first.assistant);
    expect(f.state().context).toEqual(before.context);
    expect(f.state().generations).toEqual([]);
    expect(f.state().turns[0].variants).toEqual([first.variants?.[0], expect.objectContaining({
      id: saved.variantId, text: 'A quiet hello.', generationId: null,
    })]);
    expect(f.calls).toEqual([]);
    await f.reopen();
    expect(f.store.writeManual('main', input)).toEqual(saved);
    expect(() => f.store.writeManual('main', { ...input, text: 'Changed' })).toThrow('identity');
    expect(() => f.store.writeManual('main', { ...input, requestId: randomUUID() })).toThrow('changed on another device');
    f.store.editPart(saved.revision, first.id, 'assistant', 'Edited original.');
    f.store.writeManual('main', { ...input, requestId: randomUUID(), revision: f.state().revision, text: 'Another hello.' });
    f.regen(randomUUID(), '', true);
    await f.idle();
    expect(f.calls).toHaveLength(1);
    expect(JSON.stringify(f.calls[0].body.messages)).toContain('A quiet hello.');
    const variants = required(f.state().turns[0].variants);
    expect(variants.map(item => item.text)).toEqual(['Edited original.', 'A quiet hello.', 'Another hello.', 'Alternative B.']);
    expect(new Set(variants.map(item => item.sourceRevision)).size).toBe(4);
    f.select(saved.variantId);
    expect(f.state().turns[0].assistant.text).toBe('A quiet hello.');
    expect(f.calls).toHaveLength(1);
  });

  it('preserves original generated prose, reasoning, later turns and manual provenance in duplicates and retained backups', async () => {
    const f = fixture();
    f.output('A generated answer.', 'Thinking.');
    f.regen(); await f.idle();
    const generated = f.state();
    const first = generated.turns[0];
    const draft = f.store.drafts.save('main', { baseRevision: 0, edit: { editorId: randomUUID(), sequence: 1 }, text: 'Keep this draft.' }).draft;
    f.store.regenerationDrafts.save('main', { baseRevision: 0, turnId: first.id, text: 'Guidance for this turn.' });
    f.store.writeManual('main', { requestId: randomUUID(), revision: generated.revision, assistant: 'An interlude.' });
    expect(f.store.regenerationDrafts.read('main').text).toBe('');
    const later = f.state().turns[1];
    expect(later.user.text).toBe('');
    const written = f.store.writeManual('main', {
      requestId: randomUUID(), revision: f.state().revision, turnId: first.id, text: 'The alternative.', select: true,
    });
    const after = f.state();
    expect(after.turns[0].variants?.slice(0, 2)).toEqual(first.variants);
    expect(after.turns[0].assistant).toMatchObject({ text: 'The alternative.', variantId: written.variantId });
    expect(after.turns[1]).toEqual(later);
    expect(after.generations).toEqual(generated.generations);
    expect(f.store.drafts.read('main')).toEqual(draft);
    const copy = { revision: after.revision, requestId: randomUUID(), name: 'Parallel' };
    const source = f.store.forkSource('main', copy);
    const branch = f.store.commitBranch('main', copy, source, source.snapshot.context);
    const fork = f.store.snapshot(branch);
    expect(fork.turns[0].assistant.variantId).not.toBe(written.variantId);
    expect(fork.turns.map(t => t.assistant.variantId)).toEqual([expect.stringMatching(/^manual-/), expect.stringMatching(/^manual-/)]);
    expect(fork.turns[0].variants?.map(item => item.text)).toEqual(after.turns[0].variants?.map(item => item.text));
    expect(() => validateContent(f.store.sqlite)).not.toThrow();
    expect(f.calls).toHaveLength(1);
  });

  it('requires an explicit pending target, honors operation ownership, and rolls back all writes on failure', () => {
    const f = fixture();
    const running = f.store.begin(f.state().revision, randomUUID(), 'I knock.');
    const pendingTurnId = f.state().turns[1].id;
    const input = { requestId: randomUUID(), revision: f.state().revision, assistant: 'A reply.' };
    expect(() => f.store.writeManual('main', { ...input, pendingTurnId })).toThrow(expect.objectContaining({ code: 'generation_running' }));
    f.store.finish(running.id, 'failed', 'A partial reply.', 'synthetic interruption');
    const before = f.state();
    input.revision = before.revision;
    expect(() => f.store.writeManual('main', input)).toThrow(expect.objectContaining({ code: 'pending_turn' }));
    expect(() => f.store.writeManual('main', { ...input, pendingTurnId: randomUUID() })).toThrow(expect.objectContaining({ code: 'no_pending_turn' }));
    const committed = f.store.writeManual('main', { ...input, pendingTurnId });
    expect(f.state().turns[1]).toMatchObject({ complete: true, user: { text: 'I knock.' }, assistant: { text: 'A reply.' } });
    expect(f.state().generations).toEqual(before.generations);
    const state = f.state();
    const command = { ...input, revision: committed.revision, requestId: randomUUID(), user: 'One more.' };
    f.store.sqlite.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON branch_commands BEGIN SELECT RAISE(ABORT, 'receipt failure'); END");
    expect(() => f.store.writeManual('main', command)).toThrow('receipt failure');
    expect(f.state()).toEqual(state);
    f.store.sqlite.exec('DROP TRIGGER fail_receipt');
    f.store.writeManual('main', command);
    expect(f.state().turns).toHaveLength(3);
    expect(f.calls).toHaveLength(0);
  });
});
