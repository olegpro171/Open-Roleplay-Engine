import { countNonblankText, countText } from '../../../core/tokens';

export type TokenEstimateRequest = { id: number; text: string; omitBlank: boolean };
export type TokenEstimateResponse = { id: number; tokens: number | null };

self.addEventListener('message', ({ data }: MessageEvent<TokenEstimateRequest>) => {
  const { id, text, omitBlank } = data;
  let tokens: number | null = null;
  try { tokens = omitBlank ? countNonblankText(text) : countText(text); }
  catch { /* Leave this field unavailable while continuing to count other fields. */ }
  self.postMessage({ id, tokens } satisfies TokenEstimateResponse);
});
