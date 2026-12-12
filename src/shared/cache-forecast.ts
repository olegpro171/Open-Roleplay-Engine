import { z } from 'zod';

// Local inspection metadata. Never part of the provider body.
const count = z.number().int().nonnegative();
const cost = z.number().nonnegative().optional();
const candidate = z.strictObject({
  steps: count, paid: count, inputTokens: count, cachedTokens: count, fits: z.boolean(),
  matchingTokens: count.optional(), reuse: z.number().min(0).max(1).optional(),
  confidence: z.enum(['low', 'medium', 'high']).optional(),
  lowReuseCost: cost, highReuseCost: cost, breakEvenIn: count.optional(),
  inputCost: cost, memoryCost: cost, forecastCost: cost,
  memoryCachedTokens: count.optional(), sharedConnection: z.boolean().optional(),
}).refine(row => row.paid <= row.steps && row.cachedTokens <= row.inputTokens
  && (row.matchingTokens === undefined || (row.cachedTokens <= row.matchingTokens && row.matchingTokens <= row.inputTokens)));
export const cacheForecastSchema = z.strictObject({
  reason: z.enum(['wait', 'prepare', 'limit', 'pricing', 'none']),
  horizon: count.positive(), candidates: z.array(candidate).min(1).max(64), chosen: count,
  uncertain: z.boolean().optional(), nextIn: count.optional(), reuse: z.number().min(0).max(1), observations: count,
  learned: z.boolean().optional(), minimum: count.optional(), block: count.positive().optional(),
}).refine(value => value.chosen < value.candidates.length);
export type CacheForecast = z.infer<typeof cacheForecastSchema>;
export type CacheCandidate = z.infer<typeof candidate>;
