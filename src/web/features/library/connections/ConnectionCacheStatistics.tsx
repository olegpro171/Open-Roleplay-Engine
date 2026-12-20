import { useLayoutEffect, useRef, useState } from 'react';
import { cacheStatisticsSchema, type CacheStatistics } from '../../../../shared/cache-statistics';
import { api, ApiError } from '../../../platform/api';
import { useConfirmation } from '../../../ui/dialogs/Confirmation';
import { DisclosureSummary } from '../../../ui/DisclosureSummary';
import { ReadFailure } from '../../../ui/InlineNotice';
import { errorText, locale, message, t, useLocale, type MessageText } from '../../../localization/localization';

type State =
  | { kind: 'loading' | 'stale' }
  | { kind: 'failed'; error: MessageText }
  | { kind: 'ready' | 'refreshing' | 'resetting' | 'reset'; data: CacheStatistics };

function forecastSummary(accuracy: CacheStatistics['accuracy']) {
  if (!accuracy) return t('cache_stats.no_comparisons');
  // Both averages are rounded. A zero bias can also hide offsetting misses.
  if (!accuracy.bias) return t(accuracy.meanAbsoluteError ? 'cache_stats.balanced' : 'cache_stats.close');
  const count = Math.abs(accuracy.bias);
  return t(accuracy.bias > 0 ? 'cache_stats.over' : 'cache_stats.under', {
    count, tokens: count.toLocaleString(locale()),
  });
}

function Statistics({ data }: { data: CacheStatistics }) {
  const numbers = new Intl.NumberFormat(locale());
  const { attempts, observations, summaries, accuracy, minimum, block } = data;
  if (!attempts) return <p className="small muted">{t(data.canReset ? 'cache_stats.legacy' : 'cache_stats.empty')}</p>;
  return <>
    <p>{forecastSummary(accuracy)}</p>
    <dl>
      <div><dt>{t('cache_stats.attempts')}</dt><dd>{numbers.format(attempts)}</dd></div>
      <div><dt>{t('cache_stats.summaries')}</dt><dd>{numbers.format(summaries)}</dd></div>
      <div><dt>{t('cache_stats.used')}</dt><dd>{numbers.format(observations)}</dd></div>
      <div><dt>{t('cache_stats.compared')}</dt><dd>{numbers.format(accuracy?.count ?? 0)}</dd></div>
    </dl>
    {(accuracy || minimum !== undefined || block !== undefined) && <details className="editor-disclosure">
      <DisclosureSummary>{t('cache_stats.details')}</DisclosureSummary>
      <div className="editor-disclosure-content">
        <dl>
          {accuracy && <>
            <div><dt>{t('cache_stats.error')}</dt><dd>{numbers.format(accuracy.meanAbsoluteError)}</dd></div>
            <div><dt>{t('cache_stats.bias')}</dt>
              <dd>{accuracy.bias.toLocaleString(locale(), { signDisplay: 'exceptZero' })}</dd></div>
          </>}
          {minimum !== undefined && <div><dt>{t('cache_stats.minimum')}</dt><dd>{numbers.format(minimum)}</dd></div>}
          {block !== undefined && <div><dt>{t('cache_stats.block')}</dt><dd>{numbers.format(block)}</dd></div>}
        </dl>
        {accuracy && <p className="small muted">{t('cache_stats.explain_bias')}</p>}
      </div>
    </details>}
  </>;
}

export function ConnectionCacheStatistics({ id, revision, name, model }: {
  id: string; revision: number; name: string; model: string;
}) {
  useLocale();
  const confirm = useConfirmation();
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const path = `/library/connections/${id}/cache-statistics`;
  useLayoutEffect(() => () => pending.current?.abort(), []);

  async function request(reset?: CacheStatistics) {
    if (pending.current) return;
    const controller = pending.current = new AbortController();
    if (reset) setState({ kind: 'resetting', data: reset });
    else if ('data' in state) setState({ kind: 'refreshing', data: state.data });
    else setState({ kind: 'loading' });
    try {
      const response = reset
        ? await api(`${path}/reset`, 'POST', { token: reset.token }, controller.signal)
        : await api(path, 'GET', undefined, controller.signal);
      if (controller.signal.aborted) return;
      const data = cacheStatisticsSchema.parse(response);
      if (data.connectionRevision !== revision) setState({ kind: 'stale' });
      else setState({ kind: reset ? 'reset' : 'ready', data });
    } catch (error) {
      if (controller.signal.aborted) return;
      // If the acknowledgement was lost, read the current state before offering another reset.
      const failure = error instanceof ApiError && error.localized ? errorText(error)
        : message(reset ? 'cache_stats.reset_failed' : 'cache_stats.load_failed');
      setState({ kind: 'failed', error: failure });
    } finally {
      pending.current = null;
    }
  }

  return <details className="editor-disclosure library-editor-disclosure connection-advanced"
    onToggle={event => { if (event.target === event.currentTarget && event.currentTarget.open) void request(); }}>
    <DisclosureSummary><span>{t('cache_stats.title')}</span></DisclosureSummary>
    <div className="connection-advanced-fields connection-cache-statistics">
      <p className="small muted">{t('cache_stats.scope', { name, model })}</p>
      {state.kind === 'loading' && <p role="status">{t('cache_stats.loading')}</p>}
      {state.kind === 'stale' && <p role="alert">{t('libraries.the_library_changed_close_this_editor_and')}</p>}
      {state.kind === 'failed' && <ReadFailure message={state.error} retry={() => void request()} />}
      {'data' in state && <>
        {state.kind === 'reset' ? <p role="status">{t('cache_stats.reset_done')}</p> : <Statistics data={state.data} />}
        <div className="actions">
          <button type="button" className="secondary" disabled={state.kind === 'resetting'}
            aria-disabled={state.kind === 'refreshing'} onClick={() => void request()}>{t('cache_stats.refresh')}</button>
          <button type="button" className="quiet" disabled={!state.data.canReset || state.kind === 'resetting' || state.kind === 'refreshing'}
            onClick={event => confirm({
              title: message('cache_stats.confirm'), message: message('cache_stats.confirm_body', { name, model }),
              actionLabel: message('cache_stats.reset'), returnFocus: event.currentTarget,
              onConfirm: () => void request(state.data),
            })}>{t(state.kind === 'resetting' ? 'cache_stats.resetting' : 'cache_stats.reset')}</button>
          {state.kind === 'refreshing' && <span role="status" className="small muted">{t('cache_stats.loading')}</span>}
        </div>
      </>}
    </div>
  </details>;
}
