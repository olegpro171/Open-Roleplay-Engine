import { z } from 'zod';
import { retrySchema, revisionSchema } from './contracts.js';
import { transcriptText } from './library.js';

// Like original-… responses, manual replies have their own stable ID namespace.
// No generation is invented for a reply supplied directly by the writer.
export const manualVariantId = (uuid: string) => `manual-${uuid}`;
export const isManualVariant = (id: string | null | undefined) => Boolean(id?.startsWith('manual-'));

const response = transcriptText.min(1).refine(text => Boolean(text.trim()));
export const manualVariantSchema = retrySchema.extend({ text: response, select: z.boolean().default(true) });
export const manualTurnSchema = z.union([
  retrySchema.extend({ user: transcriptText.optional(), assistant: response }),
  retrySchema.extend({ pendingTurnId: z.uuid(), assistant: response }),
]);
export type ManualCommand = (z.infer<typeof manualVariantSchema> & { turnId: string }) | z.infer<typeof manualTurnSchema>;
export const manualResultSchema = z.strictObject({ revision: revisionSchema, turnId: z.uuid(), variantId: z.string(), selected: z.boolean() });
