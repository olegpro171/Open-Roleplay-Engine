import { useId, useLayoutEffect, useRef, useState } from 'react';
import { pricingTierLimit, supportsPriceLookup } from '../shared/connection-pricing';
import { connectionSchema } from '../shared/contracts';
import type { ConnectionFieldError } from './connection-parameter-draft';
import { hasPriceDraft, pricingDraft, type PricingDraft } from './connection-pricing-draft';
import { DisclosureSummary } from './DisclosureSummary';
import { InlineNotice } from './InlineNotice';
import { EditorFieldError } from './LibraryEditorFields';
import { discoverModels } from './ModelPicker';
import { errorText, formatMessage, locale, message, t, useLocale, type MessageText } from './localization';

const rateKeys = ['input', 'cached', 'output', 'write'] as const;
const cacheKeys = ['ttlMinutes', 'minimum', 'block'] as const;
type Field = typeof rateKeys[number] | typeof cacheKeys[number] | 'above';

export function ConnectionPricingFields({ model, endpoint, connectionId, apiKey, draft, change, fieldError, disabled }: {
  model: string; endpoint: string; connectionId?: string; apiKey?: string;
  draft: PricingDraft; change: (draft: PricingDraft) => void; fieldError?: ConnectionFieldError; disabled: boolean;
}) {
  useLocale();
  const id = useId();
  const pending = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<MessageText>();
  const priceLookup = supportsPriceLookup(endpoint);
  const ready = Boolean(model && connectionSchema.shape.endpoint.safeParse(endpoint).success);
  const configured = hasPriceDraft(draft);
  const source = draft.fetchedAt ? t('pricing.source', { date: new Date(draft.fetchedAt).toLocaleDateString(locale()) })
    : configured ? t('pricing.manual') : undefined;

  // In-flight catalog reads must never overwrite a newer edit or another model's prices.
  useLayoutEffect(() => {
    setLoading(false);
    setFailure(undefined);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [endpoint, model, apiKey, connectionId, draft, disabled]);

  async function fetchPricing() {
    if (pending.current) return;
    const controller = pending.current = new AbortController();
    setLoading(true);
    setFailure(undefined);
    try {
      const models = await discoverModels({ endpoint, connectionId, apiKey }, controller.signal);
      if (controller.signal.aborted) return;
      const rates = models.find(candidate => candidate.id === model)?.pricing;
      if (!rates) { setFailure(message('pricing.unavailable')); return; }
      const next = pricingDraft({ ...rates, fetchedAt: new Date().toISOString() });
      change({ ...next, ttlMinutes: draft.ttlMinutes, minimum: draft.minimum, block: draft.block });
    } catch (error) {
      if (!controller.signal.aborted) setFailure(errorText(error, message('pricing.unavailable')));
    } finally {
      if (!controller.signal.aborted) { pending.current = null; setLoading(false); }
    }
  }

  function field(key: Field, tierIndex?: number) {
    const tier = tierIndex === undefined ? undefined : draft.tiers[tierIndex];
    const name = tier ? `price.tiers.${tierIndex}.${key}` : `price.${key}`;
    const error = fieldError?.field === name ? formatMessage(fieldError.localized) : undefined;
    const errorId = `${id}-${name}`;
    const label = t(`pricing.${key}`);
    const integer = key === 'minimum' || key === 'block' || key === 'above';
    const cacheSetting = key === 'minimum' || key === 'block' || key === 'ttlMinutes';
    const value = key === 'above' ? tier?.above : cacheSetting ? draft[key] : (tier ?? draft)[key];
    return <label key={key} className="library-editor-setting connection-setting"><span>{label}
      {key === 'write' && <small className="muted">{t('pricing.write_help')}</small>}</span>
      <input name={name} type="text" inputMode={integer ? 'numeric' : 'decimal'} maxLength={64}
        aria-label={label} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined}
        value={value} onChange={event => {
          const text = event.target.value;
          if (tier) {
            const tiers = draft.tiers.map((item, i) => i === tierIndex ? { ...item, [key]: text } : item);
            change({ ...draft, tiers, fetchedAt: undefined });
          } else {
            change({ ...draft, [key]: text, fetchedAt: cacheSetting ? draft.fetchedAt : undefined });
          }
        }} />
      <EditorFieldError id={errorId} error={error} />
    </label>;
  }
  return <details className="editor-disclosure library-editor-disclosure connection-advanced">
    <DisclosureSummary><span>{t('pricing.title')}</span>{source && <small className="muted">{source}</small>}</DisclosureSummary>
    {!ready ? <p className="small muted">{t('pricing.select')}</p> : <div className="connection-advanced-fields connection-pricing">
      <p className="small muted">{t('pricing.help')}</p>
      {priceLookup && <p className="small muted">{t('pricing.route')}</p>}
      <div className="actions">
        {priceLookup && <button type="button" className="secondary" disabled={loading}
          onClick={() => void fetchPricing()}>{t(loading ? 'pricing.loading' : 'pricing.fetch')}</button>}
        {configured && <button type="button" className="quiet" onClick={() => change(pricingDraft())}>{t('pricing.clear')}</button>}
      </div>
      {failure && <InlineNotice message={failure} />}
      {rateKeys.map(key => field(key))}
      {draft.tiers.map((_, index) => <section key={index} className="settings-section">
        <h3>{t('pricing.tier', { number: index + 1 })}</h3>
        {field('above', index)}
        {rateKeys.map(key => field(key, index))}
        <button type="button" className="quiet" onClick={() => change({ ...draft, fetchedAt: undefined,
          tiers: draft.tiers.filter((_, i) => index !== i) })}>{t('pricing.remove')}</button>
      </section>)}
      {draft.tiers.length < pricingTierLimit && <button type="button" className="secondary" onClick={() => {
        const { input, cached, output, write } = draft.tiers.at(-1) ?? draft;
        change({ ...draft, fetchedAt: undefined, tiers: [...draft.tiers, { above: '', input, cached, output, write }] });
      }}>{t('pricing.add')}</button>}
      <section className="settings-section">
        <h3>{t('pricing.cache')}</h3>
        {cacheKeys.map(key => field(key))}
      </section>
    </div>}
  </details>;
}
