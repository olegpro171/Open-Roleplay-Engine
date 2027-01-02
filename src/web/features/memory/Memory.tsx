import { flushSync } from 'react-dom';
import { revealSettingsFailure } from '../../workspace/sync/useSettingsAutosave';
import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import type { OutcomeReceipts } from '../../workspace/sync/useAcknowledgedOutcomes';
import { type MemoryBehavior, MemorySettings, useMemorySettings } from './MemorySettings';
import { MemoryOverview, useMemoryPlan, type ComparedInput } from './MemoryOverview';
import { SummaryDeletionReview, useSummaryDeletion } from './SummaryDeletionReview';
import { InlineNotice, NoticeDismiss } from '../../ui/InlineNotice';
import { useConfirmEditorLeave, useWarnOnEditorLeave, type useEditorLeaveGuard } from '../../ui/editors/EditorLeaveGuard';
import { ChatWorkspace } from '../../workspace/ChatWorkspace';
import { EditorTabs } from '../../ui/editors/EditorTabs';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { formatMessage, t, useLocale } from '../../localization/localization';
import { newId } from '../../platform/uuid';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MemorySnapshot } from '../../../shared/contracts';
import type { WorkspaceLibrary } from '../../../shared/library';
import { refKey, type ContextJob, type SummaryNode } from '../../../shared/context';
import type { StoryPreparation } from '../../../shared/transcript';
import { staleSummarySources } from '../../../core/context';
import { api } from '../../platform/api';
import { Icon } from '../../ui/Icon';
import { SummaryInspection, type SummarySearchTarget } from './SummaryInspection';
import { MemoryLayerPlot, layerSummaries, summaryDeletionRows } from './MemoryLayerPlot';
import { useTimelineReader } from './useTimelineReader';
import { MemoryCoverage } from './MemoryCoverage';
import { MemoryHistory } from './MemoryHistory';
import { RefusalReview } from './RefusalReview';
import { SummaryFiles } from './SummaryFiles';

const RepairReview = lazy(() => import('./RepairReview').then(module => ({ default: module.RepairReview })));

const memoryTabs = [['current', 'memory.current'], ['history', 'memory.history'], ['settings', 'memory.preparation_settings']] as const;

type Props = {
  sidebar: ReactNode;
  returnToChat: () => void;
  initialSearch: SummarySearchTarget | null;
  reopenSearch: () => void;
  leaveGuard: ReturnType<typeof useEditorLeaveGuard>;
  refreshId: number;
  snapshot: MemorySnapshot;
  comparedInput: ComparedInput | null;
  library: WorkspaceLibrary;
  busy: boolean;
  run: RunCommand;
  editPreset: (id: string) => void;
  editPricing: (id: string) => void;
  openPins: () => void;
  outcomes: OutcomeReceipts;
  hasConnection: boolean;
  openSettings: () => void;
  behavior: MemoryBehavior;
  preparation?: StoryPreparation;
  inspectRequest: (id: string) => void;
};

export function Memory({
  sidebar, returnToChat, initialSearch, reopenSearch, leaveGuard, refreshId, snapshot, library, busy, run, editPreset,
  editPricing, behavior, comparedInput, outcomes, hasConnection, openSettings, openPins, preparation, inspectRequest,
}: Props) {
  useLocale();
  const confirmAction = useConfirmation(snapshot.id);
  const measurement = useMemoryPlan(snapshot, hasConnection, refreshId);
  const { plan, currentPlan, planCurrent, active, awaiting, forecast, needsPreparation, operation } = measurement;
  const settings = useMemorySettings(snapshot, behavior, run);
  const { unsavedSettings, retrySettings, retrySettingsUnavailable, autoRetry, maxRetries } = settings;
  const [editedSummary, setEditedSummary] = useState<SummaryNode | null>(null);
  const summaryDirty = Boolean(editedSummary);
  const leaveSummary = useConfirmEditorLeave(snapshot.id, () => summaryDirty);
  const [tab, setTab] = useState<(typeof memoryTabs)[number][0]>('current');
  const [repairSession, setRepairSession] = useState('');
  const [zoom, setZoom] = useState(false);
  const [inspectedKey, setInspected] = useState<string | null | undefined>(() => {
    if (!initialSearch) return undefined;
    if (initialSearch.branchRevision !== snapshot.revision) return null;
    const hit = initialSearch.hit;
    const node = snapshot.context.summaries.find(node => node.id === hit.id && node.revision === hit.revision);
    return node?.approved && node.text.slice(hit.start, hit.end) === hit.match ? refKey(node) : null;
  });
  // Keep an open draft readable if another client replaces or clears its saved summary.
  const inspected = (inspectedKey ? snapshot.context.summaries.find(node => refKey(node) === inspectedKey) : undefined)
    ?? (editedSummary && refKey(editedSummary) === inspectedKey ? editedSummary : undefined);
  const [searchOrigin, setSearchOrigin] = useState(initialSearch ? (inspectedKey ? 'results' : 'stale') : null);
  const deletionReview = useSummaryDeletion(snapshot, preparation, setTab);
  const { deletion, setDeletionTarget, reviewToken, deletionHeading, restoring } = deletionReview;
  const timelineReader = useTimelineReader();
  const inspectSummary = (node: SummaryNode | null, after?: () => void) => {
    if (!after && (node ? refKey(node) : null) === inspectedKey) return;
    leaveSummary(() => {
      if (searchOrigin === 'stale') setSearchOrigin('results');
      setInspected(node ? refKey(node) : null);
      setDeletionTarget(null);
      after?.();
    });
  };
  const summariesEnabled = snapshot.summariesEnabled;
  const retryFailure = summariesEnabled && retrySettings.error != null;
  const locked = busy || Boolean(active) || snapshot.generating;
  const selected = useMemo(() => new Set(snapshot.context.selected.map(refKey)), [snapshot.context.selected]);
  const archived = useMemo(() => new Set(snapshot.context.archivedTurnIds), [snapshot.context.archivedTurnIds]);
  const stale = useMemo(() => staleSummarySources(snapshot.turnSources, snapshot.context), [snapshot.turnSources, snapshot.context]);
  const viewTurnIds = useMemo(() => snapshot.turnSources.map(source => source.turnId), [snapshot.turnSources]);
  const nodes = useMemo(() => layerSummaries(snapshot.context.summaries, selected), [snapshot.context.summaries, selected]);
  const deletionRows = deletion ? summaryDeletionRows(nodes.filter(node => deletion.deletedIds.has(node.id)), viewTurnIds, selected, stale) : [];
  const levels = nodes.reduce((count, node) => Math.max(count, node.level), Math.max(1, operation?.level ?? 0));
  const repairJob = snapshot.context.jobs.find(job => job.mode === 'repair' && (job.status === 'running' || job.status === 'awaiting_review' || job.id === repairSession && ['failed', 'interrupted'].includes(job.status)));
  const latestJob = snapshot.context.jobs[0];
  // An open repair review already presents its job's error and recovery actions.
  const memoryHeading = useRef<HTMLHeadingElement>(null);
  const failedPreparation = latestJob?.error && latestJob.id !== repairJob?.id
    && latestJob.sourceRevision === snapshot.revision && planCurrent && !plan?.ready
    ? { id: 'preparation' as const, occurrence: latestJob.id } : null;
  const stoppedMessage = failedPreparation && !outcomes.has(failedPreparation) ? formatMessage(latestJob.errorMessage ?? latestJob.error) : '';
  function start(mode: Exclude<ContextJob['mode'], 'refresh'>) {
    if (mode !== 'repair' && !settings.validateRetry(() => setTab('settings'))) return;
    return run(async () => {
      const result = await api<{ jobId: string }>(`/chats/${snapshot.id}/context/prepare`, 'POST', { revision: snapshot.revision, requestId: newId(), mode, ...(autoRetry && mode !== 'repair' ? { retry: { maxRetries } } : {}) });
      if (mode === 'repair') setRepairSession(result.jobId);
      setTab('current');
    });
  }
  const prepared = latestJob?.sourceRevision === snapshot.revision && latestJob.status === 'succeeded' && latestJob.outcome ? latestJob : null;
  const selectionReport = prepared?.finalRefresh ?? prepared?.refresh;
  useWarnOnEditorLeave(leaveGuard, unsavedSettings || summaryDirty);

  return <ChatWorkspace chatTitle={snapshot.settings.title} returnToChat={returnToChat} sidebar={<>
      {sidebar}
      {searchOrigin === 'results' && <button type="button" className="quiet text-link memory-search-return" onClick={reopenSearch}>
        <Icon name="ArrowShortBack" />{t('search.back_to_results')}
      </button>}
    </>}>
    <section className="document-panel memory-panel chat-panel" aria-label={t("memory.memory")}>
      <h1 ref={memoryHeading} tabIndex={-1}>{t('app.inspect_memory')}</h1>
      <EditorTabs id="memory-view" className="tabs library-editor-tabs memory-tabs" label={t('app.inspect_memory')}
        tabs={memoryTabs} active={tab} select={setTab} />
      {repairJob && <Suspense fallback={<p role="status">{t("memory.opening_repair_review")}</p>}><RepairReview key={repairJob.id} snapshot={snapshot} job={repairJob} busy={busy} run={run} dismissed={() => setRepairSession('')} /></Suspense>}
      <div role="tabpanel" id="memory-view-current-panel" aria-labelledby="memory-view-current-tab" hidden={tab !== 'current'}>
        {searchOrigin === 'stale' && <InlineNotice message={t('search.open_failed')}>
          <button type="button" className="secondary" onClick={reopenSearch}>{t('search.title')}</button>
        </InlineNotice>}
        <RefusalReview snapshot={snapshot} locked={locked || Boolean(awaiting)} run={run} />
        <MemoryOverview comparedInput={comparedInput} snapshot={snapshot} library={library} measurement={measurement} stoppedMessage={stoppedMessage}
          pricingDisabled={locked || unsavedSettings || summaryDirty} editPricing={editPricing} openPins={openPins} openSettings={openSettings} />
        {failedPreparation && stoppedMessage && <InlineNotice key={latestJob.id} role="status"
          title={t('app.memory_preparation_stopped')} message={stoppedMessage}
          tone={latestJob.status === 'cancelled' ? 'neutral' : 'warning'}
          dismissButton={<NoticeDismiss onClick={event => {
            outcomes.acknowledge(failedPreparation);
            if (event.detail === 0) memoryHeading.current?.focus({ preventScroll: true });
          }} />} />}
        <div className="actions memory-actions">
          {reviewToken ? <button type="button" onClick={() => deletionHeading.current?.focus()}>{t('memory.review_changes')}</button>
            : active ? <button type="button" disabled={busy} onClick={() => void run(() => active.generationId
              ? api(`/generations/${active.generationId}/cancel`, 'POST', {})
              : api(`/context/jobs/${active.id}/cancel`, 'POST', {}))}>{t('memory.stop_preparation')}</button>
            : summariesEnabled && <>
              <button type="button" className={needsPreparation && !plan?.stale.length ? undefined : 'secondary'}
                disabled={locked || retrySettingsUnavailable || !planCurrent || !snapshot.context.preset || Boolean(plan?.stale.length) || Boolean(awaiting) || unsavedSettings}
                onClick={() => void start('prepare')}>{t('memory.prepare_chat')}</button>
              {Boolean(plan?.repairCount) && <button type="button" className={plan?.stale.length ? undefined : 'secondary'}
                disabled={locked || !planCurrent || !snapshot.context.preset || Boolean(awaiting) || unsavedSettings}
                onClick={() => void start('repair')}>{t('memory.repair_summaries')}</button>}
              <button type="button" className="quiet" aria-describedby={forecast && operation ? 'cache-step-help' : undefined}
                disabled={locked || retrySettingsUnavailable || !planCurrent || !plan?.next || Boolean(plan.blocked) || Boolean(awaiting) || unsavedSettings}
                onClick={() => void start('step')}>{t('memory.save_next_summary')}</button>
            </>}
          <SummaryFiles branchId={snapshot.id} revision={snapshot.revision} hasSelection={snapshot.context.selected.length > 0} disabled={busy}
            importLocked={locked || Boolean(awaiting) || summaryDirty} run={run} replaced={() => {
              setInspected(undefined); setDeletionTarget(null); setRepairSession('');
            }} />
        </div>
        {forecast && operation && !reviewToken && <p id="cache-step-help" className="small muted cache-step-help">{t('memory.cache_step_help')}</p>}
        {(unsavedSettings || retryFailure) && <button type="button" className="quiet text-link" onClick={() => {
          flushSync(() => setTab('settings'));
          if (retryFailure && revealSettingsFailure(settings.retryControls.current)) return;
          document.getElementById('memory-view-settings-tab')?.focus();
        }}>{t(retryFailure ? 'memory.settings_save_failed' : 'memory.settings_unsaved')}</button>}
        {summariesEnabled && prepared && <p role="status" data-testid="memory-prepare-result">
          {t(prepared.mode === 'step' ? 'interface.summary_step_saved' : 'interface.memory_prepared')}{' '}
          {t('memory.saved_run_counts', { count: prepared.generatedCount ?? 0, reused: prepared.reusedCount ?? 0 })}
          {selectionReport?.limitation && <> {formatMessage(selectionReport.limitationMessage ?? selectionReport.limitation)}</>}
        </p>}
        {latestJob?.mode === 'repair' && latestJob.status === 'succeeded' && latestJob.sourceRevision === snapshot.revision && <p role="status" data-testid="memory-repair-result">{t("memory.repair_complete_approved_unchanged_after_model_check", { value: latestJob.reviewedCount ?? 0, value2: latestJob.unchangedCount ?? 0, value3: latestJob.revalidatedCount ?? 0 })}</p>}
        <MemoryLayerPlot nodes={nodes} selected={selected} stale={stale} archived={archived} turnIds={viewTurnIds} operation={operation} reusable={currentPlan?.reusable}
            levels={levels} zoom={zoom} setZoom={setZoom} inspectedId={inspected?.id ?? null} deleting={deletion?.deletedIds} restoring={restoring}
            inspect={(node, marker) => {
              const open = () => timelineReader.open(marker, 'timeline');
              if (refKey(node) === inspectedKey) open();
              else inspectSummary(node, open);
            }} clear={() => inspectSummary(null)} summariesEnabled={summariesEnabled} />
        <SummaryDeletionReview model={deletionReview} rows={deletionRows} busy={busy} locked={locked} awaiting={Boolean(awaiting)}
          run={run} deleted={() => setInspected(undefined)} />
        <MemoryCoverage timelineReader={timelineReader} snapshot={snapshot} stale={stale} inspected={inspected} previewFirst={inspectedKey === undefined} inspect={inspectSummary}
          verbatimTurnIds={currentPlan?.verbatimTurnIds} renderSummary={node => <SummaryInspection
            initialSearch={searchOrigin === 'results' && inspected && initialSearch && refKey(initialSearch.hit) === refKey(node) ? initialSearch : null}
            reportDirty={setEditedSummary} snapshot={snapshot} node={node} historical={false} selected={selected} locked={locked}
            inspect={inspectSummary} saved={ref => setInspected(refKey(ref))} run={run}
            previewDelete={target => setDeletionTarget({ node: target, revision: snapshot.revision })} />} />
        {(snapshot.context.summaries.length > 0 || snapshot.context.jobs.length > 0) && <details className="restore-memory">
          <DisclosureSummary>{t('memory.clear_memory')}</DisclosureSummary>
          <button type="button" className="danger" disabled={locked || summaryDirty} onClick={() => confirmAction({
            title: t('memory.clear_memory_2'), message: t('memory.clear_all_memory_layers_and_preparation_records'),
            actionLabel: t('memory.clear_memory'), onConfirm: () => void run(async () => {
              await api(`/chats/${snapshot.id}/context/clear`, 'POST', { revision: snapshot.revision });
              setInspected(undefined);
            }),
          })}>{t('memory.clear_memory')}</button>
        </details>}
      </div>
      <div role="tabpanel" id="memory-view-history-panel" aria-labelledby="memory-view-history-tab" hidden={tab !== 'history'}>
        {tab === 'history' && <MemoryHistory snapshot={snapshot} refreshId={refreshId} inspectRequest={inspectRequest} />}
      </div>
      <div role="tabpanel" id="memory-view-settings-panel" aria-labelledby="memory-view-settings-tab" hidden={tab !== 'settings'}>
        <MemorySettings settings={settings} library={library} locked={locked} editPreset={editPreset} />
      </div>
    </section>
  </ChatWorkspace>;
}
