import { randomUUID } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import { modelText } from '../src/core/model-text.js';
import { appendTurnPictures, turnPictureKeys } from '../src/core/turn-pictures.js';
import { PictureProcessor } from '../src/server/pictures.js';
import { TurnPictureUploads } from '../src/server/turn-pictures.js';
import { fixture } from './support/operator-provider.js';
import { pixel, quadrantPicture } from './support/pictures.js';
import { seedTranscript } from './support/transcript-fixture.js';

const prose = { user: 'I wait.', assistant: 'The sun sets.', complete: true };
const result = z.object({ revision: z.number(), partRevision: z.number(), keys: z.array(z.uuid()) });

test('only rendered local Markdown images retain keys and an appended batch preserves prior prose', () => {
  const [a, b] = [randomUUID(), randomUUID()];
  const inline = `![](ore-image:${a})`;
  const definition = `[scene]: ore-image:${b}`;
  expect(turnPictureKeys(`\`${inline}\`\n\n[link](ore-image:${a})\n\n${definition}`)).toEqual(new Set());
  expect(turnPictureKeys(`${inline} ![caption][scene]\n\n${definition}`)).toEqual(new Set([a, b]));
  expect(() => appendTurnPictures('~~~md\nexample', [a])).toThrow(/Markdown/);
  expect(() => appendTurnPictures('a'.repeat(100_000), [a])).toThrow(/limit/);
  for (const text of ['', prose.assistant, '\r\nImported text\r\n', 'Hello\n\n![](https://example.org/image.jpg)']) {
    expect(modelText(appendTurnPictures(text, [a, b]))).toEqual(modelText(text));
  }
});

test('authenticated ordered batches are atomic, scoped to their message and replayable without duplicate pictures', async () => {
  const { app, store, headers, revision, mock } = await fixture();
  seedTranscript(store, revision(), 'main', [prose, { ...prose, assistant: '~~~md\nexample' }]);
  const [turn, unclosed] = store.readTurns('main');
  const [png, jpeg] = await Promise.all([quadrantPicture(), quadrantPicture('jpeg')]);
  const target = { revision: revision(), partRevision: 0, variantId: turn.assistant.variantId, part: 'assistant', requestId: randomUUID() };
  const path = `/api/chats/main/turns/${turn.id}/pictures`;
  function upload(files: Buffer[], change: object = {}, id = turn.id) {
    const query = new URLSearchParams({ command: JSON.stringify({ ...target, sizes: files.map(file => file.length), ...change }) });
    return { method: 'POST' as const, url: `/api/chats/main/turns/${id}/pictures?${query}`, payload: Buffer.concat(files),
      headers: { ...headers, 'content-type': 'application/octet-stream' } };
  }
  const batch = upload([png, jpeg]);
  expect((await app.inject({ ...batch, headers: { ...batch.headers, cookie: '' } })).statusCode).toBe(401);
  expect((await app.inject({ ...batch, headers: { ...batch.headers, origin: 'https://example.org' } })).statusCode).toBe(403);
  expect((await app.inject({ ...batch, headers: { ...batch.headers, 'x-ore-epoch': 'obsolete' } })).statusCode).toBe(409);
  for (const sizes of [[0], [10_000_001], [1], Array(9).fill(1), [png.length + 1]]) {
    expect((await app.inject(upload([png], { sizes }))).statusCode).toBe(400);
  }
  expect((await app.inject(upload([png, Buffer.from('invalid image')]))).statusCode).toBe(422);
  expect((await app.inject(upload([png], { variantId: unclosed.assistant.variantId }, unclosed.id))).json()).toMatchObject({ code: 'turn_picture_placement' });
  expect(store.readTurns('main')).toEqual([turn, unclosed]);
  expect(store.sqlite.prepare('SELECT count(*) FROM picture_assets').pluck().get()).toBe(0);
  const saved = await app.inject(batch);
  expect(saved.statusCode, saved.body).toBe(200);
  const { keys, partRevision } = result.parse(saved.json());
  expect(keys).toHaveLength(2);
  expect((await app.inject(batch)).json()).toEqual(saved.json());
  expect((await app.inject(upload([jpeg, png]))).statusCode).toBe(409);
  expect((await app.inject(upload([png], { requestId: randomUUID() }))).statusCode).toBe(409);
  expect(store.readTurns('main')[0].assistant).toMatchObject({
    text: `The sun sets.\n\n![](ore-image:${keys[0]})\n\n![](ore-image:${keys[1]})`, revision: partRevision,
  });
  const url = `${path}/${keys[0]}?variantId=${target.variantId}`;
  const preview = await app.inject({ url, headers });
  expect(preview.headers).toMatchObject({ 'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-cache' });
  expect(await pixel(preview.rawPayload)).toEqual([240, 30, 30, 255]);
  const cached = { ...headers, 'if-none-match': String(preview.headers.etag) };
  expect((await app.inject({ url, headers: cached })).statusCode).toBe(304);
  expect((await app.inject({ url, headers: { ...cached, cookie: '' } })).statusCode).toBe(401);
  for (const other of [url.split('?')[0], url.replace(turn.id, unclosed.id), url.replace('/main/', '/other/')]) {
    expect((await app.inject({ url: other, headers: cached })).statusCode).toBe(404);
  }
  expect(mock.requests).toHaveLength(0);
});

test('MCP attaches, reads, moves and removes pictures under the appropriate grants without sending them to a provider', async () => {
  const { store, revision, mock, connect, configure, idle } = await fixture();
  seedTranscript(store, revision(), 'main', [prose]);
  const note = store.authorNote('main');
  store.saveAuthorNote('main', { revision: note.revision, settings: { ...note.settings, automaticGuidanceEnabled: true } });
  const { call, rpc } = await connect(true);
  const { id } = store.readTurns('main')[0];
  const at = { chatId: 'main', id };
  const requestId = randomUUID();
  const input = { revision: revision(), requestId, part: 'user', variantId: null, partRevision: 0, pictures: [(await quadrantPicture('webp')).toString('base64')] };
  const attach = { ...at, action: 'attach_turn_pictures', input };
  await configure(true, true, { edit: false });
  expect(await call('ore_edit', attach)).toMatchObject({ isError: true, value: { missing: ['edit'] } });
  await configure(true);
  expect(await call('ore_edit', { ...attach, expectedGroupId: 'other' })).toMatchObject({ isError: true, value: { code: 'group_mismatch' } });
  const success = await call('ore_edit', attach);
  expect(success.isError, JSON.stringify(success)).toBe(false);
  const { keys: [key] } = result.parse(success.value);
  expect(await call('ore_edit', attach)).toEqual(success);
  expect((await call('ore_read', { action: 'request_status', input: { requestId } })).value)
    .toMatchObject({ matches: [{ kind: 'attach_turn_pictures', keys: [key], status: 'succeeded' }] });
  expect((await call('ore_read', { ...at, action: 'list_turn_pictures' })).value).toEqual({ pictures: [{ variantId: null, key }] });
  const image = await rpc('tools/call', { name: 'ore_read', arguments: { ...at, action: 'turn_picture', key } });
  expect(image).toMatchObject({ content: [{ type: 'image', mimeType: 'image/png', data: expect.stringMatching(/^iVBOR/) }] });
  const edit = (text: string) => ({ ...at, part: 'user', action: 'edit_turn', input: { requestId: randomUUID(), revision: revision(), text } });
  const moved = `![](ore-image:${key})\n\nI wait.`;
  expect((await call('ore_edit', edit(moved))).value).toMatchObject({ guidanceStarted: false });
  const remove = edit(prose.user);
  const { action, ...check } = remove;
  expect((await call('ore_help', { action, check })).value).toMatchObject({ permissionCheck: { allowed: false, missing: ['delete'] } });
  expect(await call('ore_edit', remove)).toMatchObject({ isError: true, value: { missing: ['delete'] } });
  expect(store.readTurns('main')[0].user.text).toBe(moved);
  expect(mock.requests).toHaveLength(0);
  expect((await call('ore_generate', { action: 'send', chatId: 'main', input: { revision: revision(), requestId: randomUUID(), text: 'I wave.' } })).isError).toBe(false);
  await idle();
  expect(mock.requests).toHaveLength(1);
  expect(mock.requests[0].body.messages).toContainEqual({ role: 'user', content: prose.user });
  expect(JSON.stringify(mock.requests)).not.toContain(key);
  await configure(true, true, { delete: true });
  expect((await call('ore_edit', edit(prose.user))).value).toMatchObject({ guidanceStarted: false });
  await idle();
  expect(mock.requests).toHaveLength(1);
  expect(store.turnPictures.list('main', id)).toEqual([]);
  expect(await call('ore_edit', attach)).toEqual(success);
  expect((await call('ore_read', { ...at, action: 'turn_picture', key })).isError).toBe(true);
});

test('an archived reply attachment marks memory stale and an explicit repair revalidates it without another model call', async () => {
  const { store, revision, mock, connect, idle } = await fixture(4);
  const { call } = await connect(true);
  const memory = async (mode: 'prepare' | 'repair') => {
    const response = await call('ore_generate', { action: 'prepare_memory', chatId: 'main',
      input: { revision: revision(), requestId: randomUUID(), mode } });
    const { jobId } = z.object({ jobId: z.uuid() }).parse(response.value);
    await idle();
    return store.contexts.job(jobId);
  };
  expect(await memory('prepare')).toMatchObject({ status: 'succeeded', generatedCount: 1 });
  const [turn] = store.readTurns('main');
  const previous = store.snapshot().context;
  expect(previous.archivedTurnIds).toContain(turn.id);
  const reply = await call('ore_edit', { action: 'attach_turn_pictures', chatId: 'main', id: turn.id,
    input: { revision: revision(), requestId: randomUUID(), part: 'assistant', variantId: turn.assistant.variantId,
      partRevision: turn.assistant.revision, pictures: [(await quadrantPicture()).toString('base64')] } });
  expect(reply.isError).toBe(false);
  const status = async () => (await call('ore_read', { action: 'story', chatId: 'main', input: { detail: 'full' } })).value;
  expect(await status()).toMatchObject({ memory: { stale: true } });
  expect(await memory('repair')).toMatchObject({ status: 'succeeded', revalidatedCount: 1 });
  expect(await status()).toMatchObject({ memory: { stale: false } });
  const updated = store.snapshot().context;
  expect(updated.archivedTurnIds).toEqual(previous.archivedTurnIds);
  expect(updated.summaries).toEqual(expect.arrayContaining(previous.summaries));
  expect(mock.requests).toHaveLength(1);
});

test('interrupted streams release the upload slot and an edit during image preparation wins', async () => {
  const { store, revision } = await fixture();
  seedTranscript(store, revision(), 'main', [prose]);
  const turn = store.readTurns('main')[0];
  const file = await quadrantPicture();
  const command = JSON.stringify({ requestId: randomUUID(), part: 'user', variantId: null,
    revision: revision(), partRevision: 0, sizes: [file.length] });
  const processor = new PictureProcessor();
  const uploads = new TurnPictureUploads(processor, new AbortController().signal);
  const save = (body: Readable) => uploads.save(store, 'main', turn.id, { command }, body);
  try {
    const stream = new PassThrough();
    const pending = save(stream);
    stream.write(file.subarray(0, 10));
    await expect(save(Readable.from([file]))).rejects.toMatchObject({ code: 'pictures_busy' });
    stream.destroy();
    await expect(pending).rejects.toMatchObject({ code: 'picture_upload_interrupted' });

    const process = processor.process.bind(processor);
    vi.spyOn(processor, 'process').mockImplementationOnce(async bytes => {
      expect(store.sqlite.inTransaction).toBe(false);
      store.editPart(revision(), turn.id, 'user', 'Newer player text.');
      return process(bytes);
    });
    await expect(save(Readable.from([file]))).rejects.toMatchObject({ code: 'revision_conflict' });
    expect(store.readTurns('main')[0].user.text).toBe('Newer player text.');
    expect(store.turnPictures.list('main', turn.id)).toEqual([]);
    expect(store.sqlite.prepare('SELECT count(*) FROM picture_assets').pluck().get()).toBe(0);
  } finally { await processor.close(); }
});
