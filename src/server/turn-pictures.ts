import { Readable } from 'node:stream';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import type { Store } from '../persistence/store.js';
import { message } from '../shared/localization.js';
import { turnPictureUploadSchema } from '../shared/turn-pictures.js';
import { withUploadStream } from './binary-upload.js';
import { pictureDigest, type PictureProcessor, type PreparedPicture } from './pictures.js';

export const turnPicturesRoute = '/api/chats/:chatId/turns/:id/pictures';
const uploadQuery = z.strictObject({ command: z.string().max(2048) });
const interrupted = () => new AppError(400, 'picture_upload_interrupted', message('turn_pictures.interrupted'));

// The ordered size list bounds both individual files and total allocation.
// A partial batch is never a valid command, even with chunked transfer.
async function readFiles(stream: Readable, length: string | undefined, sizes: number[], shutdown: AbortSignal) {
  const expected = sizes.reduce((sum, size) => sum + size, 0);
  if (length !== undefined && Number(length) !== expected) throw interrupted();
  return withUploadStream(stream, shutdown, interrupted, async input => {
    const bytes = Buffer.allocUnsafe(expected);
    let offset = 0;
    for await (const chunk of input.iterator({ destroyOnReturn: false })) {
      if (!Buffer.isBuffer(chunk) || offset + chunk.length > expected) throw interrupted();
      chunk.copy(bytes, offset);
      offset += chunk.length;
    }
    if (offset !== expected) throw interrupted();
    offset = 0;
    return sizes.map(size => {
      const file = bytes.subarray(offset, offset + size);
      offset += size;
      return file;
    });
  });
}

export class TurnPictureUploads {
  private busy = false;
  constructor(private readonly processor: PictureProcessor, private readonly shutdown: AbortSignal) {}

  async save(store: Store, chatId: string, turnId: string, query: unknown, body: unknown, length?: string) {
    if (this.busy) throw new AppError(429, 'pictures_busy', message('errors.picture_processing_is_busy_try_again_shortly'));
    const { command } = uploadQuery.parse(query);
    let parsed: unknown;
    try { parsed = JSON.parse(command); } catch { throw interrupted(); }
    const { sizes, ...target } = turnPictureUploadSchema.parse(parsed);
    const stream = z.instanceof(Readable).parse(body);
    this.busy = true;
    try {
      const files = await readFiles(stream, length, sizes, this.shutdown);
      const saved = store.turnPictures.receipt(chatId, turnId, target, files.map(pictureDigest));
      if (saved) return saved;
      store.turnPictures.checkTarget(chatId, turnId, target);
      const prepared: PreparedPicture[] = [];
      for (const file of files) prepared.push(await this.processor.process(file, undefined, this.shutdown));
      return store.turnPictures.attach(chatId, turnId, target, prepared);
    } finally { this.busy = false; }
  }
}
