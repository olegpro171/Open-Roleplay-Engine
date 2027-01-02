import { ReadFailure } from '../../ui/InlineNotice';
import { useBranchReads } from '../../workspace/sync/retained-reads';
import { useRetainedRead } from '../../workspace/sync/useRetainedRead';
import { activeMemoryMode } from '../../../shared/memory-mode';
import { cacheSetup, memoryModeLabels } from '../../workspace/context/MemoryModeField';
import { CacheForecastPanel } from '../../workspace/context/CacheForecastPanel';
import { formatMessage, t, useLocale, locale } from '../../localization/localization';
import type { MemorySnapshot } from '../../../shared/contracts';
import type { WorkspaceLibrary } from '../../../shared/library';
import type { ContextInspection } from '../../../shared/context';
import { api } from '../../platform/api';
import { Icon } from '../../ui/Icon';
import { BudgetBreakdown, EstimatedInput } from '../../workspace/context/PromptPeek';
import { WarningActions, WarningDetails } from '../../ui/dialogs/WarningDialog';

export function useMemoryPlan(snapshot: MemorySnapshot, hasConnection: boolean, refreshId: number) {
  const retained = useBranchReads();
  const planKey = JSON.stringify([snapshot.revision, snapshot.context.revision, snapshot.generating, refreshId]);
  const calculation = useRetainedRead(retained.plan, hasConnection ? planKey : null, signal =>
    api<ContextInspection>(`/chats/${snapshot.id}/context/plan`, 'GET', undefined, signal),
  { retain: snapshot.settings.memoryMode !== 'cache' }); // Cache reuse also depends on elapsed time.
  // Only the current revision can drive preparation. While measuring, keep the
  // previous counts visible without treating them as actionable.
  const plan = calculation.error ? undefined : calculation.value ?? calculation.previous;
  const planCurrent = Boolean(calculation.value && !calculation.error);
  const summariesEnabled = snapshot.summariesEnabled;
  const active = snapshot.context.jobs.find(job => job.status === 'running');
  const awaiting = snapshot.context.jobs.find(job => job.status === 'awaiting_review');
  const savedMode = snapshot.settings.memoryMode ?? 'target';
  const currentPlan = planCurrent ? plan : null;
  const replay = currentPlan?.preparation;
  const blocked = plan?.blockedMessage ? formatMessage(plan.blockedMessage) : plan?.blocked;
  const replayBlocked = replay?.blockedMessage ? formatMessage(replay.blockedMessage) : replay?.blocked;
  const activeMode = activeMemoryMode(savedMode, summariesEnabled, Boolean(snapshot.settings.contextPresetId));
  const forecast = activeMode === 'cache' && !active && !snapshot.generating && !blocked && !replayBlocked
    ? currentPlan?.cacheForecast : undefined;
  function memoryStatus() {
    if (summariesEnabled && active) return t('memory.preparing_memory_steps_started_preparation_continues_if', { stepCount: active.stepCount });
    if (blocked) return blocked;
    if (!summariesEnabled) return t('memory.summaries_are_disabled');
    if (forecast) return '';
    if (activeMode === 'target' && plan?.ready) return t('memory.ready_the_current_assembled_input_fits_the');
    if (!currentPlan || replayBlocked) return '';
    const next = currentPlan.next ?? replay?.next;
    if (next) {
      const position = (id: string | undefined) => snapshot.turnSources.findIndex(source => source.turnId === id) + 1;
      return t(next.level === 1 ? 'memory.batch_available' : 'memory.promotion_available', {
        first: position(next.turnIds[0]), last: position(next.turnIds.at(-1)),
      });
    }
    if (activeMode !== 'maximum') return '';
    if (replay?.selectionChanged) return t('memory.saved_ready');
    return currentPlan.ready ? t('memory.compacted') : '';
  }
  const needsPreparation = forecast ? forecast.reason === 'prepare' || forecast.reason === 'limit'
    : currentPlan && (!currentPlan.ready || replay?.next || replay?.selectionChanged);
  const status = hasConnection && !planCurrent
    ? calculation.error ? '' : t('memory.measuring')
    : memoryStatus();
  const operation = currentPlan?.next;

  return {
    plan, currentPlan, planCurrent, active, awaiting, activeMode, forecast, status, blocked, replayBlocked,
    needsPreparation, operation, error: calculation.error, retry: calculation.retry, hasConnection,
  };
}

export type ComparedInput = { kind: 'opening' | 'continuation' | 'draft'; inputTokens: number };

export function MemoryOverview({
  comparedInput, snapshot, library, measurement, stoppedMessage, pricingDisabled, editPricing, openPins, openSettings,
}: {
  comparedInput: ComparedInput | null;
  snapshot: MemorySnapshot;
  library: WorkspaceLibrary;
  measurement: ReturnType<typeof useMemoryPlan>;
  stoppedMessage: string;
  pricingDisabled: boolean;
  editPricing: (id: string) => void;
  openPins: () => void;
  openSettings: () => void;
}) {
  useLocale();
  const { plan, active, activeMode, forecast, status, blocked, replayBlocked, error, retry, hasConnection } = measurement;
  const summariesEnabled = snapshot.summariesEnabled;
  const comparison = measurement.currentPlan && !active && comparedInput && t(
    comparedInput.kind === 'continuation' ? 'memory.live_continuation'
      : comparedInput.kind === 'opening' ? 'memory.live_opening' : 'memory.live_draft', {
      total: comparedInput.inputTokens.toLocaleString(locale()),
      difference: (comparedInput.inputTokens - measurement.currentPlan.inputTokens).toLocaleString(locale(), { signDisplay: 'always' }),
    });
  const historyFits = activeMode === 'target' && !active && measurement.currentPlan?.ready && !blocked && !replayBlocked;
  const pricing = forecast && cacheSetup(library, snapshot.settings.connectionId, snapshot.settings.contextPresetId);
  return <>
    {plan ? <div className="budget memory-overview">
      <div className="memory-measurements">
        {status && status !== stoppedMessage && <p role="status" data-testid="memory-status">
          {comparison && historyFits ? t('memory.saved_history_fits') : status}
        </p>}
        <div className="memory-estimate">
          {!(comparison && historyFits) && <span className="estimate-purpose">{t('memory.saved_history')}</span>}
          <EstimatedInput input={plan.inputTokens} limit={plan.effectiveLimit} kind={plan.limitKind ?? 'target'} memoryMode={activeMode} />
        </div>
        {comparison && <div className="memory-input-comparison" role="status">
          {comparison}
          {historyFits && !measurement.needsPreparation && !plan.stale.length && ' ' + t('memory.no_further_reduction')}
        </div>}
        <div className="memory-facts">
          <span>{t(memoryModeLabels[activeMode])}</span>
          <dl className="memory-counts">
            <div><dt>{t("memory.verbatim_count")}</dt><dd>{plan.verbatimTurnIds.length.toLocaleString(locale())}</dd></div>
            {summariesEnabled && <>
              <div><dt>{t("memory.active_count")}</dt><dd>{snapshot.context.selected.length.toLocaleString(locale())}</dd></div>
              <div><dt>{t("memory.archived_count")}</dt><dd>{snapshot.context.archivedTurnIds.length.toLocaleString(locale())}</dd></div>
            </>}
          </dl>
        </div>
      </div>
      {forecast && <CacheForecastPanel view="memory" forecast={forecast}
        pricingActions={pricing && pricing.missing.length > 0 && <div className="cache-pricing-actions">
          {pricing.missing.map(item => <button key={item.id} type="button" className="quiet text-link"
            disabled={pricingDisabled} onClick={() => editPricing(item.id)}>
            <Icon name="EditOutline" />{t(item.id === pricing.story?.id ? 'memory.price_story' : 'memory.price_summaries', { name: item.name })}
          </button>)}
        </div>} />}
      {replayBlocked && !active && replayBlocked !== blocked && replayBlocked !== stoppedMessage && <p role="status">{replayBlocked}</p>}
      {plan.overflowEstimate && <BudgetBreakdown request={plan.overflowEstimate} />}
      {(plan.blockedMessage?.key === 'pins.required_budget' || Boolean(plan.overflowEstimate?.allocations.pinned)) && <button type="button" className="secondary" onClick={openPins}>{t('pins.title')}</button>}
    </div> : status && <p role="status" data-testid="memory-status">{status}</p>}
    {!hasConnection && <WarningActions><WarningDetails message={t('errors.select_a_roleplay_connection_to_measure_the_complete')}
      actions={close => <button type="button" className="secondary" onClick={() => { close(); openSettings(); }}>{t('app.chat_settings')}</button>} /></WarningActions>}
    {error && <ReadFailure message={error} retry={retry} />}
  </>;
}
