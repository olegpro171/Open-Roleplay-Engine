import { z } from 'zod';
import { editSchema, revisionSchema } from './contracts.js';

export const guideTextSchema = z.string().max(100_000);
export const turnEditCommandSchema = editSchema.extend({ requestId: z.uuid(), partRevision: revisionSchema.optional(), skipGuidance: z.literal(true).optional() });
export type TurnEditCommand = z.infer<typeof turnEditCommandSchema>;
export const editedPartSchema = z.enum(['user', 'assistant']);
export type EditedPart = z.infer<typeof editedPartSchema>;
export const guidanceOutcomeSchema = z.object({
  id: z.uuid(), status: z.enum(['running', 'updated', 'unchanged', 'failed', 'stale', 'cancelled', 'interrupted']),
  resultVersion: z.number().int().positive().nullable(),
});
export type GuidanceOutcome = z.infer<typeof guidanceOutcomeSchema>;
const versionFields = { version: z.number().int().positive(), updatedAt: z.iso.datetime() };
export const guideVersionSchema = z.discriminatedUnion('kind', [
  z.object({ ...versionFields, kind: z.literal('manual'), source: z.null() }),
  z.object({ ...versionFields, kind: z.literal('edit'), source: z.number().int().positive() }),
  z.object({ ...versionFields, kind: z.literal('restore'), source: z.number().int().nonnegative() }),
]);
export type GuideVersion = z.infer<typeof guideVersionSchema>;
export const guideComparisonSchema = z.object({ previous: guideTextSchema, text: guideTextSchema });
