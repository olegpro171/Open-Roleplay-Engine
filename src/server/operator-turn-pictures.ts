import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { message } from '../shared/localization.js';
import { pictureBase64Schema } from '../shared/pictures.js';
import { attachTurnPicturesSchema, maxTurnPicturesPerUpload } from '../shared/turn-pictures.js';
import { pictureBytes } from './pictures.js';

// Reserve space for base64 and the command envelope in a 32 MB MCP message.
export const operatorTurnPictureBytes = 20_000_000;
export const operatorTurnPictures = attachTurnPicturesSchema.extend({
  pictures: z.array(pictureBase64Schema).min(1).max(maxTurnPicturesPerUpload)
    .describe('Ordered base64 PNG, JPEG or WebP files, up to 10 MB each and 20 MB combined. Appends to a saved message.'),
});
export function operatorPictureUpload(action: string, input: Record<string, unknown>) {
  if (action !== 'attach_turn_pictures') return;
  const { pictures, ...target } = operatorTurnPictures.parse(input);
  const files = pictures.map(pictureBytes);
  const sizes = files.map(file => file.length);
  if (sizes.reduce((sum, size) => sum + size, 0) > operatorTurnPictureBytes) {
    throw new AppError(413, 'turn_pictures_too_large', message('turn_pictures.transfer_limit'));
  }
  return { payload: Buffer.concat(files), fields: { command: JSON.stringify({ ...target, sizes }) } };
}
