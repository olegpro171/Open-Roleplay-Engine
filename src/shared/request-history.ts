import { z } from 'zod';
import type { GenerationDescriptor, RequestPreview } from './contracts.js';
import type { LocalizedMessage } from './localization.js';
import type { SavedResponse } from './request-response.js';

export const inspectorSourceSchema = z.enum(['generation', 'memory', 'guidance']);
export type InspectorSource = z.infer<typeof inspectorSourceSchema>;
export const inspectorHistoryQuery = z.object({
  page: z.coerce.number().int().positive(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  selected: z.string().max(111).refine(value => {
    const separator = value.indexOf(':');
    return separator > 0 && inspectorSourceSchema.safeParse(value.slice(0, separator)).success &&
      value.length - separator - 1 >= 1 && value.length - separator - 1 <= 100;
  }).optional(),
}).strict();

export function inspectorKey(source: InspectorSource, requestId: string) {
  return `${source}:${requestId}`;
}

export type InspectorAttempt = Pick<GenerationDescriptor, 'turnOrdinal' | 'requestAvailable' | 'usage' | 'error' | 'errorMessage'> & {
  id: string;
  requestId: string;
  source: InspectorSource;
  kind: NonNullable<GenerationDescriptor['kind']> | 'extract' | 'promote' | 'repair' | 'guidance';
  status: GenerationDescriptor['status'];
  createdAt: string | null;
  resultStatus: 'saved' | 'removed' | 'awaiting_review' | 'discarded' | 'updated' | 'unchanged' | 'stale' | 'rejected' | 'interrupted' | 'cancelled' | null;
  resultError?: LocalizedMessage | string;
  summaryRange?: { level: number; first: number; last: number };
  attemptNumber?: number;
};
export type InspectorHistoryPage = {
  items: InspectorAttempt[];
  selected?: InspectorAttempt | null;
  page: number;
  totalPages: number;
};
export type InspectorSavedRequest = { request: RequestPreview; rejectedText?: string };
export type InspectorResponse = SavedResponse & { reasoningAvailable: boolean };
