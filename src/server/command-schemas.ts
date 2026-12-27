import { z } from 'zod';
import { deleteChatSchema } from '../shared/branches.js';
import { pictureBase64Schema, pictureModeSchema } from '../shared/pictures.js';
import { catalogDeletionIdsSchema, tagIdsSchema, tagNameSchema, tagPolicySchema } from '../shared/tags.js';
import { contextPresetSchema, summaryRetrySchema } from '../shared/context.js';
import { connectionSchema, generationIdentitySchema, retrySchema, revisionSchema, saveSettingsSchema } from '../shared/contracts.js';
import { createChatSchema, editSelectionsSchema } from '../shared/library.js';
import { memoryImpactTokenSchema } from '../shared/memory-cleanup.js';

// The HTTP handlers validate these commands. MCP exposes the same contracts
// through ore_help so clients can discover complex inputs on demand.
const credentials = { connectionId: z.string().min(1).max(100).optional(), apiKey: saveSettingsSchema.shape.apiKey };
export const revisionCommand = z.strictObject({ revision: revisionSchema });
export const modelsCommand = z.strictObject({ endpoint: connectionSchema.shape.endpoint, chatgptAccountId: connectionSchema.shape.chatgptAccountId, ...credentials });
export const diagnoseCommand = z.strictObject({ action: z.enum(['check', 'test']), connection: connectionSchema, ...credentials });
const identity = z.uuid().describe('Client request ID. Reuse this UUID only for the same command.');
const publicDiagnostic = diagnoseCommand.omit({ apiKey: true });
export const operatorDiagnostic = z.discriminatedUnion('action', [
  publicDiagnostic.extend({ action: z.literal('check') }),
  publicDiagnostic.extend({ action: z.literal('test'), requestId: identity }),
]);
export const operatorCreateChat = createChatSchema.extend({ requestId: identity });
export const requestStatus = z.strictObject({
  requestId: z.uuid(),
  jobId: z.uuid().optional().describe('Supply the job ID to restrict the lookup to a repair_action receipt on that job.'),
}).describe('Recover saved operation IDs and outcomes. Multiple matches can exist in separate command families. An absent receipt does not rule out a provider call.');
export const promptDiagnosticsCommand = revisionCommand.extend({ settings: editSelectionsSchema });
export const selectionCommand = promptDiagnosticsCommand.extend({ memoryImpactToken: memoryImpactTokenSchema.optional() });
export const selectionImpactCommand = revisionCommand.extend({ contextPresetId: z.string().min(1).max(100).nullable() });
export const turnDeletionCommand = revisionCommand.extend({ memoryImpactToken: memoryImpactTokenSchema.optional() });
export const suggestionQuery = z.strictObject({
  selected: generationIdentitySchema.optional(), version: z.coerce.number().int().positive().optional(),
}).refine(query => query.selected === undefined || query.version === undefined);
export const guidanceHistoryQuery = z.strictObject({ before: z.coerce.number().int().positive().default(Number.MAX_SAFE_INTEGER) });
export const summaryCommand = revisionCommand.extend({ summaryRevision: revisionSchema });
export const editSummaryCommand = summaryCommand.extend({ text: z.string().max(1_000_000) });
export const exportSummariesCommand = revisionCommand.extend({ format: z.enum(['json', 'text']).default('json') });
export const refusalTargets = revisionCommand.extend({
  filterVersion: z.number().int().positive(),
  summaries: z.array(z.strictObject({ id: z.uuid(), revision: revisionSchema })).min(1).max(50_000),
});
export const refusalCommand = refusalTargets.extend({ action: z.enum(['keep', 'regenerate', 'delete']) });
export const deletionReviews = {
  delete_chat: 'chat_deletion_impact', delete_branch: 'branch_deletion_impact', delete_summary: 'summary_deletion_impact',
  resolve_refusals: 'refusal_deletion_impact', clear_memory: 'clear_memory_impact',
};
const confirmation = (action: keyof typeof deletionReviews) => ({
  token: memoryImpactTokenSchema.describe(`Confirmation token from ore_read ${deletionReviews[action]} for this branch and revision.`),
});
export const chatDeletionReview = deleteChatSchema.describe('Review every branch of the chat containing chatId. An optional branches list checks membership and revisions.');
export const chatDeletionCommand = deleteChatSchema.extend(confirmation('delete_chat'))
  .describe('Delete the entire reviewed chat. For multiple branches supply every {id, revision} from the review in branches. A change to either draft on any branch requires another review.');
export const branchDeletionCommand = revisionCommand.extend(confirmation('delete_branch'));
export const browserDeleteChat = chatDeletionCommand.partial({ token: true });
export const browserDeleteBranch = branchDeletionCommand.partial({ token: true });
export const clearMemoryCommand = revisionCommand.extend(confirmation('clear_memory'));
export const deleteSummaryCommand = summaryCommand.extend(confirmation('delete_summary'));
export const operatorRefusalCommand = z.discriminatedUnion('action', [
  refusalTargets.extend({ action: z.enum(['keep', 'regenerate']) }),
  refusalTargets.extend({ action: z.literal('delete'), ...confirmation('resolve_refusals') }),
]);
export const jobDeletionCommand = z.strictObject({ token: z.uuid().describe('Confirmation token from job_deletion.') });
export const prepareCommand = retrySchema.extend({
  mode: z.enum(['prepare', 'step', 'repair']), retry: summaryRetrySchema.optional(),
}).refine(input => input.mode !== 'repair' || !input.retry, 'Retry controls apply to preparation only');
export const repairCommand = retrySchema.extend({
  action: z.enum(['approve', 'regenerate', 'close']), text: z.string().max(1_000_000).optional(),
});

export const contextPresetCommand = revisionCommand.extend({ data: contextPresetSchema });
export const picturePreviewCommand = z.strictObject({ base64: pictureBase64Schema });
export const lorebookPreviewCommand = z.strictObject({ value: z.unknown().describe('Parsed lorebook JSON.') });
export const lorebookImportCommand = retrySchema.extend(lorebookPreviewCommand.shape);
export const restoreBuiltinsCommand = revisionCommand.extend({ catalog: z.string().length(64) });
export const updateBuiltinCommand = restoreBuiltinsCommand.extend({ confirmModified: z.boolean() });
export const tagNameCommand = revisionCommand.extend({ name: tagNameSchema });
export const deleteTagsCommand = revisionCommand.extend({ tagIds: catalogDeletionIdsSchema });
export const setTagsCommand = revisionCommand.extend({ tagIds: tagIdsSchema });
export const applyTagsCommand = revisionCommand.extend({ tagPolicy: tagPolicySchema });

export const characterImportCommand = z.strictObject({ revision: revisionSchema, requestId: z.string().uuid().optional(), tagPolicy: tagPolicySchema.optional(), pictureMode: pictureModeSchema.optional() });
export const binaryCardCommand = characterImportCommand.extend({
  revision: z.string().regex(/^\d+$/).transform(Number).pipe(revisionSchema),
  requestId: z.string().uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
