import { z } from 'zod';
import { connectionPricingSchema, pricingTierLimit, type ConnectionPricing, type PricingRates } from '../../../../shared/connection-pricing';
import { ConnectionFieldError, decimalInput } from './connection-parameter-draft';
import { message } from '../../../localization/localization';

const rateFields = z.strictObject({ input: z.string(), cached: z.string(), output: z.string(), write: z.string() });
export const pricingDraftSchema = rateFields.extend({
  minimum: z.string(), block: z.string(), ttlMinutes: z.string(), fetchedAt: connectionPricingSchema.shape.fetchedAt,
  tiers: z.array(rateFields.extend({ above: z.string() })).max(pricingTierLimit),
});
export type PricingDraft = z.infer<typeof pricingDraftSchema>;

function rateDraft(prices?: PricingRates) {
  return { input: String(prices?.input ?? ''), cached: String(prices?.cached ?? ''),
    output: String(prices?.output ?? ''), write: String(prices?.write ?? '') };
}

export function pricingDraft(prices?: PricingRates & Partial<ConnectionPricing>): PricingDraft {
  return { ...rateDraft(prices), minimum: String(prices?.minimum ?? ''), block: String(prices?.block ?? ''),
    ttlMinutes: String(prices?.ttlMinutes ?? ''), fetchedAt: prices?.fetchedAt,
    tiers: prices?.tiers?.map(tier => ({ ...rateDraft(tier), above: String(tier.above) })) ?? [] };
}

export function hasPriceDraft({ tiers, ...fields }: PricingDraft) {
  return tiers.length > 0 || Object.values(fields).some(value => value?.trim());
}

function numeric(value: string) {
  const text = value.trim();
  if (!text) return;
  const number = decimalInput(text);
  return number === 0 && /[1-9]/.test(text.split(/e/i)[0]) ? Number.NaN : number;
}

function rates({ input, cached, output, write }: z.infer<typeof rateFields>) {
  return { input: numeric(input), cached: numeric(cached), output: numeric(output), write: numeric(write) };
}

export function parsePricing(draft: PricingDraft, endpoint: string, model: string): ConnectionPricing | undefined {
  if (!hasPriceDraft(draft)) return;
  const tiers = draft.tiers.map(tier => ({ ...rates(tier), above: numeric(tier.above) }));
  const result = connectionPricingSchema.safeParse({
    endpoint, model, ...rates(draft), tiers: tiers.length ? tiers : undefined, fetchedAt: draft.fetchedAt,
    minimum: numeric(draft.minimum), block: numeric(draft.block), ttlMinutes: numeric(draft.ttlMinutes),
  });
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  if (issue.path[0] === 'tiers' && issue.path.length === 1) {
    const index = tiers.findIndex(({ above }, i) => i > 0 && Number(above) <= Number(tiers[i - 1].above));
    throw new ConnectionFieldError(message('pricing.order'), `price.tiers.${index}.above`);
  }
  const field = issue.path.at(-1);
  const key = field === 'minimum' || field === 'above' ? 'pricing.invalid_tokens'
    : field === 'block' ? 'pricing.invalid_block' : field === 'ttlMinutes' ? 'pricing.invalid_ttl' : 'pricing.invalid_price';
  throw new ConnectionFieldError(message(key), `price.${issue.path.join('.')}`);
}
