import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/errors.js';
import { characterCardLimits } from '../shared/character-card-limits.js';
import { message } from '../shared/localization.js';
import { fileBase64Schema } from '../shared/pictures.js';
import { binaryCardCommand, characterImportCommand } from './command-schemas.js';

// A 20 MB file fits with base64 overhead inside the 32 MB MCP message limit.
// Keep the bridge and the separate picture/legacy JSON endpoints bounded.
const limit = characterCardLimits.jsonBytes;
const base64 = fileBase64Schema(limit).describe('Base64 contents of a character PNG or JSON file up to 20 MB.');
export const previewCardCommand = z.strictObject({ base64 });
const importCardCommand = characterImportCommand.extend({
  kind: z.literal('characters'), base64,
  digest: binaryCardCommand.shape.digest.optional().describe('File digest returned by preview_card. Supply it to reject a changed file.'),
});
export const operatorCardCommand = z.discriminatedUnion('kind', [
  importCardCommand, characterImportCommand.extend({ kind: z.literal('personas'),
    base64: fileBase64Schema(characterCardLimits.legacyJsonBytes).describe('Base64 contents of a persona file up to 2 MB.'),
  }),
]);

export function operatorCardUpload(action: string, input: Record<string, unknown>) {
  const preview = action === 'preview_card';
  if (!preview && (action !== 'import_card' || input.kind !== 'characters')) return;
  const tooLarge = () => new AppError(413, 'card_too_large', message('errors.card_files_are_limited_to_mb', { value: String(limit / 1_000_000) }));
  if (typeof input.base64 === 'string' && input.base64.length > 4 * Math.ceil(limit / 3)) throw tooLarge();
  const parsed = preview ? undefined : importCardCommand.parse(input);
  const payload = Buffer.from((parsed ?? previewCardCommand.parse(input)).base64, 'base64');
  if (payload.length > limit) throw tooLarge();
  if (!parsed) return { payload, fields: {} };
  const { kind: _kind, base64: _file, ...options } = parsed;
  return { payload, fields: { ...options, requestId: options.requestId ?? randomUUID(),
    digest: options.digest ?? createHash('sha256').update(payload).digest('hex') } };
}
