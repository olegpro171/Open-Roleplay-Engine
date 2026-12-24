import { restoreSchema28Indexes } from '../src/persistence/legacy-indexes.js';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, test } from 'vitest';
import { databaseSchemaVersion } from '../src/shared/build-info.js';
import { Store } from '../src/persistence/store.js';
import { GenerationCoordinator } from '../src/server/coordinator.js';
import { inspectedReasoning, inspectedRequest } from '../src/persistence/request-history.js';
import type { Provider } from '../src/provider/openai.js';
import type { RequestPreview } from '../src/shared/contracts.js';
import type { TurnEditCommand } from '../src/shared/guidance.js';
import { seedTranscript } from './support/transcript-fixture.js';
import { openStoryStore } from './support/story-fixture.js';
import { defaultAuthorNote } from '../src/shared/author-note.js';
import { summaryRequest } from '../src/core/context-plan.js';
import { countText } from '../src/core/tokens.js';
import { defaultContextPreset } from '../src/shared/context.js';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'ore-guidance-'));
  const path = join(dir, 'story.sqlite');
  let store = openStoryStore(path);
  const connection = { name: 'Chat', model: 'chat-model', endpoint: 'http://localhost/v1', contextWindow: 32000, maxOutputTokens: 512, customParameters: {} };
  store.saveSettings(0, connection, store.chatHeader().settings,'test-secret');
  seedTranscript(store, store.authorNote('main').revision, 'main', [
    { user: 'First input', assistant: 'First answer', complete: true },
    { user: 'Other scene', assistant: 'Other answer', complete: true },
  ]);
  let reply = '{"change":true,"guide":"Terse prose."}', reason: 'length'|'stop' = 'stop';
  let release: (() => void) | undefined, held = false;
  const calls: RequestPreview[] = [];
  const provider: Provider = { async stream(request, key, signal, onText, onReasoning) {
    expect(key).toBe('test-secret');
    calls.push(request);
    onReasoning?.('Considering test-');
    onReasoning?.('secret privately.');
    if (held) {
      await new Promise<void>(resolve => { release = resolve; signal.addEventListener('abort',resolve.bind(null,undefined),{ once: true }); });
    }
    onText(reply);
    return { finishReason: reason, usage: { inputTokens: 24, outputTokens: 8, totalTokens: 32 } };
  } };
  let coordinator = new GenerationCoordinator(store,provider);
  const turn = store.readTurns('main')[0].id;
  function revision() { return store.authorNote('main').revision; }
  const input = (text: string, skipGuidance?: true) => ({ revision: revision(), requestId: randomUUID(), text, skipGuidance });
  const start = (command: TurnEditCommand, part: 'user' | 'assistant' = 'assistant') => coordinator.guidance.editTurn('main', turn, part, command);
  const settle = (status: string) => expect.poll(() => store.guidance.outcome('main')?.status).toBe(status);
  function manual(text: string, session = randomUUID(), chat = 'main') {
    const current = store.authorNote(chat);
    return store.saveAuthorNote(chat, { revision: current.revision, settings: { ...current.settings, guidance: text } }, session);
  }
  function setLearning(automaticGuidanceEnabled: boolean, chat = 'main') {
    const current = store.authorNote(chat);
    return store.saveAuthorNote(chat, { revision: current.revision, settings: { ...current.settings, automaticGuidanceEnabled } });
  }
  async function reopen(legacyVersion?: 21 | 23 | 24) {
    await coordinator.shutdown(); store.close();
    if (legacyVersion) {
      const legacy = new Database(path);
      restoreSchema28Indexes(legacy);
      legacy.exec('DROP TABLE regeneration_drafts; DROP TABLE cache_resets; DROP TABLE cache_events; ALTER TABLE context_steps DROP COLUMN reasoning_text; ALTER TABLE guidance_operations DROP COLUMN reasoning_text');
      if (legacyVersion === 21) legacy.exec('DROP TABLE builtin_presets; DROP TABLE guidance_versions; DROP TABLE guidance_operations');
      else if (legacyVersion === 23) legacy.exec('ALTER TABLE guidance_operations DROP COLUMN notice_dismissed');
      legacy.pragma(`user_version=${legacyVersion}`);
      legacy.close();
    }
    store = new Store(path); coordinator = new GenerationCoordinator(store, provider);
  }
  cleanup.push(async () => { await coordinator.shutdown(); store.close(); rmSync(dir,{ recursive: true,force: true }); });
  return { turn, revision, input, start, settle, calls, manual, setLearning, reopen, connection, get store() { return store; },
    get coordinator() { return coordinator; }, result(text: string, finish: typeof reason = 'stop') { reply = text; reason = finish; },
    hold() { held = true; }, release() { held = false; release?.(); } };
}

test('includes saved Automatic guidance requests in the branch request history', async () => {
  const f = fixture();
  f.setLearning(true);
  const edit = f.input('A changed answer');
  f.start(edit);
  await f.settle('updated');
  expect(f.store.sqlite.prepare('SELECT kind,attempt_id,finished FROM cache_events').all()).toEqual([
    { kind: 'guidance', attempt_id: edit.requestId, finished: expect.any(Number) },
  ]);
  const history = () => f.store.requestHistory('main', { page: 1, limit: 10 });
  expect(history().items).toMatchObject([{ id: `guidance:${edit.requestId}`, kind: 'guidance',
    status: 'succeeded', createdAt: expect.any(String), usage: { totalTokens: 32 } }]);
  f.store.sqlite.prepare("UPDATE guidance_operations SET request=json_remove(request, '$.recordedAt')").run();
  expect(history().items[0]?.createdAt).toBeNull();
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0].messageTokens).toEqual(f.calls[0].body.messages.map(message => countText(message.content)));
});

test.each([['stop', 'succeeded'], ['length', 'succeeded']] as const)(
  'reports the %s request independently of applying guidance', async (finish, status) => {
    const f = fixture();
    f.setLearning(true);
    f.result('not JSON with test-secret', finish);
    const edit = f.input('A changed answer');
    f.start(edit);
    await f.settle('failed');
    const history = () => f.store.requestHistory('main', { page: 1, limit: 10 });
    expect(history().items).toMatchObject([{ status, error: status === 'succeeded' ? null : expect.stringMatching(/stream ended/) }]);
    expect(history().items[0]).toMatchObject({ resultStatus: 'rejected', resultError: { key: finish === 'stop' ? 'inspector.guidance_invalid_response' : 'inspector.guidance_length' } });
    expect(f.store.guidance.text('main')).toBe('');
    expect(() => f.store.guidance.compare('main', 1)).toThrow();
    await f.reopen();
    expect(history().items[0]?.status).toBe(status);
    const saved = inspectedRequest(f.store.sqlite, 'main', 'guidance', edit.requestId);
    expect(inspectedReasoning(f.store.sqlite, 'main', 'guidance', edit.requestId)).toBe('Considering … privately.');
    expect(JSON.stringify(saved)).not.toContain('Considering');
    expect(saved?.request.response).toMatchObject({ text: 'not JSON with …', finishReason: finish });
  });

test('learns from the actual selected historical response after an ordinary edit and replays one command once', async () => {
  const f = fixture();
  f.store.saveAuthorNote('main', { revision: f.revision(), settings: { prompt: 'private handwritten direction', depth: 1, role: 'assistant' } });
  f.manual('Keep the fog.');
  f.start(f.input('Already revised'));
  expect(f.calls).toHaveLength(0);
  f.setLearning(true);
  const command = f.input('\nNew wording\n');
  f.hold(); f.start(command); f.start(command);
  expect(f.calls).toHaveLength(1);
  expect(f.store.readTurns('main')[0].assistant.text).toBe('New wording');
  expect(f.store.guidance.text('main')).toBe('Keep the fog.');
  expect(() => f.start({ ...command, text: 'Different payload' })).toThrow();
  expect(() => f.manual('Competing save')).toThrow();
  expect(() => f.coordinator.start(f.revision(),randomUUID(),'Busy story')).toThrow();
  const request = f.calls[0];
  expect(request.body.model).toBe('chat-model');
  expect(request.body.messages).toHaveLength(2);
  expect(request.body.messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining('local to this scene') });
  expect(JSON.parse(request.body.messages[1].content)).toEqual({ before: 'Already revised', after: 'New wording', guide: 'Keep the fog.' });
  for (const privateText of ['private handwritten direction','First input','Other scene','test-secret']) expect(JSON.stringify(request)).not.toContain(privateText);
  f.release(); await f.settle('updated'); f.start(command);
  expect(f.store.guidance.history('main',100)).toMatchObject([{ kind:'edit',source:1,version:2 },{ kind:'manual',version:1 }]);
  expect(f.store.guidance.compare('main',2)).toEqual({ previous:'Keep the fog.',text:'Terse prose.' });
  await f.reopen(); f.start(command); expect(f.calls).toHaveLength(1);
  expect(f.store.guidance.outcome('main')).toMatchObject({ resultVersion:2,status:'updated' });
  const current = f.store.authorNote('main');
  expect(current.settings.prompt).toBe('private handwritten direction');
  const suggestion = f.coordinator.impersonate(f.revision(),randomUUID(),'main',randomUUID(),'');
  await expect.poll(() => f.store.generation(suggestion.generationId)?.status).toBe('succeeded');
  const injected = f.calls[1].body.messages.findIndex(part => part.content.includes('Terse prose.'));
  expect(injected).toBeGreaterThanOrEqual(0);
  expect(f.calls[1].body.messages.slice(injected,injected+2)).toMatchObject([
    { role:'assistant' },{ role:'assistant',content:'private handwritten direction' },
  ]);
  const context = f.store.saveLibrary(f.store.libraryRevision(),'contexts',defaultContextPreset);
  f.store.updateChat(f.revision(),'main',{ title:'Story',promptId:'default',connectionId:'main',personaId:null,characterId:null,contextPresetId:context,targetInputTokens:5000 });
  const extraction = summaryRequest(f.store.engineSnapshot(),{ level:1,turnIds:[f.turn],children:[] },f.connection);
  expect(JSON.stringify(extraction.request.body)).not.toContain('Terse prose.');
});

test('skips learning for an individual edit and keeps the revision and request identity guards', async () => {
  const f = fixture();
  f.manual('Keep the fog.');
  f.setLearning(true);
  const history = f.store.guidance.history('main', 100);
  const stale = f.input('A stale response.', true);
  f.start(f.input('The fog settles.', true));
  f.start(f.input('I stand in the fog.', true), 'user');
  expect(() => f.start(stale)).toThrow('The chat changed');
  expect(f.store.readTurns('main')[0]).toMatchObject({
    user: { text: 'I stand in the fog.' }, assistant: { text: 'The fog settles.' },
  });
  expect(f.store.authorNote('main').settings).toMatchObject({ automaticGuidanceEnabled: true, guidance: 'Keep the fog.' });
  expect(f.store.guidance.history('main', 100)).toEqual(history);
  expect(f.store.guidance.outcome('main')).toBeUndefined();
  expect(f.calls).toHaveLength(0);

  const edit = f.input('The fog thins.');
  f.start(edit);
  await f.settle('updated');
  expect(() => f.start({ ...edit, skipGuidance: true })).toThrow('request identity');
  expect(f.calls).toHaveLength(1);
  expect(JSON.parse(f.calls[0].body.messages[1].content)).toEqual({
    before: 'The fog settles.', after: 'The fog thins.', guide: 'Keep the fog.',
  });
});

test.each([
  ['assistant', undefined], ['user', true],
] as const)('replays a saved %s edit without a guidance operation after restart', async (part, skip) => {
  const f = fixture();
  if (skip) f.setLearning(true);
  const edit = { ...f.input('The fog thins.', skip), partRevision: f.store.readTurns('main')[0][part].revision };
  f.start(edit, part);
  expect(f.store.readTurns('main')[0][part].text).toBe(edit.text);
  await f.reopen();
  // Simulate another device updating the same message before acknowledgement recovery.
  f.setLearning(true);
  f.start(f.input('A new line.', true), part);
  const saved = f.store.snapshot();
  expect(f.start(edit, part)).toEqual({ revision: saved.revision });
  expect(() => f.start({ ...edit, text: 'Another change.' }, part)).toThrow(expect.objectContaining({ code: 'request_id_conflict' }));
  expect(() => f.start({ ...edit, requestId: randomUUID() }, part)).toThrow(expect.objectContaining({ code: 'turn_edit_conflict' }));
  expect(f.store.snapshot()).toEqual(saved);
  expect(f.store.guidance.outcome('main')).toBeUndefined();
  expect(f.calls).toHaveLength(0);
});

test('rolls back the edit when its receipt cannot be saved', () => {
  const f = fixture();
  const before = f.store.snapshot();
  const command = f.input('A changed answer.');
  f.store.sqlite.exec("CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON branch_commands BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  expect(() => f.start(command)).toThrow('synthetic');
  expect(f.store.snapshot()).toEqual(before);
  f.store.sqlite.exec('DROP TRIGGER fail_receipt');
  f.start(command);
  expect(f.store.readTurns('main')[0].assistant.text).toBe(command.text);
  expect(f.calls).toHaveLength(0);
});

test('keeps edit text out of receipts and rejects reuse of the identity for manual writing', () => {
  const f = fixture();
  const edit = f.input('The private handwritten correction.');
  f.start(edit);
  const receipt = f.store.sqlite.prepare('SELECT command,result FROM branch_commands WHERE id=?').get(edit.requestId);
  expect(receipt).toBeDefined();
  expect(JSON.stringify(receipt)).not.toContain(edit.text);
  const manual = { revision: f.revision(), requestId: edit.requestId, assistant: 'Next scene.' };
  expect(() => f.store.writeManual('main', manual)).toThrow(expect.objectContaining({ code: 'request_id_conflict' }));
  const saved = f.store.writeManual('main', { ...manual, requestId: randomUUID() });
  expect(f.start(edit)).toEqual({ revision: saved.revision });
  expect(f.store.readTurns('main').at(-1)?.assistant.text).toBe(manual.assistant);
});

test('keeps the exact boundary lines of an untouched imported turn', () => {
  const f = fixture();
  const chat = f.store.createChat({ title: 'Old chapters', targetInputTokens: 2_000,
    connectionId: 'main', promptId: 'default', contextPresetId: null, characterId: null, personaId: null });
  seedTranscript(f.store, f.store.chatHeader(chat).revision, chat, [
    { user: '\r\nI knock.\r\n', assistant: '\n  The door opens.\n\n', complete: true },
  ]);
  f.setLearning(true, chat);
  const before = f.store.snapshot(chat);
  const turn = before.turns[0];
  for (const part of ['assistant', 'user'] as const) {
    const saved = f.coordinator.guidance.editTurn(chat, turn.id, part, {
      revision: before.revision, requestId: randomUUID(), text: turn[part].text,
    });
    expect(saved.revision).toBe(before.revision);
  }
  expect(f.store.snapshot(chat)).toEqual(before);
  expect(f.calls).toHaveLength(0);
});

test('an unchanged edit still requires an idle branch, a current revision and an editable part', () => {
  const f = fixture();
  const same = f.input(f.store.readTurns('main')[0].assistant.text);
  const generation = f.store.begin(f.revision(), randomUUID(), 'I wait.');
  expect(() => f.start(same)).toThrow(expect.objectContaining({ code: 'revision_conflict' }));
  expect(() => f.start({ ...same, revision: f.revision() })).toThrow(expect.objectContaining({ code: 'generation_running' }));
  f.store.finish(generation.id, 'cancelled', '');
  const pending = f.store.readTurns('main').at(-1)!;
  expect(() => f.coordinator.guidance.editTurn('main', pending.id, 'assistant', f.input('')))
    .toThrow(expect.objectContaining({ code: 'pending_response' }));
  expect(f.calls).toHaveLength(0);
});

test('uses the specific message revision and still guards against active generation and response switches', () => {
  const f = fixture();
  const turn = f.store.readTurns('main').at(-1)!;
  const responseEdit = { ...f.input('Edited existing answer.'), partRevision: turn.assistant.revision };
  // Editing the user message advances the branch but not the assistant message.
  f.coordinator.guidance.editTurn('main', turn.id, 'user', {
    ...f.input('A corrected question.'), partRevision: turn.user.revision,
  });
  const generation = f.store.beginRegeneration(f.revision(), randomUUID(), turn.id, 'main');
  const save = () => f.coordinator.guidance.editTurn('main', turn.id, 'assistant', responseEdit);
  expect(save).toThrow(expect.objectContaining({ code: 'generation_running' }));
  f.store.finish(generation.id, 'succeeded', 'An alternative.');
  const regenerated = f.store.readTurns('main').at(-1)!;
  const alternativeEdit = { ...f.input('An edited alternative.'), partRevision: regenerated.assistant.revision };
  f.store.selectVariant(f.revision(), turn.id, turn.assistant.variantId!, 'main');
  expect(save).toThrow(expect.objectContaining({ code: 'turn_edit_conflict' }));
  expect(() => f.coordinator.guidance.editTurn('main', turn.id, 'assistant', alternativeEdit))
    .toThrow(expect.objectContaining({ code: 'turn_edit_conflict' }));
  expect(f.store.readTurns('main').at(-1)).toMatchObject({
    user: { text: 'A corrected question.' }, assistant: { text: turn.assistant.text },
  });
});

test('accepts a source-guarded edit across unrelated changes and replays learning only once', async () => {
  const f = fixture();
  f.setLearning(true);
  const target = f.store.readTurns('main')[0];
  const edit = { ...f.input('My edited response.'), partRevision: target.assistant.revision };
  f.store.editPart(f.revision(), target.id, 'user', 'An edited question.');
  f.manual('Keep the fog.');
  f.start(edit);
  await f.settle('updated');
  f.start(edit);
  expect(f.calls).toHaveLength(1);
  expect(() => f.start({ ...edit, partRevision: edit.partRevision + 1 })).toThrow('request identity');
  expect(f.store.readTurns('main')[0]).toMatchObject({
    user: { text: 'An edited question.' }, assistant: { text: 'My edited response.' },
  });
});

test('learns from the saved player edit once and pauses both learning and prompt use when turned off', async () => {
  const f = fixture();
  f.manual('Previous guide');
  f.start(f.input('While off'), 'user');
  expect(f.calls).toHaveLength(0);
  expect(f.store.guidance.outcome('main')).toBeUndefined();

  f.setLearning(true);
  f.start(f.input('\nWhile off\n'), 'user');
  expect(f.calls).toHaveLength(0);
  const stale = f.input('Stale edit');
  f.setLearning(false);
  expect(() => f.start(stale, 'user')).toThrow();
  expect(f.store.readTurns('main')[0].user.text).toBe('While off');
  f.setLearning(true);

  const edit = f.input('While on');
  f.hold(); f.start(edit, 'user'); f.start(edit, 'user');
  expect(() => f.start(edit, 'assistant')).toThrow();
  expect(f.calls).toHaveLength(1);
  expect(f.calls[0].body.messages[0].content).toContain('player message');
  expect(JSON.parse(f.calls[0].body.messages[1].content)).toEqual({ before: 'While off', after: 'While on', guide: 'Previous guide' });
  expect(f.store.readTurns('main')[0]).toMatchObject({ user: { text: 'While on' }, assistant: { text: 'First answer' } });
  f.release(); await f.settle('updated');
  f.setLearning(false);
  await f.reopen();
  f.start(edit, 'user');
  expect(f.store.authorNote('main').settings).toMatchObject({ automaticGuidanceEnabled: false, guidance: 'Terse prose.' });
  expect(f.calls).toHaveLength(1);
  const suggestion = f.coordinator.impersonate(f.revision(), randomUUID(), 'main', randomUUID(), '');
  await expect.poll(() => f.store.generation(suggestion.generationId)?.status).toBe('succeeded');
  expect(f.calls[1].body.messages.some(part => part.content.includes('Terse prose.'))).toBe(false);
});

test.each([
  ['{"change":false}','stop','unchanged'],
  ['{"change":true,"guide":"Previous"}','stop','unchanged'],
  ['{"change":true,"guide":""}','stop','failed'],
  ['{"change":false,"extra":"unexpected"}','stop','failed'],
  ['{"change":true,"guide":"Partial"}','length','failed'],
  ['malformed','stop','failed'],
] as const)('preserves the prior guide and the saved story for %s / %s', async (reply,reason,status) => {
  const f = fixture();
  f.manual('Previous'); f.setLearning(true); f.result(reply,reason);
  f.start(f.input('Saved')); await f.settle(status);
  expect(f.store.readTurns('main')[0].assistant.text).toBe('Saved');
  expect(f.store.guidance.text('main')).toBe('Previous');
  expect(f.store.guidance.history('main',100)).toHaveLength(1);
  expect(f.calls).toHaveLength(1);
});

test('rejects late and stale results, rolls back a failed version commit and recovers a reserved command on reopen', async () => {
  const f = fixture(); f.manual('Previous'); f.setLearning(true); f.hold();
  const cancelled = f.input('Saved on cancellation');
  f.start(cancelled); f.coordinator.guidance.cancel('main',cancelled.requestId); f.release();
  await f.settle('cancelled'); expect(f.store.guidance.text('main')).toBe('Previous');
  f.hold(); f.start(f.input('Saved before stale result'));
  f.store.bumpRevision('main'); f.release(); await f.settle('stale');
  f.store.sqlite.exec("CREATE TEMP TRIGGER fail_guidance BEFORE UPDATE OF status ON guidance_operations WHEN NEW.status='updated' BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  f.start(f.input('Saved before failed commit')); await f.settle('failed');
  expect(f.store.requestHistory('main', { page: 1, limit: 3 }).items).toMatchObject([
    { status: 'succeeded', resultStatus: 'rejected', resultError: { key: 'inspector.guidance_save_failed' } },
    { status: 'succeeded', resultStatus: 'stale' }, { status: 'cancelled' },
  ]);
  expect(inspectedReasoning(f.store.sqlite, 'main', 'guidance', cancelled.requestId)).toBe('Considering … privately.');
  expect(f.store.guidance.history('main',100)).toHaveLength(1);
  expect(f.store.guidance.text('main')).toBe('Previous');
  const interrupted = f.input('Saved before restart');
  f.store.guidance.editTurn('main', f.turn, 'assistant', interrupted);
  await f.reopen(); await f.settle('interrupted'); f.start(interrupted);
  expect(f.store.readTurns('main')[0].assistant.text).toBe('Saved before restart');
  expect(f.calls).toHaveLength(3);
});

test('groups durable manual edits, retains restore targets in either direction and isolates copied branch history', async () => {
  const f = fixture(), session = randomUUID();
  expect(f.store.authorNote('main').settings.automaticGuidanceEnabled).toBeUndefined();
  f.setLearning(true);
  f.manual('A',session); await f.reopen(); f.manual('A. B.',session);
  expect(f.store.authorNote('main').settings.automaticGuidanceEnabled).toBe(true);
  const { revision, settings } = f.store.authorNote('main');
  f.store.saveAuthorNote('main', { revision, settings: { prompt: 'A handwritten note', depth: settings.depth, role: settings.role } });
  expect(f.store.authorNote('main').settings.automaticGuidanceEnabled).toBe(true);
  expect(f.store.guidance.history('main',100)).toHaveLength(1);
  f.manual(''); f.store.guidance.restore('main',f.revision(),1);
  expect(f.store.guidance.compare('main',3)).toEqual({ previous:'',text:'A. B.' });
  f.store.guidance.restore('main',f.revision(),0);
  f.store.guidance.restore('main',f.revision(),3);
  const history = f.store.guidance.history('main',100);
  expect(history.map(v => v.version)).toEqual([5,4,3,2,1]);
  for (const through of [f.turn, undefined]) {
    const copy = { name:'Copy',through,revision:f.revision(),requestId:randomUUID() };
    const source = f.store.forkSource('main',copy);
    const branch = f.store.commitBranch('main',copy,source,source.snapshot.context);
    expect(f.store.guidance.history(branch,100)).toEqual(history);
    expect(f.store.authorNote(branch).settings.automaticGuidanceEnabled).toBe(true);
    f.setLearning(false, branch);
    expect(f.store.authorNote(branch).settings.automaticGuidanceEnabled).toBe(false);
    expect(f.store.authorNote('main').settings.automaticGuidanceEnabled).toBe(true);
    f.manual('Only on copy',randomUUID(),branch);
    expect(f.store.guidance.text('main')).toBe('A. B.');
  }
  expect(f.calls).toHaveLength(0);
});

test('upgrades populated schema 21 without changing the handwritten note or historical model requests', async () => {
  const f = fixture();
  f.store.saveAuthorNote('main',{ revision:f.revision(),settings:{ ...defaultAuthorNote,prompt:'Local note' } });
  const generation = f.coordinator.start(f.revision(),randomUUID(),'Third turn');
  await expect.poll(() => f.store.generation(generation.generationId)?.status).toBe('succeeded');
  const before = f.store.snapshot();
  await f.reopen(21);
  expect(f.store.sqlite.pragma('user_version',{ simple:true })).toBe(databaseSchemaVersion);
  expect(f.store.snapshot()).toEqual(before);
  expect(f.store.guidance.compare('main',0)).toEqual({ previous:'',text:'' });
  expect(f.store.guidance.history('main',100)).toEqual([]);
  expect(f.calls).toHaveLength(1);
});

test('upgrades schema 24 with the original request and records reasoning on the next guidance attempt', async () => {
  const f = fixture();
  f.setLearning(true);
  const old = f.input('First edit.');
  f.start(old);
  await f.settle('updated');
  const saved = inspectedRequest(f.store.sqlite, 'main', 'guidance', old.requestId);
  await f.reopen(24);
  expect(inspectedRequest(f.store.sqlite, 'main', 'guidance', old.requestId)).toEqual(saved);
  expect(inspectedReasoning(f.store.sqlite, 'main', 'guidance', old.requestId)).toBe('');
  const next = f.input('Another edit.');
  f.start(next);
  await f.settle('unchanged');
  expect(inspectedReasoning(f.store.sqlite, 'main', 'guidance', next.requestId)).toBe('Considering … privately.');
  expect(f.calls).toHaveLength(2);
});

test('upgrades a saved guidance update and dismisses only that branch and attempt across restart', async () => {
  const f = fixture();
  f.setLearning(true);
  f.start(f.input('An earlier edit.'));
  await f.settle('updated');
  const first = f.input('First revision.');
  f.result('{"change":true,"guide":"Use vivid verbs."}');
  f.start(first);
  await f.settle('updated');
  const history = () => f.store.requestHistory('main', { page: 1, limit: 10 });
  const retained = history();
  const original = f.store.guidance.outcome('main');
  await f.reopen(23);
  expect(f.store.guidance.outcome('main')).toEqual(original);
  expect(history()).toEqual(retained);

  const copy = { name: 'Other branch', revision: f.revision(), requestId: randomUUID() };
  const source = f.store.forkSource('main', copy);
  const branch = f.store.commitBranch('main', copy, source, source.snapshot.context);
  const other = f.store.guidance.outcome(branch);
  expect(other?.status).toBe('updated');
  expect(f.store.guidance.dismissUpdate(branch, first.requestId)).toBe(false);
  const revision = f.revision();
  expect(f.store.guidance.dismissUpdate('main', first.requestId)).toBe(true);
  expect(f.revision()).toBe(revision);
  await f.reopen();
  expect(f.store.guidance.outcome('main')).toBeUndefined();
  expect(f.store.guidance.outcome(branch)).toEqual(other);
  expect(history()).toEqual(retained);

  const second = f.input('Second revision.');
  f.result('{"change":true,"guide":"Use dialogue."}');
  f.start(second);
  await f.settle('updated');
  expect(f.store.guidance.dismissUpdate('main', first.requestId)).toBe(false);
  expect(f.store.guidance.outcome('main')).toMatchObject({ id: second.requestId, resultVersion: 3 });
  const third = f.input('Third revision.');
  f.result('{"change":true,"guide":"Use plain dialogue."}');
  f.hold();
  f.start(third);
  expect(f.store.guidance.dismissUpdate('main', third.requestId)).toBe(false);
  expect(f.store.guidance.dismissUpdate('main', second.requestId)).toBe(true);
  await f.settle('running');
  f.release();
  await f.settle('updated');
  expect(f.store.guidance.text('main')).toBe('Use plain dialogue.');
  expect(f.calls).toHaveLength(4);
});

test('captures an edited alternative when it is back in history, and copies its retained request and provenance', async () => {
  const f = fixture();
  const turn = f.store.readTurns('main')[1];
  const regeneration = f.store.beginRegeneration(f.revision(),randomUUID(),turn.id,'main');
  f.store.finish(regeneration.id,'succeeded','Alternative text.');
  f.store.editPart(f.revision(),turn.id,'assistant','Revised alternative.');
  const next = f.store.begin(f.revision(),randomUUID(),'A later scene.','main');
  f.store.finish(next.id,'succeeded','We leave.');
  f.setLearning(true);
  f.coordinator.guidance.editTurn('main', turn.id, 'assistant', f.input('Final alternative.'));
  await f.settle('updated');
  expect(JSON.parse(f.calls[0].body.messages[1].content)).toEqual({before:'Revised alternative.',after:'Final alternative.',guide:''});
  expect(f.store.readTurns('main')[1].variants?.map(v => v.text)).toEqual(['Other answer','Final alternative.']);
  const copy = { name:'Fork',through:turn.id,revision:f.revision(),requestId:randomUUID() };
  const source = f.store.forkSource('main',copy);
  const branch = f.store.commitBranch('main',copy,source,source.snapshot.context);
  expect(f.store.guidance.history(branch,100)).toMatchObject([{kind:'edit',source:2}]);
  const saved = f.store.sqlite.prepare('SELECT request FROM guidance_operations WHERE chat_id=?').pluck().get('main') as string;
  const { recordedAt, response, responseReceived, ...recorded }: RequestPreview = JSON.parse(saved);
  expect(recordedAt).toEqual(expect.any(String));
  expect(responseReceived).toBe(true);
  expect(recorded).toEqual(f.calls[0]);
  expect(response).toMatchObject({ text: '{"change":true,"guide":"Terse prose."}', finishReason: 'stop' });
  expect(f.store.sqlite.prepare('SELECT turn_id,request FROM guidance_operations WHERE chat_id=?').get(branch))
    .toMatchObject({turn_id:f.store.readTurns(branch)[1].id,request:saved});
  expect(f.calls).toHaveLength(1);
});

test('keeps display images out of learning while preserving the original Markdown in the story', async () => {
  const f = fixture();
  f.manual('Keep pace. ![private](https://example.test/guide)');
  f.store.editPart(f.revision(),f.turn,'assistant','Old ![private](https://example.test/before)');
  f.setLearning(true);
  const saved = 'New ![private](https://example.test/after)';
  f.result('{"change":false}'); f.start(f.input(saved)); await f.settle('unchanged');
  expect(JSON.parse(f.calls[0].body.messages[1].content)).toEqual({before:'Old ',after:'New ',guide:'Keep pace. '});
  expect(f.store.readTurns('main')[0].assistant.text).toBe(saved);
  expect(f.store.guidance.text('main')).toBe('Keep pace. ![private](https://example.test/guide)');
});
