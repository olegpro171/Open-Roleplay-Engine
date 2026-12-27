import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeAll, expect, test } from 'vitest';
import { restoreLegacyPictureSchema } from '../src/persistence/legacy-pictures.js';
import { Store } from '../src/persistence/store.js';
import { PictureProcessor, type PreparedPicture } from '../src/server/pictures.js';
import { databaseSchemaVersion } from '../src/shared/build-info.js';
import { turnPictureMarkdown, type AttachTurnPictures } from '../src/shared/turn-pictures.js';
import { quadrantPicture } from './support/pictures.js';
import { openStoryStore } from './support/story-fixture.js';
import { seedTranscript } from './support/transcript-fixture.js';

let picture: PreparedPicture;
let second: PreparedPicture;
beforeAll(async () => {
  const processor = new PictureProcessor();
  try {
    picture = await processor.process(await quadrantPicture());
    second = await processor.process(await quadrantPicture('jpeg'));
  } finally { await processor.close(); }
});

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'ore-turn-pictures-'));
  const path = join(directory, 'story.sqlite');
  let store = openStoryStore(path);
  cleanup.push(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const revision = (chat = 'main') => store.chatHeader(chat).revision;
  const assets = () => store.sqlite.prepare('SELECT digest FROM picture_assets ORDER BY rowid').pluck().all();
  const message = (position = 0, chat = 'main') => store.readTurns(chat)[position];
  function command(part: 'user' | 'assistant' = 'assistant', position = 0): AttachTurnPictures {
    const turn = message(position);
    return { part, revision: revision(), partRevision: turn[part].revision, requestId: randomUUID(),
      variantId: part === 'assistant' ? turn.assistant.variantId ?? null : null };
  }
  function copy(through?: string) {
    const input = { revision: revision(), requestId: randomUUID(), name: 'Copy', through };
    const source = store.forkSource('main', input);
    return store.commitBranch('main', input, source, source.snapshot.context);
  }
  store.saveSettings(0, { name: 'Synthetic', endpoint: 'http://localhost/v1', model: 'mock',
    contextWindow: 32_000, maxOutputTokens: 256, customParameters: {} }, store.chatHeader().settings);
  seedTranscript(store, revision(), 'main', [{ user: '\nI knock.\r\n', assistant: 'The door opens.', complete: true }]);
  return { get store() { return store; }, directory, path, revision, command, copy, assets, message,
    reopen() { store.close(); store = new Store(path); } };
}

test('upgrades a populated schema 30 atomically and preserves its selected and unselected responses', () => {
  const f = fixture();
  f.store.writeManual('main', { turnId: f.message().id, revision: f.revision(), requestId: randomUUID(), text: 'Silence.', select: false });
  const before = f.store.snapshot();
  restoreLegacyPictureSchema(f.store.sqlite);
  f.store.sqlite.pragma('user_version=30');
  f.store.close();
  const migrations = join(f.directory, 'migrations');
  cpSync('migrations', migrations, { recursive: true });
  appendFileSync(join(migrations, '0031_turn_pictures.sql'), '\nSELECT * FROM failed_picture_upgrade;');
  expect(() => new Store(f.path, migrations)).toThrow('failed_picture_upgrade');
  const failed = new Database(f.path, { readonly: true });
  try {
    expect(failed.pragma('user_version', { simple: true })).toBe(30);
    expect(failed.prepare("SELECT 1 FROM sqlite_schema WHERE name='turn_picture_refs'").get()).toBeUndefined();
  } finally { failed.close(); }
  f.reopen();
  expect(f.store.sqlite.pragma('user_version', { simple: true })).toBe(databaseSchemaVersion);
  expect(f.store.snapshot()).toEqual(before);
  expect(f.store.turnPictures.list('main', f.message().id)).toEqual([]);
});

test('commits an ordered batch once, preserves imported lines, and recovers the receipt even after deletion', () => {
  const f = fixture(), turn = f.message(), input = f.command('user');
  const upload = () => f.store.turnPictures.attach('main', turn.id, input, [picture, second, picture]);
  f.store.sqlite.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON branch_commands BEGIN SELECT RAISE(ABORT,'test receipt failure'); END");
  expect(upload).toThrow('test receipt failure');
  expect(f.message()).toEqual(turn);
  expect(f.revision()).toBe(input.revision);
  expect(f.assets()).toEqual([]);
  f.store.sqlite.exec('DROP TRIGGER fail_receipt');
  const result = upload();
  expect(result).toMatchObject({ revision: input.revision + 1, partRevision: 1 });
  expect(new Set(result.keys).size).toBe(3);
  expect(f.message().user.text).toBe([turn.user.text, ...result.keys.map(turnPictureMarkdown)].join('\n\n'));
  expect(f.assets()).toEqual([picture.digest, second.digest]);
  expect(f.store.turnPictures.preview('main', turn.id, null, result.keys[1])).toEqual(second.preview);
  f.reopen();
  expect(upload()).toEqual(result);
  expect(f.revision()).toBe(result.revision);
  expect(f.store.operatorRequests.lookup(input).matches).toEqual([{ kind: 'attach_turn_pictures', status: 'succeeded', ...result }]);
  expect(() => f.store.turnPictures.attach('main', turn.id, input, [second, picture, picture])).toThrow(expect.objectContaining({ code: 'request_id_conflict' }));
  f.store.deleteTurn(f.revision(), turn.id);
  expect(f.assets()).toEqual([]);
  expect(upload()).toEqual(result);
  expect(f.store.readTurns('main')).toHaveLength(0);
  expect(f.assets()).toEqual([]);
  f.store.sqlite.prepare('UPDATE dataset_state SET epoch=?').run(randomUUID());
  expect(f.store.operatorRequests.lookup(input).matches).toEqual([]);
  expect(upload).toThrow(expect.objectContaining({ code: 'request_id_conflict' }));
});

test('rejects stale, busy and invalid Markdown targets without mutating the saved message or assets', () => {
  const f = fixture(), turn = f.message(), old = f.command();
  const attach = (input: AttachTurnPictures) => f.store.turnPictures.attach('main', turn.id, input, [picture]);
  const attempt = f.store.beginRegeneration(f.revision(), randomUUID(), turn.id, 'main');
  expect(() => attach(f.command())).toThrow(expect.objectContaining({ code: 'generation_running' }));
  f.store.finish(attempt.id, 'succeeded', 'Another reply.');
  expect(() => attach(old)).toThrow(expect.objectContaining({ code: 'revision_conflict' }));
  expect(() => attach({ ...f.command(), partRevision: old.partRevision })).toThrow(expect.objectContaining({ code: 'turn_edit_conflict' }));
  expect(() => attach({ ...f.command(), variantId: old.variantId })).toThrow(expect.objectContaining({ code: 'turn_edit_conflict' }));
  f.store.editPart(f.revision(), turn.id, 'assistant', '~~~\nunfinished');
  const message = f.message();
  expect(() => attach(f.command())).toThrow(expect.objectContaining({ code: 'turn_picture_placement' }));
  expect(f.message()).toEqual(message);
  expect(f.assets()).toEqual([]);
});

test('regeneration keeps the original asset, continuation shares it, and deleting the last rendered reference frees it', () => {
  const f = fixture(), turn = f.message(), input = f.command();
  const { keys: [key] } = f.store.turnPictures.attach('main', turn.id, input, [picture]);
  const original = input.variantId!;
  const image = turnPictureMarkdown(key);
  const regenerate = f.store.beginRegeneration(f.revision(), randomUUID(), turn.id, 'main');
  f.store.finish(regenerate.id, 'succeeded', 'Different.');
  const other = f.message().assistant.variantId!;
  expect(f.store.turnPictures.preview('main', turn.id, original, key)).toEqual(picture.preview);
  expect(() => f.store.turnPictures.preview('main', turn.id, other, key)).toThrow(expect.objectContaining({ code: 'picture_not_found' }));
  expect(() => f.store.editPart(f.revision(), turn.id, 'assistant', image)).toThrow(expect.objectContaining({ code: 'turn_picture_missing' }));
  f.store.selectVariant(f.revision(), turn.id, original, 'main');
  const extend = f.store.beginCompletedResponse(f.revision(), randomUUID(), turn.id, 'main', 'continuation');
  f.store.finish(extend.id, 'succeeded', 'I enter.');
  const continued = f.message().assistant.variantId!;
  expect(f.store.turnPictures.preview('main', turn.id, continued, key)).toEqual(picture.preview);
  f.store.editPart(f.revision(), turn.id, 'assistant', 'I enter.');
  expect(f.store.turnPictures.list('main', turn.id)).toEqual([{ variantId: original, key }]);
  f.store.selectVariant(f.revision(), turn.id, original, 'main');
  f.store.editPart(f.revision(), turn.id, 'assistant', image + ' Door. ' + image);
  f.store.editPart(f.revision(), turn.id, 'assistant', '![garden][scene]\n\n[scene]: ore-image:' + key);
  expect(f.assets()).toEqual([picture.digest]);
  f.store.editPart(f.revision(), turn.id, 'assistant', 'Example only: `' + image + '`');
  expect(f.assets()).toEqual([]);
});

test('forks copy only retained players and all their variants, with independent ownership across chat and branch deletion', () => {
  const f = fixture(), turn = f.message();
  const { keys: [player] } = f.store.turnPictures.attach('main', turn.id, f.command('user'), [picture]);
  const { keys: [reply] } = f.store.turnPictures.attach('main', turn.id, f.command(), [picture]);
  f.store.writeManual('main', { revision: f.revision(), requestId: randomUUID(), turnId: turn.id, text: 'Alternative.', select: true });
  const next = f.store.writeManual('main', { revision: f.revision(), requestId: randomUUID(), assistant: 'The end.' });
  f.store.turnPictures.attach('main', next.turnId, f.command('assistant', 1), [second]);
  const fork = f.copy(turn.id), duplicate = f.copy();
  const copied = f.message(0, fork);
  expect(f.store.readTurns(fork)).toHaveLength(1);
  expect(f.store.turnPictures.list(fork, copied.id)).toEqual([{ variantId: null, key: player }, { variantId: copied.variants![0].id, key: reply }]);
  expect(f.store.turnPictures.preview(fork, copied.id, copied.variants![0].id, reply)).toEqual(picture.preview);
  expect(() => f.store.turnPictures.preview(fork, turn.id, null, player)).toThrow(expect.objectContaining({ code: 'picture_not_found' }));
  f.store.deleteTurn(f.revision(), next.turnId);
  expect(f.assets()).toEqual([picture.digest, second.digest]);
  f.store.deleteBranch(duplicate, f.revision(duplicate));
  expect(f.assets()).toEqual([picture.digest]);
  const review = f.store.reviewBranchDeletion('main', f.revision());
  f.store.deleteBranch('main', f.revision(), review.token);
  expect(f.store.turnPictures.preview(fork, copied.id, null, player)).toEqual(picture.preview);
  f.store.deleteChat(f.revision(fork), fork);
  expect(f.assets()).toEqual([]);
  expect(f.store.sqlite.pragma('foreign_key_check')).toEqual([]);
});

test('an identical portrait and saved message share one original and survive independent removals', () => {
  const f = fixture(), turn = f.message();
  const attach = () => f.store.turnPictures.attach('main', turn.id, f.command(), [picture]);
  attach();
  const { id } = f.store.saveCharacter({
    kind: 'characters', requestId: randomUUID(), revision: f.store.libraryRevision(), tagIds: [], expectedPicture: null,
    data: { name: 'Mira', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', lorebookId: null },
    picture: { mode: 'replace', base64: picture.original.toString('base64'), crop: picture.crop },
  }, undefined, picture);
  expect(f.assets()).toEqual([picture.digest]);
  f.store.editPart(f.revision(), turn.id, 'assistant', turn.assistant.text);
  expect(f.store.pictures.resource(id, f.store.pictures.get(id)!.key, 'original').bytes).toEqual(picture.original);
  const { keys: [key] } = attach();
  expect(f.assets()).toEqual([picture.digest]);
  f.store.deleteLibrary(f.store.libraryRevision(), 'characters', id);
  expect(f.store.turnPictures.preview('main', turn.id, turn.assistant.variantId!, key)).toEqual(picture.preview);
  f.store.deleteTurn(f.revision(), turn.id);
  expect(f.assets()).toEqual([]);
});

test('pending player messages can own pictures, unsaved replies cannot, and imported references stay inert', () => {
  const f = fixture();
  const send = f.store.begin(f.revision(), randomUUID(), 'I wait.');
  f.store.finish(send.id, 'cancelled', '');
  const pending = f.message(1);
  expect(() => f.store.turnPictures.attach('main', pending.id, f.command('assistant', 1), [picture]))
    .toThrow(expect.objectContaining({ code: 'pending_response' }));
  const { keys: [key] } = f.store.turnPictures.attach('main', pending.id, f.command('user', 1), [picture]);
  expect(f.message(1).complete).toBe(false);
  const retry = f.store.begin(f.revision(), randomUUID());
  f.store.finish(retry.id, 'succeeded', 'Silence.');
  const { id: imported } = f.store.importBranch('main', {
    name: 'Imported', requestId: randomUUID(),
    turns: [{ user: f.message(1).user.text, assistant: 'Silence.', complete: true }],
  });
  const target = f.message(0, imported);
  f.store.editPart(f.revision(imported), target.id, 'user', 'Earlier. ' + target.user.text, imported);
  expect(f.store.turnPictures.list(imported, target.id)).toEqual([]);
  expect(() => f.store.turnPictures.preview(imported, target.id, null, key)).toThrow(expect.objectContaining({ code: 'picture_not_found' }));
  expect(f.store.turnPictures.preview('main', pending.id, null, key)).toEqual(picture.preview);
  f.store.deleteTurn(f.revision(), pending.id);
  expect(f.assets()).toEqual([]);
});
