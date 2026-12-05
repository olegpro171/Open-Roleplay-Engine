import { z } from 'zod';

export const authorNoteSettingsSchema = z.strictObject({
  prompt: z.string().max(100_000),
  depth: z.number().int().min(0).max(1000),
  role: z.enum(['system', 'user', 'assistant']),
  automaticGuidanceEnabled: z.boolean().optional(),
});
export const authorNoteSchema = authorNoteSettingsSchema.extend({ guidance: z.string().max(100_000).optional() });
export type AuthorNote = z.infer<typeof authorNoteSchema>;
export const defaultAuthorNote: AuthorNote = { prompt: '', depth: 0, role: 'system' };
export function activeAutomaticGuidance(note?: AuthorNote): string {
  return note?.automaticGuidanceEnabled ? note.guidance ?? '' : '';
}
export const authorNoteStatusSchema = z.object({
  revision: z.number().int().nonnegative(), settings: authorNoteSchema,
}).strict();
export type AuthorNoteStatus = z.infer<typeof authorNoteStatusSchema>;
