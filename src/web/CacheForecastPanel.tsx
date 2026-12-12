import type { CacheForecast } from '../shared/cache-forecast';
import type { TokenUsage } from '../shared/contracts';
import { DisclosureSummary } from './DisclosureSummary';
import { locale, t, useLocale } from './localization';

function decision(forecast: CacheForecast) {
  switch (forecast.reason) {
    case 'pricing': return t('cache_forecast.pricing');
    case 'none': return t('cache_forecast.none');
    case 'wait': return t('cache_forecast.wait');
    case 'limit': return t(forecast.candidates[forecast.chosen].fits ? 'cache_forecast.limit' : 'cache_forecast.incomplete');
    case 'prepare': return t('cache_forecast.prepare', { count: forecast.candidates[forecast.chosen].steps });
  }
}

export function CacheForecastPanel({ forecast, historical, usage }: {
  forecast: CacheForecast; historical?: boolean; usage?: TokenUsage | null;
}) {
  useLocale();
  const { candidates, chosen, observations, reuse, horizon, nextIn, learned, minimum, block } = forecast;
  const selected = candidates[chosen];
  const numbers = new Intl.NumberFormat(locale());
  const percent = new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 1 });
  const rate = percent.format(reuse);
  const dollars = new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', maximumSignificantDigits: 5 });
  const cost = (value?: number) => value === undefined ? '—' : dollars.format(value);
  const saving = chosen > 0 && selected.forecastCost !== undefined && candidates[0].forecastCost !== undefined
    ? candidates[0].forecastCost - selected.forecastCost : 0;
  const preparation = candidates[chosen || 1];
  const compareNow = candidates[0].fits && candidates[0].inputCost !== undefined && preparation?.fits
    && preparation.inputCost !== undefined && preparation.memoryCost !== undefined;
  const canCompare = candidates.length > 1;
  return <section className="cache-forecast" aria-label={t('cache_forecast.title')}>
    {historical && <h2>{t('cache_forecast.saved')}</h2>}
    <p>
      <strong>{decision(forecast)}</strong>
      {nextIn !== undefined && nextIn > 0 && <> {t('cache_forecast.next', { count: nextIn })}</>}
    </p>
    {forecast.uncertain && <p className="muted">{t('cache_forecast.uncertain')}</p>}
    <dl className="memory-counts">
      {selected.fits && <>
        {selected.matchingTokens !== undefined && <div>
          <dt>{t('cache_forecast.prefix')}</dt><dd>{numbers.format(selected.matchingTokens)}</dd>
        </div>}
        <div><dt>{t('cache_forecast.cached')}</dt><dd>{numbers.format(selected.cachedTokens)}</dd></div>
        {selected.confidence && selected.reuse !== undefined && <>
          <div><dt>{t('cache_forecast.reliability')}</dt><dd>{percent.format(selected.reuse)}</dd></div>
          <div><dt>{t('cache_forecast.confidence')}</dt><dd>{t(`cache_forecast.${selected.confidence}`)}</dd></div>
        </>}
        {compareNow ? <>
          <div><dt>{t('cache_forecast.keep_now')}</dt><dd>{cost(candidates[0].inputCost)}</dd></div>
          <div><dt>{t('cache_forecast.prepare_now', { count: preparation.steps })}</dt><dd>{cost(preparation.inputCost! + preparation.memoryCost!)}</dd></div>
        </> : selected.inputCost !== undefined && <div><dt>{t('cache_forecast.input_cost')}</dt><dd>{cost(selected.inputCost)}</dd></div>}
        {!compareNow && selected.steps > 0 && <div><dt>{t('cache_forecast.memory_cost')}</dt><dd>{cost(selected.memoryCost)}</dd></div>}
      </>}
      {historical && usage?.cachedInputTokens !== undefined && <div><dt>{t('cache_forecast.actual')}</dt><dd>{numbers.format(usage.cachedInputTokens)}</dd></div>}
      {historical && usage?.cacheWriteTokens !== undefined && <div><dt>{t('inspector.cache_write_tokens')}</dt><dd>{numbers.format(usage.cacheWriteTokens)}</dd></div>}
    </dl>
    {saving > 0 && selected.breakEvenIn !== undefined && <p className="muted">
      {selected.breakEvenIn === 0 ? t('cache_forecast.immediate') : t('cache_forecast.payback', { count: selected.breakEvenIn })}
    </p>}
    <details className="editor-disclosure">
      <DisclosureSummary>{t(canCompare ? 'cache_forecast.compare' : 'cache_forecast.details')}</DisclosureSummary>
      <div className="editor-disclosure-content">
        {learned ? <>
          <p className="muted">{t('cache_forecast.scope')}</p>
          <dl className="memory-counts">
            <div><dt>{t('cache_forecast.reports')}</dt><dd>{numbers.format(observations)}</dd></div>
            {(candidates[0].matchingTokens === undefined || (chosen > 0 && candidates[0].matchingTokens > 0)) &&
              <div><dt>{t('cache_forecast.before')}</dt><dd>{rate}</dd></div>}
            {minimum !== undefined && <div><dt>{t('pricing.minimum')}</dt><dd>{numbers.format(minimum)}</dd></div>}
            {block !== undefined && <div><dt>{t('pricing.block')}</dt><dd>{numbers.format(block)}</dd></div>}
          </dl>
        </> : <p className="muted">{t('cache_forecast.reuse', { rate, observations: numbers.format(observations) })}</p>}
        {canCompare && <>
          {candidates.some(candidate => candidate.sharedConnection) && <p className="muted">{t('cache_forecast.shared')}</p>}
          <p className="muted">{t('cache_forecast.horizon', { count: horizon })}</p>
          {candidates.some(row => row.lowReuseCost !== undefined) && <p className="muted">{t('cache_forecast.scenarios')}</p>}
          {saving > 0 && <p>{t('cache_forecast.saving', { amount: cost(saving) })}</p>}
          <ul>
            {candidates.map((candidate, index) => <li key={index}>
              <div className="cache-option">
                <strong>{candidate.steps ? t('counts.summaries', { count: candidate.steps }) : t('cache_forecast.keep')}</strong>
                {!candidate.fits ? <span>{t('cache_forecast.exceeds')}</span> : index === chosen && <span>{t('cache_forecast.chosen')}</span>}
              </div>
              <dl>
                <div><dt>{t('inspector.input_tokens')}</dt><dd>{numbers.format(candidate.inputTokens)}</dd></div>
                {candidate.matchingTokens !== undefined && <div><dt>{t('cache_forecast.prefix')}</dt><dd>{numbers.format(candidate.matchingTokens)}</dd></div>}
                <div><dt>{t(learned ? 'cache_forecast.story_cached' : 'inspector.cached_input_tokens')}</dt><dd>{numbers.format(candidate.cachedTokens)}</dd></div>
                <div><dt>{t('cache_forecast.paid')}</dt><dd>{numbers.format(candidate.paid)}</dd></div>
                {candidate.paid > 0 && candidate.memoryCachedTokens !== undefined && <div>
                  <dt>{t('cache_forecast.memory_cached')}</dt><dd>{numbers.format(candidate.memoryCachedTokens)}</dd>
                </div>}
                <div><dt>{t('cache_forecast.input_cost')}</dt><dd>{cost(candidate.inputCost)}</dd></div>
                <div><dt>{t('cache_forecast.memory_cost')}</dt><dd>{cost(candidate.memoryCost)}</dd></div>
              </dl>
              <dl className="cache-totals">
                {candidate.lowReuseCost !== undefined && <div><dt>{t('cache_forecast.low_total')}</dt><dd>{cost(candidate.lowReuseCost)}</dd></div>}
                <div><dt>{t('cache_forecast.total')}</dt><dd>{cost(candidate.forecastCost)}</dd></div>
                {candidate.highReuseCost !== undefined && <div><dt>{t('cache_forecast.high_total')}</dt><dd>{cost(candidate.highReuseCost)}</dd></div>}
              </dl>
            </li>)}
          </ul>
        </>}
      </div>
    </details>
  </section>;
}
