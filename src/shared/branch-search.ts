import { z } from 'zod';
import { revisionSchema } from './contracts.js';

export const branchSearchQueryLimit = 256;
export const branchSearchPageSize = 20;
export const branchSearchQuerySchema = z.strictObject({
  query: z.string().max(branchSearchQueryLimit),
  includeHistorical: z.boolean().default(false),
  matchCase: z.boolean().default(false),
  wholeWord: z.boolean().default(false),
  regex: z.boolean().default(false),
  scope: z.enum(['all', 'turns', 'summaries']).default('all'),
  status: z.enum(['all', 'active', 'archived', 'retained']).default('all'),
  mapBins: z.number().int().min(1).max(24).default(24),
  offset: z.number().int().nonnegative().default(0),
  revision: revisionSchema.optional(),
});
// Extended filters are opt-in. Browser searches keep their existing scope.
export const filteredSearchSchema = branchSearchQuerySchema.extend({
  fromTurn: z.number().int().positive().optional(), toTurn: z.number().int().positive().optional(),
  level: z.number().int().positive().optional(), part: z.enum(['user', 'assistant']).optional(),
  includeVariants: z.boolean().optional(), variantsOnly: z.boolean().optional(),
}).refine(q => !q.fromTurn || !q.toTurn || q.fromTurn <= q.toTurn, 'Invalid turn range');
export type BranchSearchQuery = z.infer<typeof filteredSearchSchema>;
export type BranchSearchStatus = Exclude<BranchSearchQuery['status'], 'all'>;

export type BranchSearchSource = {
  /** One-based surviving turn ordinals, or 0/0 for a summary with no surviving source. */
  firstTurn: number;
  lastTurn: number;
} & (
  | { kind: 'turn'; id: string; part: 'user' | 'assistant'; partRevision: number; selectedVariantId: string | null; variantId?: string; status: 'active' | 'archived' }
  | { kind: 'summary'; id: string; revision: number; level: number; latest: boolean; status: BranchSearchStatus }
);
export type BranchSearchHit = BranchSearchSource & {
  /** UTF-16 offsets into the exact saved text, suitable for textarea selection. */
  start: number;
  end: number;
  before: string;
  match: string;
  after: string;
};
export type BranchSearchBin = {
  slotFirstTurn: number;
  slotLastTurn: number;
  firstTurn: number;
  lastTurn: number;
  count: number;
  firstResult: number;
  // Additional first-hit offsets for consecutive matching turns in this run.
  // A turn may have several matches across both its input and reply.
  runs: { first: number; last: number; count: number; firstResult: number; nextResults?: number[] }[];
};
export type SummarySpan = { id: string; level: number; firstTurn: number; lastTurn: number; count: number; firstResult: number };
export type BranchSearchPage = {
  revision: number;
  totalTurns: number;
  total: number;
  offset: number;
  hits: BranchSearchHit[];
  map: BranchSearchBin[];
  summarySpans: SummarySpan[];
};
