import { useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { pricingTierLimit, supportsPriceLookup } from '../../../../shared/connection-pricing';
import { connectionSchema } from '../../../../shared/contracts';
import type { ConnectionFieldError } from './connection-parameter-draft';
import { hasPriceDraft, pricingDraft, type PricingDraft } from './connection-pricing-draft';
import { DisclosureSummary } from '../../../ui/DisclosureSummary';
import { InlineNotice } from '../../../ui/InlineNotice';
import { EditorFieldError } from '../../../ui/editors/LibraryEditorFields';
import { discoverModels } from './ModelPicker';
import { errorText, formatMessage, locale, message, t, useLocale, type MessageText } from '../../../localization/localization';

const rateKeys = ['input', 'cached', 'output'] as const;
const cacheKeys = ['write', 'ttlMinutes', 'minimum', 'block'] as const;
type Field = typeof rateKeys[number] | typeof cacheKeys[number] | 'above';

export function ConnectionPricingFields({ model, endpoint, connectionId, connectionName, initiallyOpen, apiKey, draft, change, fieldError, disabled }: {
  model: string; endpoint: string; connectionId?: string; connectionName: string; initiallyOpen?: boolean; apiKey?: string;
  draft: PricingDraft; change: (draft: PricingDraft) => void; fieldError?: ConnectionFieldError; disabled: boolean;
}) {
  useLocale();
  const id = useId();
  const panel = useRef<HTMLDetailsElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<MessageText>();
  const priceLookup = supportsPriceLookup(endpoint);
  const ready = Boolean(model && connectionSchema.shape.endpoint.safeParse(endpoint).success);
  const configured = hasPriceDraft(draft);
  const customCache = cacheKeys.some(key => draft[key].trim());
  const source = draft.fetchedAt ? t('pricing.source', { date: new Date(draft.fetchedAt).toLocaleDateString(locale()) })
    : configured ? t('pricing.manual') : t('pricing.optional');

  useLayoutEffect(() => {
    if (!initiallyOpen || !panel.current) return;
    panel.current.open = true;
    panel.current.querySelector('summary')?.focus({ preventScroll: true });
    panel.current.scrollIntoView({ block: 'start' });
  }, [initiallyOpen]);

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

  // Clearing prices and changing tier count can disable or remove the initiating button.
  function changeAndFocus(button: HTMLButtonElement, next: PricingDraft, target: string) {
    const form = button.form;
    flushSync(() => change(next));
    const control = form?.elements.namedItem(target);
    if (control instanceof HTMLElement) control.focus();
  }

  function field(key: Field, tierIndex?: number) {
    const tier = tierIndex === undefined ? undefined : draft.tiers[tierIndex];
    const name = tier ? `price.tiers.${tierIndex}.${key}` : `price.${key}`;
    const error = fieldError?.field === name ? formatMessage(fieldError.localized) : undefined;
    const errorId = `${id}-${name}`;
    const label = t(`pricing.${key}`);
    const help = key === 'write' ? t('pricing.write_help')
      : !tier && (key === 'input' || key === 'cached' || key === 'output') ? t(`pricing.${key}_help`) : undefined;
    const helpId = `${errorId}-help`;
    const integer = key === 'minimum' || key === 'block' || key === 'above';
    const cacheSetting = key === 'minimum' || key === 'block' || key === 'ttlMinutes';
    const value = key === 'above' ? tier?.above : cacheSetting ? draft[key] : (tier ?? draft)[key];
    return <label key={key} className="library-editor-setting connection-setting"><span>{label}
      {help && <small className="muted" id={helpId}>{help}</small>}</span>
      <input name={name} type="text" inputMode={integer ? 'numeric' : 'decimal'} maxLength={64}
        aria-label={label} aria-invalid={error ? true : undefined}
        aria-describedby={[help && helpId, error && errorId].filter(Boolean).join(' ') || undefined}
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
  return <details ref={panel} className="editor-disclosure library-editor-disclosure connection-advanced pricing-editor">
    <DisclosureSummary><span>{t('pricing.title')}</span><small className="muted">{source}</small></DisclosureSummary>
    {!ready ? <p className="small muted">{t('pricing.select')}</p> : <div className="connection-advanced-fields connection-pricing">
      {initiallyOpen && <div>
        <p className="pricing-identity"><strong>{connectionName}</strong> <span className="muted">{model}</span></p>
        <p className="small muted">{t('pricing.shared')}</p>
      </div>}
      <p className="small muted">{t('pricing.help')}</p>
      {priceLookup && <div className="pricing-lookup">
        <button type="button" className="secondary" disabled={loading} aria-describedby={`${id}-route`}
          onClick={() => void fetchPricing()}>{t(loading ? 'pricing.loading' : 'pricing.fetch')}</button>
        <p id={`${id}-route`} className="small muted">{t('pricing.route')}</p>
      </div>}
      {failure && <InlineNotice message={failure} />}
      <div role="group" aria-labelledby={`${id}-units`}>
        <div className="pricing-heading">
          <h3 id={`${id}-units`}>{t('pricing.units')}</h3>
          <button type="button" className="quiet" disabled={!configured}
            onClick={event => changeAndFocus(event.currentTarget, pricingDraft(), 'price.input')}>{t('pricing.clear')}</button>
        </div>
        {rateKeys.map(key => field(key))}
      </div>
      <details className="editor-disclosure">
        <DisclosureSummary>
          <span>{t('pricing.cache')}</span>
          {customCache && <small className="muted">{t('pricing.custom')}</small>}
        </DisclosureSummary>
        <div className="editor-disclosure-content">
          <p className="small muted">{t('pricing.cache_help')}</p>
          {cacheKeys.map(key => field(key))}
        </div>
      </details>
      <details className="editor-disclosure">
        <DisclosureSummary>
          <span>{t('pricing.tiers')}</span>
          {draft.tiers.length > 0 && <small className="muted">{draft.tiers.length.toLocaleString(locale())}</small>}
        </DisclosureSummary>
        <div className="editor-disclosure-content">
          <p className="small muted">{t('pricing.tiers_help')}</p>
          {draft.tiers.map((_, index) => <section key={index} className="settings-section" aria-labelledby={`${id}-tier-${index}`}>
            <div className="pricing-heading">
              <h3 id={`${id}-tier-${index}`}>{t('pricing.tier', { number: index + 1 })}</h3>
              <button type="button" className="quiet" onClick={event => {
                const tiers = draft.tiers.filter((_, i) => index !== i);
                changeAndFocus(event.currentTarget, { ...draft, fetchedAt: undefined, tiers },
                  index < tiers.length ? `price.tiers.${index}.above` : 'price.add');
              }}>{t('pricing.remove')}</button>
            </div>
            {field('above', index)}
            {rateKeys.map(key => field(key, index))}
            {field('write', index)}
          </section>)}
          {draft.tiers.length < pricingTierLimit && <button type="button" className="secondary" name="price.add" onClick={event => {
            const { input, cached, output, write } = draft.tiers.at(-1) ?? draft;
            const tiers = [...draft.tiers, { above: '', input, cached, output, write }];
            changeAndFocus(event.currentTarget, { ...draft, fetchedAt: undefined, tiers }, `price.tiers.${draft.tiers.length}.above`);
          }}>{t('pricing.add')}</button>}
        </div>
      </details>
      {configured && <p className="small muted">{t('pricing.reset_help')}</p>}
    </div>}
  </details>;
}
