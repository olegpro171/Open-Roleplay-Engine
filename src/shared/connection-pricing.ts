import { z } from 'zod';
import type { Connection } from './contracts.js';
import { providerBaseUrl } from './provider-endpoint.js';

/** Rates are USD per million tokens. A write price is the entire rate for a
 * written token, including the ordinary input charge. Zero is an explicit rate. */
const price = z.number().nonnegative().max(1_000_000);
const rates = z.strictObject({
  input: price, cached: price, output: price, write: price.optional(),
});
export const pricingTierLimit = 16;
export const pricingRatesSchema = rates.extend({
  tiers: z.array(rates.extend({ above: z.number().int().nonnegative().max(10_000_000) }))
    .max(pricingTierLimit).refine(tiers => tiers.every(({ above }, i) => !i || above > tiers[i - 1].above),
      { message: 'Enter increasing input thresholds.' }).optional(),
});
export type PricingRates = z.infer<typeof pricingRatesSchema>;
export const connectionPricingSchema = pricingRatesSchema.extend({
  endpoint: z.string().min(1).max(2_000), model: z.string().min(1).max(200),
  fetchedAt: z.iso.datetime().max(32).optional(),
  ttlMinutes: z.number().positive().max(1_000_000).optional(),
  minimum: z.number().int().nonnegative().max(10_000_000).optional(),
  block: z.number().int().positive().max(10_000_000).optional(),
});
export type ConnectionPricing = z.infer<typeof connectionPricingSchema>;

export function supportsPriceLookup(endpoint: string) {
  return providerBaseUrl(endpoint) === 'https://openrouter.ai/api/v1';
}

export function pricingFor(connection: Connection | null | undefined, inputTokens: number): ConnectionPricing | undefined {
  const pricing = connection?.pricing;
  if (!pricing || pricing.endpoint !== connection?.endpoint || pricing.model !== connection.model) return;
  const tiers = pricing.tiers ?? [];
  for (let i = tiers.length - 1; i >= 0; i--) {
    const { above, input, cached, output, write } = tiers[i];
    if (inputTokens > above) return { ...pricing, input, cached, output, write };
  }
  return pricing;
}
