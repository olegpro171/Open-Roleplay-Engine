import { z } from 'zod';
import { pictureModeSchema } from '../shared/pictures.js';
import { tagPolicySchema } from '../shared/tags.js';
import { summaryRetrySchema } from '../shared/context.js';
import { connectionSchema, retrySchema, revisionSchema, saveSettingsSchema } from '../shared/contracts.js';
import { editSelectionsSchema } from '../shared/library.js';
import { memoryImpactTokenSchema } from '../shared/memory-cleanup.js';

// The HTTP handlers validate these commands. MCP exposes the same contracts
// through ore_help so clients can discover complex inputs on demand.
const credentials = { connectionId: z.string().min(1).max(100).optional(), apiKey: saveSettingsSchema.shape.apiKey };
export const modelsCommand = z.strictObject({ endpoint: connectionSchema.shape.endpoint, chatgptAccountId: connectionSchema.shape.chatgptAccountId, ...credentials });
export const diagnoseCommand = z.strictObject({ action: z.enum(['check', 'test']), connection: connectionSchema, ...credentials });
export const selectionCommand = z.strictObject({
  revision: revisionSchema, settings: editSelectionsSchema, memoryImpactToken: memoryImpactTokenSchema.optional(),
});
export const prepareCommand = retrySchema.extend({
  mode: z.enum(['prepare', 'step', 'repair']), retry: summaryRetrySchema.optional(),
}).refine(input => input.mode !== 'repair' || !input.retry, 'Retry controls apply to preparation only');
export const repairCommand = retrySchema.extend({
  action: z.enum(['approve', 'regenerate', 'close']), text: z.string().max(1_000_000).optional(),
});

export const characterImportCommand = z.strictObject({ revision: revisionSchema, requestId: z.string().uuid().optional(), tagPolicy: tagPolicySchema.optional(), pictureMode: pictureModeSchema.optional() });
export const binaryCardCommand = characterImportCommand.extend({
  revision: z.string().regex(/^\d+$/).transform(Number).pipe(revisionSchema),
  requestId: z.string().uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
