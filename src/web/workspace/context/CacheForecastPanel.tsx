import type { ReactNode } from 'react';
import type { CacheCandidate, CacheForecast } from '../../../shared/cache-forecast';
import type { TokenUsage } from '../../../shared/contracts';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { locale, t, useLocale } from '../../localization/localization';

function decision(forecast: CacheForecast, historical: boolean) {
  const selected = forecast.candidates[forecast.chosen];
  if (historical) {
    if (forecast.reason === 'pricing') return t('cache_forecast.unpriced_then');
    if (forecast.reason === 'limit') return t('cache_forecast.over_then');
    return selected.steps ? t('cache_forecast.planned', { count: selected.steps }) : t('cache_forecast.kept');
  }
  switch (forecast.reason) {
    case 'pricing': return t('cache_forecast.pricing');
    case 'none': return t('cache_forecast.none');
    case 'wait': return t('cache_forecast.wait');
    case 'limit': return t(selected.fits ? 'cache_forecast.limit' : 'cache_forecast.incomplete');
    case 'prepare': return t('cache_forecast.prepare', { count: selected.steps });
  }
}

function forecastFormats() {
  const numbers = new Intl.NumberFormat(locale());
  const percent = new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 1 });
  const dollars = new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', maximumSignificantDigits: 5 });
  return { number: numbers.format, rate: percent.format, cost: dollars.format };
}

type Formats = ReturnType<typeof forecastFormats>;

function CacheOption({ option, recommended, format }: {
  option: CacheCandidate; recommended: boolean; format: Formats;
}) {
  const { number, cost } = format;
  const { steps, paid, inputCost, memoryCost, forecastCost, lowReuseCost, highReuseCost } = option;
  const now = inputCost !== undefined && memoryCost !== undefined ? inputCost + memoryCost : undefined;
  return <li>
    <details>
      <DisclosureSummary>
        <span className="cache-option">
          <span>
            {steps ? t('counts.summaries', { count: steps }) : t('cache_forecast.keep')}
            {!option.fits ? <small>{t('cache_forecast.exceeds')}</small>
              : recommended && <small className="cache-recommended">{t('cache_forecast.chosen')}</small>}
          </span>
          {option.fits && <span className="cache-prices">
            <span><small>{t('cache_forecast.now')}</small>{now === undefined ? '—' : cost(now)}</span>
            <span><small>{t('cache_forecast.total')}</small>{forecastCost === undefined ? '—' : cost(forecastCost)}</span>
          </span>}
        </span>
      </DisclosureSummary>
      <dl className="cache-metrics">
        <div><dt>{t('inspector.input_tokens')}</dt><dd>{number(option.inputTokens)}</dd></div>
        {option.matchingTokens !== undefined && <div><dt>{t('cache_forecast.prefix')}</dt><dd>{number(option.matchingTokens)}</dd></div>}
        <div><dt>{t('cache_forecast.story_cached')}</dt><dd>{number(option.cachedTokens)}</dd></div>
        <div><dt>{t('cache_forecast.paid')}</dt><dd>{number(paid)}</dd></div>
        {paid > 0 && option.memoryCachedTokens !== undefined && <div>
          <dt>{t('cache_forecast.memory_cached')}</dt><dd>{number(option.memoryCachedTokens)}</dd>
        </div>}
        <div><dt>{t('cache_forecast.input_cost')}</dt><dd>{inputCost === undefined ? '—' : cost(inputCost)}</dd></div>
        <div><dt>{t('cache_forecast.memory_cost')}</dt><dd>{memoryCost === undefined ? '—' : cost(memoryCost)}</dd></div>
        {lowReuseCost !== undefined && <div><dt>{t('cache_forecast.low_total')}</dt><dd>{cost(lowReuseCost)}</dd></div>}
        {highReuseCost !== undefined && <div><dt>{t('cache_forecast.high_total')}</dt><dd>{cost(highReuseCost)}</dd></div>}
      </dl>
    </details>
  </li>;
}

function ForecastDetails({ forecast, format, historical }: { forecast: CacheForecast; format: Formats; historical: boolean }) {
  const { candidates, chosen, observations, reuse, horizon, learned, minimum, block, nextIn } = forecast;
  const selected = candidates[chosen];
  const { number, rate, cost } = format;
  const saving = chosen > 0 && selected.forecastCost !== undefined && candidates[0].forecastCost !== undefined
    ? candidates[0].forecastCost - selected.forecastCost : 0;
  return <div className="editor-disclosure-content">
    {saving > 0 && <p>
      {t('cache_forecast.saving', { amount: cost(saving) })}{' '}
      {selected.breakEvenIn === 0 ? t('cache_forecast.immediate')
        : selected.breakEvenIn !== undefined && t('cache_forecast.payback', { count: selected.breakEvenIn })}
    </p>}
    {!historical && nextIn !== undefined && nextIn > 0 && <p>{t('cache_forecast.next', { count: nextIn })}</p>}
    {candidates.length > 1 && <>
      <p className="muted">{t('cache_forecast.now_help')}</p>
      {candidates.some(row => row.forecastCost !== undefined) && <p className="muted">{t('cache_forecast.horizon', { count: horizon })}</p>}
      <ul>
        {candidates.map((option, index) => <CacheOption key={index} option={option} recommended={index === chosen} format={format} />)}
      </ul>
      {candidates.some(row => row.lowReuseCost !== undefined) && <p className="muted">{t('cache_forecast.scenarios')}</p>}
      {candidates.some(row => row.sharedConnection) && <p className="muted">{t('cache_forecast.shared')}</p>}
    </>}
    <strong>{t('cache_forecast.basis')}</strong>
    <p className="muted">{learned ? t('cache_forecast.scope')
      : t('cache_forecast.reuse', { rate: rate(reuse), observations: number(observations) })}</p>
    <dl className="cache-metrics">
      {historical && selected.inputCost !== undefined && <div><dt>{t('cache_forecast.input_cost')}</dt><dd>{cost(selected.inputCost)}</dd></div>}
      {selected.matchingTokens !== undefined && <div><dt>{t('cache_forecast.prefix')}</dt><dd>{number(selected.matchingTokens)}</dd></div>}
      {selected.confidence && selected.reuse !== undefined && <>
        <div><dt>{t('cache_forecast.reliability')}</dt><dd>{rate(selected.reuse)}</dd></div>
        <div><dt>{t('cache_forecast.confidence')}</dt><dd>{t(`cache_forecast.${selected.confidence}`)}</dd></div>
      </>}
      {learned && <>
        <div><dt>{t('cache_forecast.reports')}</dt><dd>{number(observations)}</dd></div>
        {(candidates[0].matchingTokens === undefined || (chosen > 0 && candidates[0].matchingTokens > 0)) &&
          <div><dt>{t('cache_forecast.before')}</dt><dd>{rate(reuse)}</dd></div>}
        {minimum !== undefined && <div><dt>{t('pricing.minimum')}</dt><dd>{number(minimum)}</dd></div>}
        {block !== undefined && <div><dt>{t('pricing.block')}</dt><dd>{number(block)}</dd></div>}
      </>}
    </dl>
  </div>;
}

type Props = {
  forecast: CacheForecast;
  view: 'memory' | 'peek' | 'preview' | 'history';
  usage?: TokenUsage | null;
  pricingActions?: ReactNode;
};

export function CacheForecastPanel({ forecast, view, usage, pricingActions }: Props) {
  useLocale();
  const { candidates, chosen } = forecast;
  const selected = candidates[chosen];
  const format = forecastFormats();
  const { cost, number } = format;
  const historical = view === 'history';
  const title = t(historical ? 'cache_forecast.saved' : 'cache_forecast.title');
  const details = <ForecastDetails forecast={forecast} format={format} historical={historical} />;
  const heading = decision(forecast, historical);
  const overview = <div className="cache-overview">
    {view !== 'peek' && <p className="cache-decision">{heading}</p>}
    {forecast.uncertain && <p>{t('cache_forecast.uncertain')}</p>}
    {!historical && selected.fits && selected.steps > 0 && <p>
      {selected.paid ? t('cache_forecast.requests', { count: selected.paid }) : t('cache_forecast.saved_only')}
    </p>}
    <dl className="cache-metrics">
      {selected.fits && <>
        <div><dt>{t('cache_forecast.cached')}</dt><dd>{number(selected.cachedTokens)}</dd></div>
        {!historical && selected.inputCost !== undefined && <div><dt>{t('cache_forecast.input_cost')}</dt><dd>{cost(selected.inputCost)}</dd></div>}
        {selected.paid > 0 && <div><dt>{t('cache_forecast.memory_cost')}</dt>
          <dd>{selected.memoryCost === undefined ? t('cache_forecast.unknown') : cost(selected.memoryCost)}</dd></div>}
      </>}
      {historical && <div><dt>{t('cache_forecast.actual')}</dt>
        <dd>{usage?.cachedInputTokens === undefined ? t('cache_forecast.unreported') : number(usage.cachedInputTokens)}</dd></div>}
      {historical && usage?.cacheWriteTokens !== undefined && <div><dt>{t('inspector.cache_write_tokens')}</dt><dd>{number(usage.cacheWriteTokens)}</dd></div>}
    </dl>
    {pricingActions}
    {view === 'memory' && <p className="muted">{t('cache_forecast.recheck')}</p>}
    {view === 'preview' && (forecast.reason === 'prepare' || forecast.reason === 'limit') && <p className="muted">{t('cache_forecast.preview')}</p>}
  </div>;

  return <section className="cache-forecast" aria-label={t('cache_forecast.title')}>
    {view === 'peek' ? <details className="editor-disclosure">
      <DisclosureSummary><span>{title}<small>{heading}</small></span></DisclosureSummary>
      {overview}
      {details}
    </details> : <>
      {view !== 'memory' && <h2>{title}</h2>}
      {overview}
      <details className="editor-disclosure">
        <DisclosureSummary>{t(candidates.length > 1 && selected.forecastCost !== undefined ? 'cache_forecast.compare' : 'cache_forecast.details')}</DisclosureSummary>
        {details}
      </details>
    </>}
  </section>;
}
