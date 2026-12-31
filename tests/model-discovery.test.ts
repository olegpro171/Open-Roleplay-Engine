import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchModels } from '../src/provider/openai.js';
import { pricingFor } from '../src/shared/connection-pricing.js';
import { connectionSchema } from '../src/shared/contracts.js';

afterEach(() => vi.unstubAllGlobals());

function mockCatalog(data: unknown[]) {
  const fetch = vi.fn(async () => Response.json({ data }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('Connection model discovery', () => {
  const endpoint = 'https://openrouter.ai/api/v1/';
  const price = { prompt: '0.000002', input_cache_read: '2e-7', completion: '0.000008', request: '0' };
  it('keeps catalog names separate from sorted identifiers and independent of reported windows', async () => {
    const fetch = mockCatalog([
      { id: 'z/story', name: '  A Story Model  ', context_length: 16_384, description: 'internal' },
      { id: 'z/story', name: 'A Story Model', context_length: 32_768 },
      { id: 'a/writer', context_length: 32_768 },
      { id: 'a/writer', name: 'Автор' },
      { id: 'b/chat', name: 'One', context_length: 8_192 },
      { id: 'b/chat', name: 'Two' },
      { id: 'b/chat', name: 'One' },
    ]);
    expect(await fetchModels(endpoint, '')).toEqual([
      { id: 'a/writer', displayName: 'Автор', contextWindow: 32_768 },
      { id: 'b/chat', contextWindow: 8_192 },
      { id: 'z/story', displayName: 'A Story Model' },
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('ignores invalid, redundant or credential-bearing names without dropping selectable IDs', async () => {
    const key = 'synthetic-api-secret';
    const names = [null, 12, '  ', 'x'.repeat(201), 'model-4', 'Bearer ' + key, { name: key }];
    const rows = names.map((name, index) => ({ id: 'model-' + index, name }));
    mockCatalog(rows);
    expect(await fetchModels('https://proxy.invalid/v1', key)).toEqual(rows.map(({ id }) => ({ id })));
  });

  it('converts OpenRouter token prices once and resolves overlapping long-context overrides', async () => {
    const fetch = mockCatalog([{
      id: 'priced', context_length: 512_000, description: 'a'.repeat(2_001_000),
      pricing: { ...price, input_cache_write: '0.0000025', extra: 'private', overrides: [
        { min_prompt_tokens: 200_000, completion: '0.00002' },
        { min_prompt_tokens: 100_000, prompt: '0.000005', input_cache_read: '0' },
        { min_prompt_tokens: 200_000, input_cache_read: '0.000001' },
      ] },
    }]);
    const [result] = await fetchModels(endpoint, 'synthetic-key');
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://openrouter.ai/api/v1/models', expect.objectContaining({
      redirect: 'error', headers: { Accept: 'application/json', Authorization: 'Bearer synthetic-key' },
    }));
    const regular = { input: 2, output: 8, cached: 0.2, write: 2.5 };
    const tiers = [
      { above: 100_000, input: 5, output: 8, cached: 0, write: 2.5 },
      { above: 200_000, input: 5, output: 20, cached: 1, write: 2.5 },
    ];
    expect(result).toEqual({ id: 'priced', contextWindow: 512_000, pricing: { ...regular, tiers } });
    const connection = connectionSchema.parse({
      endpoint, model: result.id, name: 'Test', customParameters: {}, contextWindow: 512_000, maxOutputTokens: 1000,
      pricing: { endpoint, model: result.id, ...result.pricing },
    });
    expect(pricingFor(connection, 100_000)).toMatchObject(regular);
    expect(pricingFor(connection, 100_001)).toMatchObject({ input: 5, cached: 0 });
    expect(pricingFor(connection, 200_000)).toMatchObject({ output: 8 });
    expect(pricingFor(connection, 200_001)).toMatchObject({ input: 5, output: 20, cached: 1 });
    expect(pricingFor({ ...connection, model: 'other' }, 200_001)).toBeUndefined();
    expect(pricingFor({ ...connection, endpoint: 'https://example.invalid' }, 200_001)).toBeUndefined();
    expect(await fetchModels('https://openrouter.ai.example.invalid/api/v1', '').catch(error => error.code)).toBe('model_list_unavailable');
  });

  it('keeps models selectable without guessing missing, unsupported, conflicting or malformed prices', async () => {
    const badRates = [
      { ...price, input_cache_read: undefined }, { ...price, prompt: '' }, { ...price, completion: '-1' },
      { ...price, input_cache_read: 'oops' }, { ...price, input_cache_write: '-0.3' }, { ...price, request: '0.001' },
      { ...price, internal_reasoning: '0.000002' }, { ...price, input_cache_read: '1e-800' },
      { ...price, overrides: [{ min_prompt_tokens: 1, utc_start: 0, utc_end: 2000, prompt: '1e-7' }] },
      { ...price, overrides: [{ min_prompt_tokens: 1, prompt: 'NaN' }] },
    ];
    const models = badRates.map((pricing, i) => ({ id: String(i), context_length: 16_384, pricing }));
    mockCatalog([...models, { id: 'conflict', pricing: price }, { id: 'conflict', pricing: { ...price, prompt: '0' } }]);
    expect(await fetchModels(endpoint, '')).toEqual([...models.map(({ id }) => ({ id, contextWindow: 16_384 })), { id: 'conflict' }]);
    mockCatalog([{ id: 'available', pricing: price }]);
    expect(await fetchModels('https://openrouter.ai.example.invalid/api/v1', '')).toEqual([{ id: 'available' }]);
  });

  it.each([
    ['https://openrouter.ai/api/v1/', 'https://openrouter.ai/api/v1/models'],
    ['https://proxy.invalid/custom/v1', 'https://proxy.invalid/custom/v1/models'],
  ])('uses the configured catalog and exposes only valid total windows for %s', async (endpoint, url) => {
    const fetch = mockCatalog([
      { id: 'reported', context_length: 32_768, max_output_tokens: 1_024, top_provider: { context_length: 16_384 } },
      { id: 'reported', context_length: null },
      { id: 'conflicting', context_length: 32_000 },
      { id: 'conflicting', context_length: 64_000 },
      { id: 'missing', max_output_tokens: 1_024, top_provider: { context_length: 16_384 } },
      { id: 'text', context_length: '32000' },
      { id: 'fraction', context_length: 4096.5 },
      { id: 'oversize', context_length: 10_000_001 },
      { id: 'zero', context_length: 0 },
    ]);
    expect(await fetchModels(endpoint, 'synthetic-key')).toEqual([
      { id: 'conflicting' }, { id: 'fraction' }, { id: 'missing' }, { id: 'oversize' },
      { id: 'reported', contextWindow: 32_768 }, { id: 'text' }, { id: 'zero' },
    ]);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({
      redirect: 'error', headers: { Accept: 'application/json', Authorization: 'Bearer synthetic-key' },
    }));
  });

  it.each([
    'https://api.nano-gpt.com/api/v1',
    'https://nano-gpt.com/api/v1',
    'https://api.nano-gpt.com/api/subscription/v1',
    'https://api.nano-gpt.com/api/paid/v1',
  ])('requests detailed models on the configured NanoGPT catalog %s', async endpoint => {
    const fetch = mockCatalog([
      { id: 'available', context_length: 16_384 },
      { id: 'paused', available: false, context_length: 32_768 },
      { id: 'unknown', context_length: null },
    ]);
    expect(await fetchModels(endpoint, '')).toEqual([{ id: 'available', contextWindow: 16_384 }, { id: 'unknown' }]);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`${endpoint}/models?detailed=true`, expect.objectContaining({
      redirect: 'error', headers: { Accept: 'application/json' },
    }));
  });

  it.each([
    'https://api.openai.com/v1',
    'https://api.nano-gpt.com.proxy.invalid/api/v1',
    'https://api.nano-gpt.com/custom/v1',
  ])('keeps ordinary ID-only discovery usable on %s', async endpoint => {
    const fetch = mockCatalog([{ id: 'literal-model', object: 'model', created: 123, owned_by: 'synthetic' }]);
    expect(await fetchModels(endpoint, '')).toEqual([{ id: 'literal-model' }]);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`${endpoint}/models`, expect.anything());
  });
});
