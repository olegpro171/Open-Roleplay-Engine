import { z } from 'zod';
import { revisionSchema } from './contracts.js';
import { editedPartSchema } from './guidance.js';
import { pictureLimits } from './pictures.js';

export const maxTurnPicturesPerUpload = 8;
export const attachTurnPicturesSchema = z.strictObject({
  requestId: z.uuid(), revision: revisionSchema, partRevision: revisionSchema,
  part: editedPartSchema, variantId: z.string().min(1).max(100).nullable()
    .describe('Selected reply ID for assistant, null for user.'),
});
export type AttachTurnPictures = z.infer<typeof attachTurnPicturesSchema>;
export const turnPictureUploadSchema = attachTurnPicturesSchema.extend({
  sizes: z.array(z.number().int().positive().max(pictureLimits.bytes)).min(1).max(maxTurnPicturesPerUpload),
}).refine(input => (input.part === 'user') === (input.variantId === null));
export const turnPictureQuery = z.strictObject({
  variantId: z.string().min(1).max(100).optional().describe('For responses use the saved variant ID. Omit for the player message.'),
});

const prefix = 'ore-image:';
const keySchema = z.uuid();
export function turnPictureKey(url: string): string | null {
  if (!url.startsWith(prefix)) return null;
  const key = url.slice(prefix.length);
  return keySchema.safeParse(key).success ? key : null;
}
export const turnPictureMarkdown = (key: string) => `![](${prefix}${key})`;
