import { z } from 'zod';

const count = z.number().int().nonnegative();
const token = z.string().regex(/^[a-f0-9]{64}$/);
export const resetCacheStatisticsSchema = z.strictObject({ token });
export const cacheStatisticsSchema = z.strictObject({
  token, connectionRevision: count, canReset: z.boolean(),
  attempts: count, observations: count, summaries: count,
  accuracy: z.strictObject({
    count: count.positive(), meanAbsoluteError: count, bias: z.number().int(),
  }).optional(),
  minimum: count.optional(), block: count.positive().optional(),
});
export type CacheStatistics = z.infer<typeof cacheStatisticsSchema>;
