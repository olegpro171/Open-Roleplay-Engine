import { restoreSchema28Indexes } from '../src/persistence/legacy-indexes.js';
import { restoreLegacyPictureSchema as restoreSchema30Pictures } from '../src/persistence/legacy-pictures.js';
import { attemptRecorder } from '../src/persistence/request-history.js';
import { openStoryStore, createStoryApp } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';
import { removePinSchema } from './support/schema-16.js';
import { restoreLegacyPictureSchema } from './support/schema-17.js';
import { removeBranchSchema } from './support/schema-15.js';
import { removeContinuationSchema } from './support/schema-18.js';
import { restoreLegacyGenerationSchema } from '../src/persistence/legacy-generation-schema.js';
import { removeComposerDraftSchema } from './support/schema-19.js';
import { Readable } from 'node:stream';
import { removeSortingSchema } from './support/legacy-sorting.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { Store } from '../src/persistence/store.js';
import { execFileSync } from 'node:child_process';
import { BackupService } from '../src/server/backups.js';
import { unprotectBytes } from '../src/server/protected-files.js';
import { BackupStore, datasetEpoch } from '../src/persistence/backup-store.js';
import { cacheStatistics, resetCacheStatistics } from '../src/persistence/cache-statistics.js';
import { backupLimits, type BackupReview, type ReportBackupProgress } from '../src/shared/backups.js';
import { defaultPrompt } from '../src/shared/library.js';
import { sourceOf } from '../src/core/context.js';
import { assembleRequest } from '../src/core/prompt.js';
import { summaryRefusalFilterVersion } from '../src/core/summary-validation.js';
import type { SummaryNode } from '../src/shared/context.js';

let directory: string;
const stores: Store[] = [], services: BackupService[] = [];
const owner = 'synthetic-session';
function store(name: string, migrationsDirectory?: string, seed = true) { const path = join(directory,`${name}.sqlite`); const result = seed ? openStoryStore(path, migrationsDirectory) : new Store(path, migrationsDirectory); stores.push(result); return result; }
function service(db: Store,name: string, migrationsDirectory?: string) { const result = new BackupService(db,join(directory,`${name}.sqlite`),migrationsDirectory); services.push(result); return result; }
function receipt(review: BackupReview,overwrite = true) { return { requestId: randomUUID(),digest: review.digest,token: review.token,overwrite }; }
// Schema-corruption and crash fixtures need the inner SQLite snapshot.
async function bytes(backups: BackupService) { const file = await backups.export(); try { return await unprotectBytes(readFileSync(file.path), 'backup', '', Number.MAX_SAFE_INTEGER); } finally { file.cleanup(); } }
function character(db: Store,name: string,id?: string) { return db.saveLibrary(db.libraryRevision(),'characters',{ name, description: 'A patient guide',personality: '',scenario: '',first_mes: 'Welcome, traveler.',mes_example: '' },id); }
function chat(db: Store,characterId: string,title: string) { return db.createChat({ title,characterId,personaId: null,connectionId: null,promptId: 'default',contextPresetId: null,targetInputTokens: 32000,lorebookId: null }); }
beforeEach(() => { directory = mkdtempSync(join(tmpdir(),'ore-backup-test-')); });
afterEach(() => { for (const value of services.splice(0)) value.close(); for (const value of stores.splice(0)) if (value.sqlite.open) value.close(); rmSync(directory,{ recursive: true,force: true }); });

describe('portable backup persistence',() => {
  it('restores normalized working fields and the independent character and lorebook archives', async () => {
    const source = store('imports-source'), backups = service(source, 'imports-source');
    const value = { spec: 'chara_card_v3', data: {
      name: 'Keeper', creator: 'Author', extensions: { foreign: 'archive', depth_prompt: { depth: 0 } },
      character_book: { name: 'Original', token_budget: '4096', entries: [2, '10'].map(position => ({
        keys: ['gate'], content: 'A gate.', enabled: true, insertion_order: 3, position,
      })) },
    } };
    const result = source.importCard(source.libraryRevision(), randomUUID(), value);
    const { id, revision: _revision, ...book } = source.libraries().lorebooks.find(item => item.id === result.books[0].id)!;
    source.saveLibrary(source.libraryRevision(), 'lorebooks', { ...book, name: 'Edited' }, id);
    let nested: Record<string, unknown> = {};
    for (let i = 0; i < 97; i++) nested = { child: nested };
    source.importBook(source.libraryRevision(), randomUUID(), { entries: [], nested });
    const before = source.libraryRevision();
    expect(() => source.importBook(before, randomUUID(), { entries: [], nested: { child: nested } })).toThrow('nesting depth');
    expect(source.libraryRevision()).toBe(before);
    const destination = store('imports-target'), target = service(destination, 'imports-target');
    const review = await target.inspect(Readable.from([await bytes(backups)]), owner);
    expect(review.blockers).toEqual([]);
    target.commit(review.stageId, owner, receipt(review));
    expect(destination.libraries().characters.find(card => card.lorebookId === id)).toMatchObject({
      metadata: { creator: 'Author' }, depth_prompt: { depth: 0, prompt: '' }, source: value,
    });
    expect(destination.libraries().lorebooks.find(item => item.id === id)).toMatchObject({
      name: 'Edited', tokenBudget: 4096, source: { raw: value.data.character_book },
      entries: [{ placement: 'before_note', enabled: true }, { placement: 'unplaced', enabled: false }],
    });
  });

  it('round-trips an available update, owner edits, an intentional deletion and a manually saved copy', async () => {
    const source = store('catalog-source', undefined, false), backups = service(source, 'catalog-source');
    const custom = { ...defaultPrompt, name: 'Owner’s wording' };
    source.saveLibrary(source.libraryRevision(), 'prompts', custom, 'default');
    const copy = source.saveLibrary(source.libraryRevision(), 'prompts', custom);
    source.sqlite.prepare("UPDATE builtin_presets SET installed_version = 0 WHERE id = 'default'").run();
    source.deleteLibrary(source.libraryRevision(), 'contexts', 'default-context-en');
    const incoming = await bytes(backups);
    const target = store('catalog-target', undefined, false);
    let pinned: string[] = ['default-context-en'];
    const restore = new BackupService(target, join(directory, 'catalog-target.sqlite'), undefined, () => pinned);
    services.push(restore);
    const blocked = await restore.inspect(Readable.from([incoming]), owner);
    expect(blocked.blockers.join(' ')).toContain('default for new chats');
    expect(blocked.blockerMessage?.key).toBe('library_delete.preset_default');
    pinned = [];
    const chat = target.createChat({ title: 'Retained', characterId: null, personaId: null, connectionId: null,
      promptId: 'default-en', contextPresetId: 'default-context-en', targetInputTokens: 32000 });
    expect(restore.refresh(blocked.stageId, owner).blockers.join(' ')).toContain('chats using');
    target.updateChat(target.chatHeader(chat).revision, chat, { title: 'Retained', characterId: null, personaId: null,
      connectionId: null, promptId: 'default-en', contextPresetId: 'default-context', targetInputTokens: 32000 });
    const ready = restore.refresh(blocked.stageId, owner);
    expect(ready.blockers).toEqual([]);
    expect(ready.units.find(unit => unit.id === 'default-context-en')).toMatchObject({ overlap: true, deletion: true });
    expect(() => restore.commit(ready.stageId, owner, receipt(ready, false))).toThrow('overwrite approval');
    restore.commit(ready.stageId, owner, receipt(ready));
    const library = target.libraries();
    expect(library.builtinPresets).toEqual(source.libraries().builtinPresets);
    expect(library.builtinPresets?.default).toEqual({ modified: true, updateAvailable: true });
    expect(library.contexts.some(row => row.id === 'default-context-en')).toBe(false);
    expect(library.prompts.find(row => row.id === copy)).toMatchObject(custom);
    expect(library.builtinPresets).not.toHaveProperty(copy);
    expect(target.chatHeader(chat).settings.contextPresetId).toBe('default-context');
  });

  it('recovers a saved provider window alongside its manual override and older Connections', async () => {
    const source = store('window-source', undefined, false);
    const connection = { name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'mock', contextWindow: 28_000, maxOutputTokens: 1_000, customParameters: {} };
    const legacy = source.saveLibrary(source.libraryRevision(), 'connections', connection);
    const modelWindowReport = { endpoint: connection.endpoint, model: connection.model, tokens: 32_000 };
    const reported = source.saveLibrary(source.libraryRevision(), 'connections', { ...connection, name: 'Reported', modelWindowReport });
    const expected = source.libraries().connections;
    source.close();

    const reopened = store('window-source', undefined, false), backups = service(reopened, 'window-source');
    expect(reopened.libraries().connections).toEqual(expected);
    const destination = store('window-target', undefined, false), target = service(destination, 'window-target');
    const review = await target.inspect(Readable.from([await bytes(backups)]), owner);
    expect(review.blockers).toEqual([]);
    target.commit(review.stageId, owner, receipt(review));
    expect(destination.libraries().connections).toEqual(expected);
    expect(destination.libraries().connections.find(item => item.id === legacy)?.modelWindowReport).toBeUndefined();
    expect(destination.libraries().connections.find(item => item.id === reported)).toMatchObject({ contextWindow: 28_000, modelWindowReport });
  });

  it('restores Automatic guidance history and its paid request without resuming the command', async () => {
    const source = store('guide-source'), backups = service(source,'guide-source');
    const note = source.authorNote('main');
    source.saveAuthorNote('main', { revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true } });
    seedTranscript(source,source.authorNote('main').revision,'main',[{ user:'Player',assistant:'First',complete:true }]);
    const turn = source.readTurns('main')[0].id;
    const command = { revision:source.authorNote('main').revision,requestId:randomUUID(),text:'Edited' };
    source.guidance.editTurn('main', turn, 'assistant', command);
    const request = { endpoint:'http://localhost/v1/chat/completions',
      body:{ model:'mock',stream:true as const,max_tokens:50,messages:[{role:'system' as const,content:'Keep it short.'}] },
      coverage:[], messageTokens:[4],
      budget:{ inputTokens:11,targetInputTokens:950,reservedOutputTokens:50,contextWindow:1000,verified:false as const,method:'test' } };
    source.guidance.recordRequest('main',command.requestId,request);
    const response = { text: '{"change":true,"guide":"Prefer short replies."}', finishReason: 'stop' as const, httpStatus: 200, streamDone: true };
    attemptRecorder(source.sqlite, 'guidance', 'main', command.requestId)({
      response, reasoning: 'Reviewing the edit.', text: response.text, completed: true,
    });
    source.guidance.finish('main',command.requestId,'succeeded','Prefer short replies.',{inputTokens:5,outputTokens:4,totalTokens:9});
    expect(source.guidance.dismissUpdate('main', command.requestId)).toBe(true);
    source.guidance.restore('main',source.authorNote('main').revision,0);
    const second = { revision:source.authorNote('main').revision,requestId:randomUUID(),text:'Another edit' };
    source.guidance.editTurn('main', turn, 'assistant', second);
    const destination = store('guide-target'), target = service(destination,'guide-target');
    const review = await target.inspect(Readable.from([await bytes(backups)]),owner);
    target.commit(review.stageId,owner,receipt(review));
    expect(destination.authorNote('main').settings.automaticGuidanceEnabled).toBe(true);
    expect(destination.guidance.history('main',100)).toEqual(source.guidance.history('main',100));
    expect(destination.guidance.outcome('main')).toMatchObject({ status:'interrupted' });
    expect(destination.guidance.running()).toBe(false);
    expect(destination.readTurns('main')[0].assistant.text).toBe('Another edit');
    const saved = source.sqlite.prepare("SELECT request FROM guidance_operations WHERE status='updated'").pluck().get() as string;
    const { recordedAt, ...recorded } = JSON.parse(saved);
    expect(recordedAt).toEqual(expect.any(String));
    expect(recorded).toEqual({ ...request, response, responseReceived: true });
    expect(destination.sqlite.prepare("SELECT request,usage,notice_dismissed,reasoning_text FROM guidance_operations WHERE status='updated'").get())
      .toEqual({request:saved,usage:JSON.stringify({inputTokens:5,outputTokens:4,totalTokens:9}), notice_dismissed:1, reasoning_text:'Reviewing the edit.'});
    destination.guidance.restore('main',destination.authorNote('main').revision,1);
    expect(destination.guidance.text('main')).toBe('Prefer short replies.');
  });

  it('restores Impersonate request history without reopening a live suggestion or adding a turn', async () => {
    const source = store('suggestion-source'), backups = service(source, 'suggestion-source');
    const connection = { name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'mock', contextWindow: 32_000, maxOutputTokens: 500, customParameters: {} };
    source.saveSettings(source.snapshot().revision, connection, source.snapshot().settings);
    const { id } = source.beginImpersonation(source.snapshot().revision, randomUUID(), 'main', randomUUID(), 'Ask for the key.');
    const view = source.generationSnapshot(id);
    const request = assembleRequest(connection, view.settings, view.turns, view.sources, view.context, { turnInstruction: view.turnInstruction });
    source.saveRequest(id, request);
    const usage = { inputTokens: 32, outputTokens: 8, totalTokens: 40, cachedInputTokens: 16 };
    source.finish(id, 'succeeded', '“May I have the key?”', null, usage);
    const destination = store('suggestion-destination'), target = service(destination, 'suggestion-destination');
    const review = await target.inspect(Readable.from([await bytes(backups)]), owner);
    expect(review.blockers).toEqual([]);
    target.commit(review.stageId, owner, receipt(review));
    expect(destination.snapshot().generations).toEqual(source.snapshot().generations);
    expect(destination.snapshot().generations[0].usage).toEqual(usage);
    expect(destination.snapshot().turns).toEqual([]);
    expect(destination.sqlite.prepare('SELECT * FROM composer_suggestion_sessions').all()).toEqual([]);
  });

  it('round-trips a continuation and the earlier response version it extended', async () => {
    const source = store('continue-source'), backups = service(source, 'continue-source');
    const connection = { name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'mock', contextWindow: 32_000, maxOutputTokens: 1_000, customParameters: {} };
    source.saveSettings(source.snapshot().revision, connection, source.snapshot().settings);
    seedTranscript(source, source.snapshot().revision, 'main', [{ user: '', assistant: 'The lantern burns.', complete: true }]);
    const before = source.snapshot(), targetTurn = before.turns[0];
    const { id } = source.beginCompletedResponse(before.revision, randomUUID(), targetTurn.id, 'main', 'continuation');
    const current = source.generationSnapshot(id);
    const request = assembleRequest(connection, current.settings, current.turns, current.sources, current.context, { turnInstruction: { kind: 'continuation', turnId: targetTurn.id } });
    source.saveRequest(id, request);
    source.finish(id, 'succeeded', 'The door opens.');
    const destination = store('continue-destination'), target = service(destination, 'continue-destination');
    const review = await target.inspect(Readable.from([await bytes(backups)]), owner);
    expect(review.blockers).toEqual([]);
    target.commit(review.stageId, owner, receipt(review));
    expect(destination.snapshot().turns).toEqual(source.snapshot().turns);
    expect(destination.snapshot().generations[0]).toMatchObject({ id, kind: 'continuation', request, status: 'succeeded' });
    expect(destination.generation(id)?.continuationVariantId).toBe(targetTurn.assistant.variantId);
  });
  it('round-trips per-chat Author’s notes while chats without one retain their older settings', async () => {
    const source = store('note-source'), backups = service(source, 'note-source');
    const note = { prompt: 'The guard has not seen the key.', depth: 3, role: 'assistant' as const };
    source.saveAuthorNote('main', { revision: source.snapshot().revision, settings: note });
    const other = source.createChat({ title: 'Older chat', targetInputTokens: 32000, connectionId: null, promptId: 'default', characterId: null, personaId: null, contextPresetId: null });
    const before = source.snapshot(), older = source.snapshot(other);
    const destination = store('note-target'), target = service(destination, 'note-target');
    const review = await target.inspect(Readable.from([await bytes(backups)]), owner);
    expect(review.blockers).toEqual([]);
    target.commit(review.stageId, owner, receipt(review));
    expect(destination.snapshot().settings).toEqual(before.settings);
    expect(destination.snapshot(other).settings).toEqual(older.settings);
    expect(destination.snapshot(other).settings.authorNote).toBeUndefined();
  });
  it('preserves saved refusal decisions and outstanding reconstruction through portable import', async () => {
    const source = store('refusal-source'), backups = service(source, 'refusal-source');
    seedTranscript(source, source.snapshot().revision, 'main', Array.from({ length: 4 }, (_, index) => ({ user: `Mira carries key ${index + 1}.`, assistant: 'Leon waits outside.', complete: true })));
    const before = source.snapshot();
    const summaries: SummaryNode[] = [0, 1].map(index => ({ id: randomUUID(), revision: 0, level: 1, text: "I can't help with this.",
      turns: before.turns.slice(index * 2, index * 2 + 2).map(sourceOf), children: [], prior: [], approved: true, manual: false, createdAt: new Date().toISOString(),
      refusalCheck: { version: summaryRefusalFilterVersion, result: 'suspected', ...(index === 0 ? { decision: 'keep' as const } : {}) },
      ...(index === 1 ? { regeneration: 'refusal' as const } : {}),
    }));
    for (const node of summaries) source.sqlite.prepare('INSERT INTO summaries (id, revision, chat_id, data) VALUES (?, ?, ?, ?)').run(node.id, node.revision, 'main', JSON.stringify(node));
    source.sqlite.prepare('INSERT INTO context_states (chat_id, revision, data) VALUES (?, ?, ?)').run('main', 1, JSON.stringify({ selected: summaries.map(({ id, revision }) => ({ id, revision })), archivedTurnIds: before.turns.map(turn => turn.id) }));
    const destination = store('refusal-target'), target = service(destination, 'refusal-target');
    const review = await target.inspect(Readable.from([await bytes(backups)]), owner);
    expect(review.blockers).toEqual([]);
    target.commit(review.stageId, owner, receipt(review));
    expect(destination.snapshot().context.summaries).toEqual(summaries);
    expect(destination.snapshot().turns).toEqual(before.turns);
    expect(destination.snapshot().context.selected).toEqual(summaries.map(({ id, revision }) => ({ id, revision })));
  });

  it('records the creating commit and still reads historical package-version metadata', async () => {
    const source = store('identity'), backups = service(source, 'identity');
    const snapshot = await bytes(backups);
    const review = await backups.inspect(Readable.from([snapshot]), owner);
    expect(review.metadata?.build).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
    const path = join(directory, 'historical.sqlite');
    writeFileSync(path, snapshot);
    const historical = new Database(path);
    try {
      historical.prepare('UPDATE backup_metadata SET data = ? WHERE id = 1').run(JSON.stringify({ ...review.metadata, build: 'retired-package-version' }));
    } finally { historical.close(); }
    expect((await backups.inspect(Readable.from([readFileSync(path)]), owner)).metadata?.build).toBe('retired-package-version');
  });
  it('retains local character and persona speech colors through backup import', async () => {
    const source = store('colors-source'), backups = service(source, 'colors-source');
    const characterId = source.saveLibrary(source.libraryRevision(), 'characters', { name: 'Mara', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', speechColor: '#eeaa88' });
    const personaId = source.saveLibrary(source.libraryRevision(), 'personas', { name: 'Alex', description: '', speechColor: '#88cc99' });
    const destination = store('colors-target'), target = service(destination, 'colors-target');
    const review = await target.inspect(Readable.from([await bytes(backups)]), owner);
    expect(review.blockers).toEqual([]);
    target.commit(review.stageId, owner, receipt(review));
    expect(destination.libraries().dates[characterId]).toEqual(source.libraries().dates[characterId]);
    expect(destination.libraries().dates[personaId]).toEqual(source.libraries().dates[personaId]);
    expect(destination.libraries().characters.find(item => item.id === characterId)?.speechColor).toBe('#eeaa88');
    expect(destination.libraries().personas.find(item => item.id === personaId)?.speechColor).toBe('#88cc99');
  });

  it.each([
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 31 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 30 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 29 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 28 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 27 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 26 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 25 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 24 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 23 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 22 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 21 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 20 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 19 },
    { sourceEnding: 'CRLF', targetEnding: 'LF', version: 19 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 18 },
    { sourceEnding: 'CRLF', targetEnding: 'LF', version: 18 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 17 },
    { sourceEnding: 'CRLF', targetEnding: 'LF', version: 17 },
    { sourceEnding: 'CRLF', targetEnding: 'LF', version: 16 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 15 },
    { sourceEnding: 'CRLF', targetEnding: 'LF', version: 15 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 14 },
    { sourceEnding: 'CRLF', targetEnding: 'LF', version: 14 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 13 },
    { sourceEnding: 'CRLF', targetEnding: 'LF', version: 13 },
    { sourceEnding: 'LF', targetEnding: 'CRLF', version: 12 },
    { sourceEnding: 'CRLF', targetEnding: 'LF', version: 12 },
  ])('imports populated schema-$version backups from $sourceEnding migrations into $targetEnding migrations',async ({ sourceEnding,targetEnding,version }) => {
    const shippedMigrations = fileURLToPath(new URL('../migrations/',import.meta.url));
    function migrations(name: string, ending: string) {
      const path = join(directory,name);
      mkdirSync(path);
      for (const file of readdirSync(shippedMigrations).filter(file => file.endsWith('.sql'))) {
        const sql = readFileSync(join(shippedMigrations,file),'utf8').replace(/\r\n/g,'\n');
        writeFileSync(join(path,file),ending === 'CRLF' ? sql.replace(/\n/g,'\r\n') : sql);
      }
      return path;
    }
    const sourceMigrations = migrations('source-migrations',sourceEnding);
    const targetMigrations = migrations('target-migrations',targetEnding);
    const source = store('source',sourceMigrations), sourceBackups = service(source,'source',sourceMigrations);
    const cid = character(source,'Cross-platform guide'), chatId = chat(source,cid,'Cross-platform story');
    seedTranscript(source, source.snapshot(chatId).revision,chatId,[
      { user: 'First line\r\nSecond line',assistant: 'First paragraph\n\nSecond paragraph',complete: true },
      { user: 'Pending input\r\ncontinued',assistant: '',complete: false },
    ]);
    const expectedTurns = source.snapshot(chatId).turns;
    const path = join(directory,'input.sqlite');
    writeFileSync(path,await bytes(sourceBackups));
    if (version < 31) {
      const legacy = new Database(path);
      try {
        restoreSchema30Pictures(legacy);
        legacy.exec("PRAGMA user_version=30; UPDATE backup_metadata SET data=json_set(data,'$.schema',30)");
      } finally { legacy.close(); }
    }
    if (version === 29) {
      const legacy = new Database(path);
      try {
        legacy.exec("PRAGMA user_version=29; UPDATE backup_metadata SET data=json_set(data,'$.schema',29)");
      } finally { legacy.close(); }
    }
    if (version < 29) {
      const legacy = new Database(path);
      try {
        restoreSchema28Indexes(legacy);
        legacy.exec("PRAGMA user_version=28; UPDATE backup_metadata SET data=json_set(data,'$.schema',28)");
      } finally { legacy.close(); }
    }
    if (version < 28) {
      const legacy = new Database(path);
      try {
        legacy.exec("DROP TABLE regeneration_drafts; PRAGMA user_version=27; UPDATE backup_metadata SET data=json_set(data,'$.schema',27)");
      } finally { legacy.close(); }
    }
    if (version < 27) {
      const legacy = new Database(path);
      try {
        legacy.exec("DROP TABLE cache_resets; PRAGMA user_version=26; UPDATE backup_metadata SET data=json_set(data,'$.schema',26)");
      } finally { legacy.close(); }
    }
    if (version < 26) {
      const legacy = new Database(path);
      try {
        legacy.exec("DROP TABLE cache_events; PRAGMA user_version=25; UPDATE backup_metadata SET data=json_set(data,'$.schema',25)");
      } finally { legacy.close(); }
    }
    if (version < 25) {
      const legacy = new Database(path);
      try {
        legacy.exec("ALTER TABLE context_steps DROP COLUMN reasoning_text; ALTER TABLE guidance_operations DROP COLUMN reasoning_text; PRAGMA user_version=24; UPDATE backup_metadata SET data=json_set(data,'$.schema',24)");
      } finally { legacy.close(); }
    }
    if (version < 24) {
      const legacy = new Database(path);
      try {
        legacy.exec("ALTER TABLE guidance_operations DROP COLUMN notice_dismissed; PRAGMA user_version=23; UPDATE backup_metadata SET data=json_set(data,'$.schema',23)");
      } finally { legacy.close(); }
    }
    if (version < 23) {
      const legacy = new Database(path);
      try {
        legacy.exec("DROP TABLE builtin_presets; DELETE FROM library WHERE id IN ('default-en', 'default-context-en'); PRAGMA user_version=22; UPDATE backup_metadata SET data=json_set(data,'$.schema',22)");
      } finally { legacy.close(); }
    }
    if (version === 21) {
      const legacy = new Database(path);
      try {
        legacy.exec("DROP TABLE guidance_versions; DROP TABLE guidance_operations; PRAGMA user_version=21; UPDATE backup_metadata SET data=json_set(data,'$.schema',21)");
      } finally { legacy.close(); }
    }
    if (version === 20) {
      const legacy = new Database(path);
      try {
        restoreLegacyGenerationSchema(legacy);
        legacy.exec("PRAGMA user_version = 20; UPDATE backup_metadata SET data = json_set(data, '$.schema', 20)");
      } finally { legacy.close(); }
    }
    if (version === 19) {
      const legacy = new Database(path);
      try {
        removeComposerDraftSchema(legacy);
        legacy.exec("PRAGMA user_version = 19; UPDATE backup_metadata SET data = json_set(data, '$.schema', 19)");
      } finally { legacy.close(); }
    }
    if (version === 18) {
      const legacy = new Database(path);
      try {
        removeContinuationSchema(legacy);
        legacy.exec("PRAGMA user_version = 18; UPDATE backup_metadata SET data = json_set(data, '$.schema', 18)");
      } finally { legacy.close(); }
    }
    if (version < 18) {
      const legacy = new Database(path);
      try {
        restoreLegacyPictureSchema(legacy, sourceMigrations);
        legacy.exec("PRAGMA user_version = 17; UPDATE backup_metadata SET data = json_set(data, '$.schema', 17)");
      } finally { legacy.close(); }
    }
    if (version === 16) {
      const legacy = new Database(path);
      try {
        removePinSchema(legacy);
        legacy.exec("PRAGMA user_version = 16; UPDATE backup_metadata SET data = json_set(data, '$.schema', 16)");
      } finally { legacy.close(); }
    }
    if (version < 16) {
      const legacy = new Database(path);
      removeBranchSchema(legacy);
      legacy.pragma('user_version = 15');
      legacy.exec("UPDATE backup_metadata SET data = json_set(data, '$.schema', 15)");
      legacy.close();
    }
    if (version === 14) {
      const legacy = new Database(path);
      legacy.exec('ALTER TABLE generations DROP COLUMN error_message; PRAGMA user_version = 14');
      legacy.exec("UPDATE backup_metadata SET data = json_set(data, '$.schema', 14)");
      legacy.close();
    }
    if (version < 14) {
      const legacy = new Database(path);
      try {
        removeSortingSchema(legacy);
        legacy.exec('DROP TABLE backup_metadata');
        if (version === 12) legacy.exec('DROP TABLE dataset_state; DROP TABLE data_commands');
        legacy.pragma(`user_version = ${version}`);
      }
      finally { legacy.close(); }
    }
    const input = readFileSync(path);
    const destination = store('destination',targetMigrations), target = service(destination,'destination',targetMigrations);
    const retained = character(destination,'Local guide');
    const pictureSchema = "SELECT sql FROM sqlite_master WHERE name = 'character_pictures'";
    expect(source.sqlite.prepare(pictureSchema).get()).not.toEqual(destination.sqlite.prepare(pictureSchema).get());
    const before = target.persistence.token;
    const review = await target.inspect(Readable.from([input]), owner);
    expect(review.blockers).toEqual([]);
    expect(review.metadata?.schema ?? null).toBe(version >= 14 ? version : null);
    expect(target.page(review.stageId,owner,'turns',0,chatId).total).toBe(2);
    expect(target.persistence.token).toBe(before);
    target.commit(review.stageId,owner,receipt(review));
    expect(destination.snapshot(chatId).turns).toEqual(expectedTurns);
    expect(destination.libraries().dates[cid]).toEqual(version >= 14 ? source.libraries().dates[cid] : { createdAt: null, updatedAt: null });
    expect(destination.libraries().chats.find(chat => chat.id === chatId)?.lastMessageAt).toBe(version >= 14 ? source.libraries().chats.find(chat => chat.id === chatId)?.lastMessageAt : null);
    expect(destination.libraries().characters.map(item => item.id)).toEqual(expect.arrayContaining([cid,retained]));
    expect(readFileSync(path)).toEqual(input);
  });
  it('downloads a consistent portable SQLite snapshot and inspects/imports it without leaking credentials or owner authentication',async () => {
    const source = store('source'), backups = service(source,'source');
    const cid = character(source,'Mara'), chatId = chat(source,cid,'A saved story');
    source.regenerationDrafts.save(chatId, { turnId: source.snapshot(chatId).turns[0].id, baseRevision: 0, text: 'Unsent regeneration guidance' });
    source.drafts.save(chatId, { baseRevision: 0, edit: { editorId: randomUUID(), sequence: 1 }, text: 'Unsent synthetic material' });
    const connection = source.saveLibrary(source.libraryRevision(),'connections',{ name: 'Private model',endpoint: 'http://127.0.0.1:9999/v1',model: 'synthetic',contextWindow: 32000,maxOutputTokens: 1000,customParameters: {} },undefined,'SYNTHETIC_SECRET_ABC');
    source.sqlite.prepare("INSERT INTO owners VALUES ('owner','synthetic-salt','synthetic-owner-hash')").run();
    source.sqlite.prepare("INSERT INTO sessions VALUES ('synthetic-session-hash',9999999999999)").run();
    const record = "INSERT INTO cache_events(connection_id,chat_id,source,attempt_id,kind,started) VALUES (?,?,'generation','synthetic-cache-attempt','response',1)";
    const reset = "INSERT INTO cache_resets(connection_id,token,revision) VALUES (?,'synthetic-cache-reset',0)";
    source.sqlite.prepare(reset).run(connection);
    source.sqlite.prepare(record).run(connection, chatId);
    const snapshot = await bytes(backups), path = join(directory,'portable.sqlite'); writeFileSync(path,snapshot);
    const portable = new Database(path,{ readonly: true });
    expect(portable.prepare('SELECT * FROM runtime_owner').all()).toEqual([]);
    expect(portable.prepare('SELECT * FROM owners').all()).toEqual([]);
    expect(portable.prepare('SELECT * FROM sessions').all()).toEqual([]);
    expect(portable.prepare('SELECT * FROM regeneration_drafts').all()).toEqual([]);
    expect(portable.prepare('SELECT * FROM composer_drafts').all()).toEqual([]);
    expect(portable.prepare('SELECT * FROM cache_events').all()).toEqual([]);
    expect(portable.prepare('SELECT * FROM cache_resets').all()).toEqual([]);
    expect(portable.prepare('SELECT api_key FROM credentials WHERE id = ?').get(connection)).toEqual({ api_key: 'SYNTHETIC_SECRET_ABC' }); portable.close();
    expect(snapshot.includes(Buffer.from('synthetic-owner-hash'))).toBe(false);
    expect(snapshot.includes(Buffer.from('Unsent synthetic material'))).toBe(false);
    expect(snapshot.includes(Buffer.from('Unsent regeneration guidance'))).toBe(false);
    expect(source.regenerationDrafts.read(chatId).text).toBe('Unsent regeneration guidance');
    expect(snapshot.includes(Buffer.from('synthetic-cache-attempt'))).toBe(false);
    expect(snapshot.includes(Buffer.from('synthetic-cache-reset'))).toBe(false);
    expect(source.sqlite.prepare('SELECT count(*) FROM cache_events').pluck().get()).toBe(1);
    expect(source.sqlite.prepare('SELECT count(*) FROM cache_resets').pluck().get()).toBe(1);
    expect(source.drafts.read(chatId).text).toBe('Unsent synthetic material');
    const destination = store('destination'), target = service(destination,'destination');
    const retained = character(destination,'Current only');
    const retainedChat = chat(destination, retained, 'Retained story');
    const retainedConnection = destination.saveLibrary(destination.libraryRevision(), 'connections', source.connection(connection));
    const staleReset = cacheStatistics(destination, retainedConnection);
    const saveLocal = (id: string, text: string) => destination.drafts.save(id, { baseRevision: 0, edit: { editorId: randomUUID(), sequence: 1 }, text });
    seedTranscript(destination, destination.snapshot().revision, 'main', [{ user: 'Go.', assistant: 'There.', complete: true }]);
    for (const id of ['main', retainedChat]) {
      destination.regenerationDrafts.save(id, { turnId: destination.snapshot(id).turns[0].id, baseRevision: 0, text: 'Quietly.' });
    }
    saveLocal('main', 'This branch will be replaced.');
    saveLocal(retainedChat, 'This branch will be retained.');
    const review = await target.inspect(Readable.from([snapshot]), owner);
    expect(review.blockers).toEqual([]); expect(review.overlaps).toBeGreaterThan(0);
    const credentials = target.page(review.stageId,owner,'credentials',0);
    const leaf = target.leaf(review.stageId,owner,'credentials',credentials.items[0].key,0);
    expect(JSON.stringify(leaf)).not.toContain('SYNTHETIC_SECRET_ABC'); expect(leaf.fields).toContainEqual({ name: 'Saved API key',value: 'Present' });
    destination.sqlite.prepare(record).run(retainedConnection, retainedChat);
    destination.sqlite.prepare(reset).run(retainedConnection);
    expect(target.persistence.token).toBe(review.token);
    expect(() => target.commit(review.stageId,owner,receipt(review,false))).toThrow('overwrite approval');
    expect(destination.sqlite.prepare('SELECT count(*) FROM cache_events').pluck().get()).toBe(1);
    expect(destination.sqlite.prepare('SELECT count(*) FROM cache_resets').pluck().get()).toBe(1);
    const command = receipt(review); const outcome = target.commit(review.stageId,owner,command);
    expect(destination.sqlite.prepare('SELECT count(*) FROM cache_events').pluck().get()).toBe(0);
    expect(destination.sqlite.prepare('SELECT count(*) FROM cache_resets').pluck().get()).toBe(0);
    expect(cacheStatistics(destination, retainedConnection).connectionRevision).toBe(staleReset.connectionRevision);
    expect(() => resetCacheStatistics(destination, retainedConnection, staleReset.token, () => false)).toThrow('Cache statistics changed');
    expect(destination.snapshot(chatId).turns[0].assistant.text).toBe('Welcome, traveler.');
    expect(destination.regenerationDrafts.read(chatId).text).toBe('');
    expect(destination.regenerationDrafts.read('main').text).toBe('');
    expect(destination.regenerationDrafts.read(retainedChat).text).toBe('Quietly.');
    expect(destination.drafts.read(chatId).text).toBe('');
    expect(destination.drafts.read('main').text).toBe('');
    expect(destination.drafts.read(retainedChat).text).toBe('This branch will be retained.');
    expect(destination.libraries().characters.some(item => item.id === retained)).toBe(true);
    expect(destination.connectionApiKey(connection)).toBe('SYNTHETIC_SECRET_ABC');
    expect(target.commit(review.stageId,owner,command)).toEqual(outcome);
    target.close(); destination.close();
    const restarted = store('destination', undefined, false), restartedBackups = service(restarted,'destination');
    expect(restartedBackups.commit(review.stageId,owner,command)).toEqual(outcome);
    expect(restarted.snapshot(chatId).turns[0].variants).toHaveLength(1);
  });
  it('replaces an older chat aggregate instead of keeping newer children, while retaining equal-name different identities',async () => {
    const db = store('aggregate'), backups = service(db,'aggregate');
    const cid = character(db,'Same name'), chatId = chat(db,cid,'Old story');
    const before = db.snapshot(chatId);
    db.saveSettings(before.revision, { name: 'Synthetic', endpoint: 'http://localhost:1/v1', model: 'mock',
      contextWindow: 100_000, maxOutputTokens: 1_000, customParameters: {} }, before.settings, undefined, chatId);
    const saved = await bytes(backups);
    const extra = character(db,'Same name');
    for (const [user, assistant] of [['Newer input', 'Newer response'], ['Another input', 'Another response']]) {
      const command = db.begin(db.snapshot(chatId).revision, randomUUID(), user, chatId);
      db.finish(command.id, 'succeeded', assistant);
    }
    const newTurns = db.snapshot(chatId).turns.slice(1).map(turn => turn.id);
    const review = await backups.inspect(Readable.from([saved]), owner);
    expect(review.blockers).toEqual([]); expect(review.units.find(unit => unit.id === chatId)?.children).toBeGreaterThan(0);
    backups.commit(review.stageId,owner,receipt(review));
    expect(db.snapshot(chatId).turns.map(turn => turn.assistant.text)).toEqual(['Welcome, traveler.']);
    for (const id of newTurns) expect(db.sqlite.prepare('SELECT id FROM turns WHERE id = ?').get(id)).toBeUndefined();
    expect(db.libraries().characters.some(item => item.id === extra)).toBe(true);
  });
  it('wipe keeps the owner and current session, deletes content atomically and permits reimport of identical IDs',async () => {
    const db = store('wipe'), backups = service(db,'wipe');
    const cid = character(db,'Restorable'), chatId = chat(db,cid,'Restorable story'); const saved = await bytes(backups);
    db.sqlite.exec("INSERT INTO owners VALUES ('owner','salt','hash'); INSERT INTO sessions VALUES ('current',9999999999999); INSERT INTO sessions VALUES ('other',9999999999999)");
    const persistence = new BackupStore(db), initialEpoch = persistence.epoch;
    const command = { requestId: randomUUID(),digest: '0'.repeat(64),token: persistence.token,overwrite: true };
    const wipeStarted = Date.now();
    const outcome = persistence.commit(command,undefined,'current');
    const dates = db.libraries().dates;
    for (const id of ['default', 'default-context', 'default-en', 'default-context-en']) {
      const createdAt = dates[id]?.createdAt;
      if (!createdAt) throw new Error('Missing creation date for a restored factory preset');
      expect(Date.parse(createdAt)).toBeGreaterThanOrEqual(wipeStarted);
      expect(Date.parse(createdAt)).toBeLessThanOrEqual(Date.now());
      expect(dates[id]?.updatedAt).toBeNull();
    }
    expect(persistence.epoch).not.toBe(initialEpoch); expect(persistence.commit(command,undefined,'current')).toEqual(outcome);
    expect(db.libraries().dates).toEqual(dates);
    expect(db.libraries().chats).toEqual([]); expect(db.libraries().characters).toEqual([]);
    expect(db.sqlite.prepare('SELECT hash FROM sessions').all()).toEqual([{ hash: 'current' }]); expect(db.sqlite.prepare('SELECT id FROM owners').get()).toEqual({ id: 'owner' });
    const review = await backups.inspect(Readable.from([saved]), owner); expect(review.blockers).toEqual([]); backups.commit(review.stageId,owner,receipt(review));
    expect(db.snapshot(chatId).turns[0].assistant.text).toBe('Welcome, traveler.');
    expect(persistence.epoch).not.toBe(outcome.epoch);
    expect(() => persistence.commit({ ...command,digest: '1'.repeat(64) })).toThrow('different data');
  });
  it('cancel and stale review preserve all saved content, including a changed chat with unchanged library revision',async () => {
    const db = store('stale'), backups = service(db,'stale'); const cid = character(db,'Guide'), chatId = chat(db,cid,'Story');
    const saved = await bytes(backups), cancelled = await backups.inspect(Readable.from([saved]), owner);
    backups.cancel(cancelled.stageId,owner); expect(() => backups.commit(cancelled.stageId,owner,receipt(cancelled))).toThrow('expired');
    const review = await backups.inspect(Readable.from([saved]), owner), before = db.libraryRevision(), state = db.snapshot(chatId);
    db.editPart(state.revision,state.turns[0].id,'assistant','Local correction',chatId);
    expect(db.libraryRevision()).toBe(before);
    expect(() => backups.commit(review.stageId,owner,receipt(review))).toThrow('changed since review');
    expect(db.snapshot(chatId).turns[0].assistant.text).toBe('Local correction');
    const renewed = await backups.refresh(review.stageId,owner); expect(renewed.token).not.toBe(review.token);
    backups.commit(review.stageId,owner,receipt(renewed)); expect(db.snapshot(chatId).turns[0].assistant.text).toBe('Welcome, traveler.');
  });
  it('pages the reviewed comparison without reading the live dataset after a local edit', async () => {
    const db = store('pages'), backups = service(db, 'pages');
    for (let i = 0; i < 45; i++) db.tags.create(db.libraryRevision(), `Tag ${i}`);
    const review = await backups.inspect(Readable.from([await bytes(backups)]), owner);
    db.tags.create(db.libraryRevision(), 'New local tag');
    const digest = vi.spyOn(backups.persistence, 'token', 'get');
    const page = backups.review(review.stageId, owner, 40);
    expect(page.units.length).toBe(review.totalUnits - 40);
    expect(page.units[0].id).not.toBe(review.units[0].id);
    expect(page.token).toBe(review.token);
    expect(digest).not.toHaveBeenCalled();
    expect(() => backups.commit(review.stageId, owner, receipt(page))).toThrow('changed since review');
  });
  it('reports measured private-file work and checks the captured destination after a concurrent edit', async () => {
    const db = store('progress'), backups = service(db, 'progress');
    seedTranscript(db, db.snapshot().revision, 'main', Array.from({ length: 80 }, (_, i) => ({
      user: `Synthetic input ${i}`, assistant: 'Synthetic text. '.repeat(2000), complete: true,
    })));
    const saving = vi.fn<ReportBackupProgress>();
    const file = await backups.export('', saving);
    try {
      const partial = (calls: Parameters<ReportBackupProgress>[], phase: Parameters<ReportBackupProgress>[0]) =>
        calls.some(([name, done, total]) => name === phase && done !== undefined && total !== undefined && done > 0 && done < total);
      expect(partial(saving.mock.calls, 'snapshot')).toBe(true);
      expect(partial(saving.mock.calls, 'encrypt')).toBe(true);
      const before = backups.persistence.token;
      let changed = false;
      const opening = vi.fn<ReportBackupProgress>(phase => {
        if (phase === 'reconstruct' && !changed) {
          db.tags.create(db.libraryRevision(), 'Edited during inspection');
          changed = true;
        }
      });
      const review = await backups.inspect(Readable.from([readFileSync(file.path)]), owner, '', opening);
      expect(changed).toBe(true);
      expect(partial(opening.mock.calls, 'decrypt')).toBe(true);
      expect(opening.mock.calls).toContainEqual(['reconstruct', expect.any(Number), expect.any(Number)]);
      expect(opening.mock.calls).toContainEqual(['validate', expect.any(Number), expect.any(Number)]);
      const phases = opening.mock.calls.map(([phase]) => phase);
      expect([...new Set(phases)]).toEqual([
        'decrypt', 'snapshot', 'reconstruct', 'validate', 'references', 'sanitize', 'validateClean', 'referencesClean',
        'compare', 'merge', 'validateMerged', 'referencesMerged',
      ]);
      const trial = phases.slice(phases.indexOf('merge'));
      expect(trial).toContain('validateMerged');
      expect(trial.at(-1)).toBe('referencesMerged');
      expect(trial).not.toContain('validate');
      expect(review.token).toBe(before);
      expect(() => backups.commit(review.stageId, owner, receipt(review))).toThrow('changed since review');
      expect((await backups.refresh(review.stageId, owner)).token).toBe(backups.persistence.token);
    } finally { file.cleanup(); }
  });
  it('blocks conflicting tag identities and cross-kind records without changing destination state',async () => {
    const a = store('tag-a'), b = store('tag-b'), sa = service(a,'tag-a'), sb = service(b,'tag-b');
    a.tags.create(a.libraryRevision(),'Travel'); b.tags.create(b.libraryRevision(),'TRAVEL');
    const before = new BackupStore(b).token, review = await sb.inspect(Readable.from([await bytes(sa)]), owner);
    expect(review.blockers.join(' ')).toContain('Rename');
    expect(() => sb.commit(review.stageId,owner,receipt(review))).toThrow(); expect(new BackupStore(b).token).toBe(before);
    sb.cancel(review.stageId,owner);
    const c = character(a,'Kind conflict');
    b.sqlite.prepare('INSERT INTO library (id,kind,revision,data) VALUES (?,\'prompts\',0,?)').run(c,JSON.stringify(defaultPrompt));
    const collision = await sb.inspect(Readable.from([await bytes(sa)]), owner); expect(collision.blockers.length).toBeGreaterThan(0);
  });
  it('rejects malicious schemas, future/corrupt files and dangling or inconsistent records, preserving the input bytes',async () => {
    const db = store('untrusted'), backups = service(db,'untrusted'), snapshot = await bytes(backups), before = new BackupStore(db).token;
    await expect(backups.inspect(Readable.from([Buffer.from('not a database')]), owner)).rejects.toThrow();
    for (const sql of ["UPDATE library SET created_at = 'not-a-date'",'PRAGMA user_version = 999','CREATE TRIGGER injected AFTER INSERT ON chats BEGIN DELETE FROM owners; END',"INSERT INTO library (id,kind,revision,data) VALUES ('bad','unknown',0,'{}')", "INSERT INTO chats (id,revision,settings) VALUES ('bad',0,'{}')"]) {
      const path = join(directory,randomUUID()+'.sqlite'); writeFileSync(path,snapshot); const altered = new Database(path); altered.exec(sql); altered.close();
      const original = readFileSync(path); await expect(backups.inspect(Readable.from([original]), owner)).rejects.toThrow(); expect(readFileSync(path)).toEqual(original);
    }
    expect(new BackupStore(db).token).toBe(before);
  }, 20000);
  it('bounds record branches and leaf text and binds staging to its session',async () => {
    const db = store('bounded'), backups = service(db,'bounded');
    for (let i=0;i<55;i++) character(db,`Character ${i}`);
    const review = await backups.inspect(Readable.from([await bytes(backups)]), owner);
    const page = backups.page(review.stageId,owner,'library',0); expect(page.items).toHaveLength(backupLimits.page); expect(page.total).toBe(59);
    expect(backups.page(review.stageId,owner,'library',40).items).toHaveLength(19);
    expect(() => backups.page(review.stageId,'another-session','library',0)).toThrow('expired');
    expect(review.units).toHaveLength(backupLimits.page);
  });
  it('supports migration from a populated schema-12 input without modifying its source',async () => {
    const db = store('old'), backups = service(db,'old'); const cid = character(db,'Old guide'), chatId = chat(db,cid,'Old story');
    const path = join(directory,'old-input.sqlite'); writeFileSync(path,await bytes(backups)); const old = new Database(path);
    old.exec("DELETE FROM library WHERE id IN ('default-en', 'default-context-en')");
    restoreLegacyPictureSchema(old);
    removeBranchSchema(old);
    removeSortingSchema(old);
    old.exec('DROP TABLE backup_metadata; DROP TABLE dataset_state; DROP TABLE data_commands; PRAGMA user_version = 12'); old.close(); const source = readFileSync(path);
    const review = await backups.inspect(Readable.from([source]), owner); expect(review.metadata).toBeNull(); expect(review.blockers).toEqual([]);
    backups.commit(review.stageId,owner,receipt(review)); expect(db.snapshot(chatId).turns[0].assistant.text).toBe('Welcome, traveler.'); expect(readFileSync(path)).toEqual(source);
  });
});

it('protects authenticated routes and rejects old-tab commands even when restored numeric revisions match',async () => {
  const app = await createStoryApp({ database: join(directory,'http.sqlite') });
  let cookie = '';
  const command = async (url: string,payload: unknown,epoch = 'initial',method: 'POST'|'PUT' = 'POST') => app.app.inject({ method,url,headers: { host: 'localhost',origin: 'http://localhost','content-type': 'application/json',cookie,'x-ore-epoch': epoch },payload: JSON.stringify(payload) });
  try {
    expect((await app.app.inject({ method: 'POST',url: '/api/data/backup',headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },payload: { password: '' } })).statusCode).toBe(401);
    const setup = await command('/api/setup',{ password: 'synthetic-owner-password' }); cookie = String(setup.headers['set-cookie']).split(';')[0];
    const revision = app.store.snapshot().revision;
    const downloaded = await command('/api/data/backup', { password: '' });
    expect(downloaded.statusCode).toBe(200); expect(downloaded.headers['content-disposition']).toContain('ORE-backup');
    const rejected = await app.app.inject({ method: 'POST',url: '/api/data/stages',headers: { host: 'localhost',origin: 'http://localhost','content-type': 'application/octet-stream',cookie },payload: Buffer.alloc(100) });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json()).toEqual({ code: 'invalid_backup',message: 'This file is not a valid ORE backup.',localized: { key: 'errors.invalidBackup', fallback: 'This file is not a valid ORE backup.' },details: 'File does not have the SQLite 3 header signature.' });
    expect(app.store.snapshot().revision).toBe(revision);
    const staged = await app.app.inject({ method: 'POST',url: '/api/data/stages',headers: { host: 'localhost',origin: 'http://localhost','content-type': 'application/octet-stream',cookie },payload: downloaded.rawPayload });
    expect(staged.statusCode,staged.body).toBe(200);
    const review = staged.json<BackupReview>(), input = receipt(review);
    const committed = await command(`/api/data/stages/${review.stageId}/import`,input); expect(committed.statusCode,committed.body).toBe(200);
    expect(app.store.snapshot().revision).toBe(revision);
    const { instructions: _instructions,character: _character,persona: _persona,...settings } = app.store.snapshot().settings;
    const stale = await command('/api/chats/main/selections',{ revision,settings },'initial','PUT'); expect(stale.statusCode).toBe(409); expect(stale.json().code).toBe('dataset_changed');
    const replay = await command(`/api/data/stages/${review.stageId}/import`,input); expect(replay.json()).toEqual(committed.json());
    const fresh = await command('/api/chats/main/selections',{ revision,settings },datasetEpoch(app.store.sqlite),'PUT'); expect(fresh.statusCode,fresh.body).toBe(200);
  } finally { await app.app.close(); }
});

it('keeps inspection bounded for a 4,000-turn synthetic transcript',async () => {
  const db = store('large'), backups = service(db,'large');
  seedTranscript(db, db.snapshot().revision,'main',Array.from({ length: 4000 },(_,i) => ({ user: `Turn ${i+1}: ${'Synthetic source prose. '.repeat(40)}`,assistant: 'Synthetic saved response. '.repeat(40),complete: true })));
  const file = await backups.export();
  let review: BackupReview;
  try { review = await backups.inspect(createReadStream(file.path), owner); }
  finally { file.cleanup(); }
  expect(review.blockers).toEqual([]);
  const first = backups.page(review.stageId,owner,'turns',0,'main'), last = backups.page(review.stageId,owner,'turns',3960,'main');
  expect(first.total).toBe(4000); expect(first.items).toHaveLength(40); expect(last.items).toHaveLength(40); expect(last.items.at(-1)?.label).toBe('Turn 4000'); expect(JSON.stringify(first).length).toBeLessThan(10000);
  expect(backups.leaf(review.stageId,owner,'turns',first.items[0].key,0).text?.length).toBeLessThanOrEqual(8192);
}, process.platform === 'win32' ? 60_000 : 15_000);
