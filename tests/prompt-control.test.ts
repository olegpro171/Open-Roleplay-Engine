import { describe, expect, it } from 'vitest';
import { assembleRequest, estimateInputTokens, managedInputCosts } from '../src/core/prompt.js';
import { sourceOf } from '../src/core/context.js';
import { defaultPrompt, promptSchema, promptWarnings, type PromptBlock, type PromptSources } from '../src/shared/library.js';
import type { ChatSettings, Connection, Turn } from '../src/shared/contracts.js';
import type { ContextState } from '../src/shared/context.js';

const connection: Connection = { name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'synthetic', contextWindow: 10_000, maxOutputTokens: 100, customParameters: {} };
const settings: ChatSettings = { title: 'Control', instructions: '', character: 'A keeper', persona: 'A traveller', targetInputTokens: 5_000 };
const turns: Turn[] = Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, position: i + 1, complete: true,
  user: { id: `u${i}`, revision: 0, text: `User ${i}: ` + 'A brass key. '.repeat(8) },
  assistant: { id: `a${i}`, revision: 0, text: `Assistant ${i}: ` + 'The cellar is locked. '.repeat(9) } }));
const summary = { id: 'saved', revision: 0, level: 1, text: 'SAVED MEMORY', turns: turns.slice(0, 4).map(sourceOf), children: [], prior: [], manual: false, approved: true, createdAt: '' };
const context: ContextState = { revision: 1, selected: [summary], archivedTurnIds: turns.slice(0, 4).map(turn => turn.id), summaries: [summary] };
const fixed: PromptBlock = { id: 'fixed', name: 'Fixed', enabled: true, kind: 'text', role: 'system', text: 'Continue the story.' };
const messages = defaultPrompt.blocks.find(block => block.id === 'messages')!;
const sources = (blocks: PromptBlock[]): PromptSources => ({ prompt: { name: 'Custom', id: 'custom', revision: 0, blocks }, character: null, persona: null });
const request = (blocks: PromptBlock[], targetInputTokens = 5_000, history = turns, state = context) => assembleRequest(connection, { ...settings, targetInputTokens }, history, sources(blocks), state);

describe('explicit prompt control', () => {
  it('identifies generated input labels for translation without changing outgoing text or custom names', () => {
    const draft: Turn = { ...turns[0], id: 'draft', complete: false,
      user: { ...turns[0].user, text: 'Literal draft' } };
    const block: PromptBlock = { id: 'literal', name: 'Unsent input', enabled: true, kind: 'text', role: 'system', text: 'Literal prompt' };
    const resolved = request([block, messages], 5000, [turns[0], draft]);
    expect(resolved.layout?.map(part => part.labelMessage)).toEqual([
      undefined,
      { key: 'diagnostics.turn_input', fallback: 'Turn 1 · input', params: { value: '1' } },
      { key: 'diagnostics.turn_response', fallback: 'Turn 1 · response', params: { value: '1' } },
      { key: 'prompt_peek.unsent_input', fallback: 'Unsent input' },
    ]);
    expect(resolved.layout?.[0].label).toBe(block.name);
    expect(resolved.body.messages).toEqual([
      { role: 'system', content: block.text }, { role: 'user', content: turns[0].user.text },
      { role: 'assistant', content: turns[0].assistant.text }, { role: 'user', content: draft.user.text },
    ]);
  });

  it('replaces the period with a real user message at the exact recent-history budget', () => {
    const input = sources([messages]), greeting = { ...turns[1], user: { ...turns[1].user, text: '![](portrait)' } };
    const history = [turns[0], greeting];
    const options = { turnInstruction: { kind: 'impersonate' as const, draft: '' } };
    const build = (limit: number) => assembleRequest(connection, { ...settings, targetInputTokens: limit }, history, input, undefined, options);
    const full = build(5000);
    expect(full.body.messages.filter(part => part.role === 'user')).toEqual([{ role: 'user', content: turns[0].user.text }]);
    expect(build(full.budget.inputTokens).body).toEqual(full.body);
    const reduced = build(full.budget.inputTokens - 1);
    expect(reduced.body.messages).toEqual([
      { role: 'assistant', content: greeting.assistant.text }, { role: 'user', content: '.' }, full.body.messages.at(-1),
    ]);
    expect(build(reduced.budget.inputTokens - 1).history?.verbatimTurnIds).toEqual([]);
  });

  it.each(['user', 'system'] as const)('measures the period against the selected tail and a %s summary', role => {
    const marker = { ...defaultPrompt.blocks.find(block => block.id === 'summary')!, role };
    const input = sources([marker, messages]);
    const history = turns.map((turn, i) => i < 4 ? turn : { ...turn, user: { ...turn.user, text: ' ' } });
    const instruction = { kind: 'impersonate' as const, draft: '' };
    const costs = managedInputCosts(connection, settings, history, input, undefined, instruction);
    const saved = assembleRequest(connection, settings, history, input, context, { turnInstruction: instruction });
    expect(saved.body.messages.filter(part => part.role === 'user').map(part => part.content)).toEqual([
      role === 'user' ? '[Memory L1 · turns 1–4]\nSAVED MEMORY' : '.',
    ]);
    const memory = saved.layout!.find(entry => entry.kind === 'memory')!;
    expect(costs.tailInput[4] + costs.summaryFrame + memory.tokens).toBe(saved.budget.inputTokens);
    expect(costs.tailInput[0]).toBe(assembleRequest(connection, settings, history, input, undefined, { turnInstruction: instruction }).budget.inputTokens);
  });

  it('starts with explicit base sources and permits empty/missing-marker presets', () => {
    expect(promptSchema.parse({ name: 'Empty', blocks: [] }).blocks).toEqual([]);
    expect(promptWarnings({ name: 'Empty', blocks: [] })).toHaveLength(4);
    expect(() => request([])).toThrow('resolved prompt is empty');
    expect(promptSchema.safeParse({ name: 'Duplicates', blocks: [messages, { ...messages, id: 'second' }] }).success).toBe(false);
  });

  it.each(['absent', 'disabled'] as const)('never injects %s Summary and ignores saved cutoff and stale memory', mode => {
    const summaryMarker: PromptBlock = { id: 'summary', name: 'Summary', kind: 'marker', marker: 'summary', role: 'system', enabled: false };
    const blocks = mode === 'absent' ? [messages] : [summaryMarker, messages];
    const changed = turns.map((turn, i) => i ? turn : { ...turn, user: { ...turn.user, revision: 1 } });
    const resolved = request(blocks, 5_000, changed);
    expect(resolved.body.messages.some(message => message.content.includes(summary.text))).toBe(false);
    expect(resolved.history).toEqual({ mode: 'recent', verbatimTurnIds: changed.map(turn => turn.id) });
    expect(resolved.context).toEqual({ selected: [], archivedTurnIds: [] });
    expect(resolved.body.messages).toContainEqual({ role: 'user', content: turns[0].user.text });
    expect(resolved.warnings).toContain('Summary marker is absent or disabled. Summaries will not be sent.');
    expect(context.selected).toEqual([summary]);
  });

  it('fills the remaining budget with a contiguous suffix of whole turns and counts blocks after Messages', () => {
    const after: PromptBlock = { id: 'after', name: 'After', enabled: true, kind: 'text', role: 'system', text: 'An important closing instruction. '.repeat(6) };
    const budget = estimateInputTokens([...turns.slice(-2).flatMap(turn => [{ role: 'user' as const, content: turn.user.text }, { role: 'assistant' as const, content: turn.assistant.text }]), { role: 'system', content: after.text }]);
    const resolved = request([messages, after], budget);
    expect(resolved.budget.inputTokens).toBe(budget);
    expect(resolved.history?.verbatimTurnIds).toEqual(['t4', 't5']);
    expect(resolved.body.messages.at(-1)).toEqual({ role: 'system', content: after.text });
    expect(resolved.body.messages).toHaveLength(5);
    expect(request([messages, after], budget - 1).history?.verbatimTurnIds).toEqual(['t5']);
    const physical = assembleRequest({ ...connection, contextWindow: budget + 100 }, settings, turns, sources([messages, after]), context);
    expect(physical.history?.verbatimTurnIds).toEqual(['t4', 't5']);
  });

  it('keeps pending input, excludes partial responses, and fails if required input alone cannot fit', () => {
    const pending: Turn = { ...turns[5], id: 'pending', complete: false, assistant: { ...turns[5].assistant, text: 'PARTIAL MUST NOT BE SENT' } };
    const budget = estimateInputTokens([{ role: 'user', content: pending.user.text }]);
    const resolved = request([messages], budget, [...turns.slice(0, 5), pending]);
    expect(resolved.body.messages).toEqual([{ role: 'user', content: pending.user.text }]);
    expect(resolved.history?.verbatimTurnIds).toEqual(['pending']);
    expect(() => request([messages], budget - 1, [...turns.slice(0, 5), pending])).toThrow('exceeds your target');
    const inspected = assembleRequest(connection, { ...settings, targetInputTokens: budget - 1 }, [pending], sources([messages]), context, { validateLimits: false });
    expect(inspected.body.messages[0].content).toBe(pending.user.text);
  });

  it('does not skip an oversized recent turn to include older ones or split an exchange', () => {
    const history = [...turns.slice(0, 2), { ...turns[2], user: { ...turns[2].user, text: 'oversized '.repeat(500) } }];
    const resolved = request([fixed, messages], 200, history);
    expect(resolved.history?.verbatimTurnIds).toEqual([]);
    expect(resolved.body.messages).toHaveLength(1);
  });

  it('inserts only explicitly selected sources, preserving Summary position and role', () => {
    const marker = { ...defaultPrompt.blocks.find(block => block.id === 'summary')!, role: 'assistant' as const };
    const resolved = request([messages, marker]);
    expect(resolved.body.messages.at(-1)).toEqual({ role: 'assistant', content: '[Memory L1 · turns 1–4]\nSAVED MEMORY' });
    expect(resolved.body.messages.filter(message => message.content.includes(summary.text))).toHaveLength(1);
    expect(resolved.history?.verbatimTurnIds).toEqual(['t4', 't5']);
    const onlyMemory = request([marker]);
    expect(onlyMemory.body.messages).toHaveLength(1);
    expect(onlyMemory.history?.verbatimTurnIds).toEqual([]);
    const onlyText = request([fixed]);
    expect(onlyText.body.messages).toHaveLength(1);
    expect(onlyText.body.messages[0].content).not.toContain('keeper');
  });
});

describe('pinned messages', () => {
  const marker = defaultPrompt.blocks.find(block => block.kind === 'marker' && block.marker === 'pinned_messages')!;
  const summaryMarker = defaultPrompt.blocks.find(block => block.id === 'summary')!;
  const preface = 'The user has explicitly indicated that the following messages are important to the story. Pay particular attention to the facts, decisions, promises, and relationships they establish when continuing the current conversation. Read them as excerpts from earlier turns.';

  it('groups original excerpts in branch order at the marker, including archived and overlapping turns', () => {
    const history = turns.map((turn, i) => i === 0 || i === 5 ? { ...turn, pinned: true } : turn);
    const resolved = request([summaryMarker, messages, marker], 5000, history);
    expect(resolved.history?.verbatimTurnIds).toEqual(['t4', 't5']);
    const expected = { role: 'system', content: `${preface}\n\n[Turn 1]\n\nUser:\n${turns[0].user.text}\n\nAssistant:\n${turns[0].assistant.text}\n\n[Turn 6]\n\nUser:\n${turns[5].user.text}\n\nAssistant:\n${turns[5].assistant.text}` };
    expect(resolved.body.messages.at(-1)).toEqual(expected);
    expect(resolved.body.messages.slice(1, -1)).toEqual(turns.slice(-2).flatMap(turn => [
      { role: 'user', content: turn.user.text }, { role: 'assistant', content: turn.assistant.text },
    ]));
    expect(resolved.layout?.at(-1)).toMatchObject({ kind: 'pinned', pinnedSources: [
      { turnId: 't0', ordinal: 1 }, { turnId: 't5', ordinal: 6 },
    ] });
  });

  it('charges the dedicated block before choosing the Summary-off suffix, including any overlapping turn again', () => {
    const history = turns.map((turn, i) => i === 5 ? { ...turn, pinned: true } : turn);
    const block = { role: 'system' as const, content: `${preface}\n\n[Turn 6]\n\nUser:\n${turns[5].user.text}\n\nAssistant:\n${turns[5].assistant.text}` };
    const recent = [{ role: 'user' as const, content: turns[5].user.text }, { role: 'assistant' as const, content: turns[5].assistant.text }];
    const exact = estimateInputTokens([block, ...recent]);
    const resolved = request([marker, messages], exact, history);
    expect(resolved.history?.verbatimTurnIds).toEqual(['t5']);
    expect(resolved.body.messages).toEqual([block, ...recent]);
    expect(resolved.budget.inputTokens).toBe(exact);
    expect(request([marker, messages], exact - 1, history).body.messages).toEqual([block]);
    expect(request([marker, messages], exact - 1, turns).history?.verbatimTurnIds).toContain('t4');
    expect(() => request([marker, messages], estimateInputTokens([block]) - 1, history)).toThrow(/including pinned turns/);
  });

  it.each([{ blocks: [] }, { blocks: [{ ...marker, enabled: false }] }])('leaves ordinary sending intact without an enabled pin marker', ({ blocks }) => {
    const history = [{ ...turns[0], pinned: true }];
    const resolved = request([...blocks, messages], 5000, history);
    expect(resolved.body.messages).toEqual(request([messages], 5000, history).body.messages);
    expect(resolved.warningMessages?.map(warning => warning.key)).toContain('pins.marker_missing');
  });

  it('omits blank parts, filters images, preserves literal macros, and excludes incomplete pins from excerpts', () => {
    const pinned = (turn: Turn, user: string, assistant: string, complete = true) =>
      ({ ...turn, complete, pinned: true, user: { ...turn.user, text: user }, assistant: { ...turn.assistant, text: assistant } });
    const resolved = request([marker, messages], 5000, [
      pinned(turns[0], '', 'An opening.\n\n![display](https://example.test/image.png)'),
      pinned(turns[1], '  The {{char}} key.  ', '   '),
      pinned(turns[2], '![display](https://example.test/image.png)', ''),
      pinned(turns[3], 'Pending input', 'OLD ANSWER', false),
    ]);
    expect(resolved.body.messages[0]).toEqual({ role: 'system', content: `${preface}\n\n[Turn 1]\n\nAssistant:\nAn opening.\n\n[Turn 2]\n\nUser:\n  The {{char}} key.  ` });
    expect(resolved.body.messages.at(-1)).toEqual({ role: 'user', content: 'Pending input' });
    expect(JSON.stringify(resolved.body)).not.toContain('OLD ANSWER');
    expect(promptSchema.safeParse({ name: 'Two pins', blocks: [marker, { ...marker, id: 'again' }] }).success).toBe(false);
    expect(promptSchema.safeParse({ name: 'Two pins', blocks: [marker, { ...marker, id: 'again', enabled: false }] }).success).toBe(true);
  });
});
