import { z } from 'zod';
import { pricingRatesSchema, pricingTierLimit, type PricingRates } from '../shared/connection-pricing.js';

// Catalog prices are USD per token. A missing read price is not a free read.
const perMillion = z.string().max(64).regex(/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i)
  .refine(text => Number(text) !== 0 || !/[1-9]/.test(text.split(/e/i)[0]))
  .transform(text => Number((Number(text) * 1_000_000).toPrecision(15)));
const fields = z.object({
  prompt: perMillion, completion: perMillion, input_cache_read: perMillion, input_cache_write: perMillion.optional(),
  request: perMillion.pipe(z.literal(0)).optional(),
  internal_reasoning: perMillion.pipe(z.literal(0)).optional(),
});
const catalogRates = fields.extend({
  // Never apply a scheduled price or an unrecognized condition indefinitely.
  overrides: z.array(fields.partial().extend({ min_prompt_tokens: z.number().int().nonnegative() }).strict())
    .max(pricingTierLimit).optional(),
});

/** Apply matching overrides in provider order, with later entries winning per field. */
export function openRouterPricing(raw: unknown): PricingRates | undefined {
  const result = catalogRates.safeParse(raw);
  if (!result.success) return;
  const { overrides = [], ...base } = result.data;
  const rates = ({ prompt: input, completion: output, input_cache_read: cached, input_cache_write: write }: typeof base) =>
    ({ input, output, cached, ...(write !== undefined && { write }) });
  const thresholds = [...new Set(overrides.map(entry => entry.min_prompt_tokens))].sort((a, b) => a - b);
  const tiers = thresholds.map(above => {
    const effective = { ...base };
    for (const override of overrides) if (above >= override.min_prompt_tokens) Object.assign(effective, override);
    return { above, ...rates(effective) };
  });
  return pricingRatesSchema.safeParse({ ...rates(base), ...(tiers.length && { tiers }) }).data;
}
