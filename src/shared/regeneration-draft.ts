import { z } from 'zod';
import { regenerateSchema, revisionSchema } from './contracts.js';

const turnId = z.string().min(1).max(100);
const text = regenerateSchema.shape.guidance.unwrap();

export const regenerationDraftSaveSchema = z.strictObject({ turnId, baseRevision: revisionSchema, text });
export const regenerationDraftSchema = z.strictObject({
  turnId: turnId.nullable(), revision: revisionSchema, targetRevision: revisionSchema, text,
});

export type RegenerationDraftSave = z.infer<typeof regenerationDraftSaveSchema>;
export type RegenerationDraft = z.infer<typeof regenerationDraftSchema>;
