import { InlineNotice, NoticeDismiss, ReadFailure } from '../../ui/InlineNotice';
import { useBranchReads } from '../../workspace/sync/retained-reads';
import { useRetainedRead } from '../../workspace/sync/useRetainedRead';
import { useConfirmEditorLeave, useWarnOnEditorLeave, type useEditorLeaveGuard } from '../../ui/editors/EditorLeaveGuard';
import { flushSync } from 'react-dom';
import { ChatWorkspace } from '../../workspace/ChatWorkspace';
import { EditorTabs } from '../../ui/editors/EditorTabs';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { activeMemoryMode } from '../../../shared/memory-mode';
import { CacheInputLimit, cacheSetup, hasLimitDraft, MemoryModeField, memoryModeLabels } from '../../workspace/context/MemoryModeField';
import { CacheForecastPanel } from '../../workspace/context/CacheForecastPanel';
import { sortLibraryRecords } from '../library/library-sorting';
import type { MessageText } from '../../localization/localization';
import { formatMessage } from '../../localization/localization';
import { errorText, t, useLocale, locale } from '../../localization/localization';
import { newId } from '../../platform/uuid';
import { useConfirmation } from '../../ui/dialogs/Confirmation';
import { saveMemoryCleanupCopy, useMemoryCleanup } from '../../workspace/context/MemoryCleanupReview';
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MemorySnapshot } from '../../../shared/contracts';
import type { LibrarySnapshot } from '../../../shared/library';
import { refKey, type ContextInspection, type ContextJob, type PreparationDeletionPreview, type SummaryNode } from '../../../shared/context';
import type { StoryPreparation } from '../../../shared/transcript';
import { summaryDeletion } from '../../../core/context-delete';
import { staleSummarySources } from '../../../core/context';
import { api } from '../../platform/api';
import { Dropdown, NumberDraftContext, NumberInput, useNumberDraft } from '../../ui/controls/Controls';
import { Icon } from '../../ui/Icon';
import { BudgetBreakdown, EstimatedInput } from '../../workspace/context/PromptPeek';
import { SummaryInspection, type SummarySearchTarget } from './SummaryInspection';
import { MemoryLayerPlot, layerSummaries, summaryDeletionRows } from './MemoryLayerPlot';
import { MemoryCoverage } from './MemoryCoverage';
import { MemoryHistory } from './MemoryHistory';
import { RefusalReview } from './RefusalReview';
import { SummaryFiles } from './SummaryFiles';
import { defaultChatBehavior, type ChatBehaviorStatus } from '../../../shared/chat-behavior';
import type { SettingsAutosave } from '../../workspace/sync/settings-autosave';
import { WarningActions, WarningDetails } from '../../ui/dialogs/WarningDialog';
import type { OutcomeReceipts } from '../story/composer/ComposerNotices';
import { SettingsSaveStatus, useSettingsState } from '../../workspace/sync/useSettingsAutosave';
const RepairReview = lazy(() => import('./RepairReview').then(module => ({ default: module.RepairReview })));

const memoryTabs = [['current', 'memory.current'], ['history', 'memory.history'], ['settings', 'memory.preparation_settings']] as const;

// Keep each local choice until the saved value catches up or the owner reverts it.
function useMemorySetting<T>(saved: T) {
  const [override, setOverride] = useState<T>();
  if (override !== undefined && override === saved) setOverride(undefined);
  return [override === undefined ? saved : override, (value: T) => setOverride(value === saved ? undefined : value)] as const;
}

type Run = (action: () => Promise<unknown>) => Promise<boolean>;
export function Memory({ sidebar, returnToChat, initialSearch, reopenSearch, leaveGuard, refreshId, snapshot, library, busy, run, editPreset, editPricing, behavior, outcomes, hasConnection, openSettings, openPins, preparation, inspectRequest }: { sidebar: ReactNode; returnToChat: () => void; initialSearch: SummarySearchTarget | null; reopenSearch: () => void; leaveGuard: ReturnType<typeof useEditorLeaveGuard>; refreshId: number; snapshot: MemorySnapshot; library: LibrarySnapshot; busy: boolean; run: Run; editPreset: (id: string) => void; editPricing: (id: string) => void; openPins: () => void; outcomes: OutcomeReceipts; hasConnection: boolean; openSettings: () => void; behavior: SettingsAutosave<ChatBehaviorStatus['settings'], ChatBehaviorStatus>; preparation?: StoryPreparation; inspectRequest: (id: string) => void }) {
  useLocale();
  const confirmAction = useConfirmation(snapshot.id);
  const reviewMemoryCleanup = useMemoryCleanup(run, snapshot.id);
  const retryHelpId = useId();
  const retryControls = useRef<HTMLFieldSetElement>(null);
  const retrySettings = useSettingsState(behavior);
  const autoRetry = retrySettings.draft?.autoRetryMemory ?? true;
  const maxRetries = retrySettings.draft?.memoryMaxRetries ?? defaultChatBehavior.memoryMaxRetries;
  const retrySettingsUnavailable = !retrySettings.draft || retrySettings.saving || Boolean(retrySettings.error);
  const retained = useBranchReads();
  const planKey = JSON.stringify([snapshot.revision, snapshot.context.revision, snapshot.generating, refreshId]);
  const calculation = useRetainedRead(retained.plan, hasConnection ? planKey : null, signal =>
    api<ContextInspection>(`/chats/${snapshot.id}/context/plan`, 'GET', undefined, signal),
  { retain: snapshot.settings.memoryMode !== 'cache' }); // Cache reuse also depends on elapsed time.
  const plan = calculation.error ? undefined : calculation.value ?? calculation.previous;
  const planCurrent = Boolean(calculation.value && !calculation.error);
  const numberDraft = useNumberDraft();
  const [editedSummary, setEditedSummary] = useState<SummaryNode | null>(null);
  const summaryDirty = Boolean(editedSummary);
  const leaveSummary = useConfirmEditorLeave(snapshot.id, () => summaryDirty);
  const savedPresetId = snapshot.settings.contextPresetId;
  const savedMode = snapshot.settings.memoryMode ?? 'target';
  const [mode, setMode] = useMemorySetting(savedMode);
  const [presetId, setPresetId] = useMemorySetting(savedPresetId ?? '');
  const [target, setTarget] = useMemorySetting(snapshot.settings.targetInputTokens);
  const [cacheLimit, setCacheLimit] = useMemorySetting(snapshot.settings.cacheInputLimit ?? null);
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
  const [deletionTarget, setDeletionTarget] = useState<{ node: SummaryNode; revision: number } | null>(null);
  const reviewToken = preparation?.deletionReviewToken;
  const reviewJobId = reviewToken ? preparation?.id : undefined;
  const [reviewRead, setReviewRead] = useState<{ token: string; preview?: PreparationDeletionPreview; error?: MessageText }>();
  const [reviewRetry, setReviewRetry] = useState(0);
  useEffect(() => {
    if (!reviewToken || !reviewJobId) return;
    setTab('current');
    setDeletionTarget(null);
    const controller = new AbortController();
    api<PreparationDeletionPreview>(`/context/jobs/${reviewJobId}/deletion`, 'GET', undefined, controller.signal)
      .then(preview => { if (!controller.signal.aborted && preview.token === reviewToken) setReviewRead({ token: reviewToken, preview }); })
      .catch(error => { if (!controller.signal.aborted) setReviewRead({ token: reviewToken, error: errorText(error) }); });
    return () => controller.abort();
  }, [reviewToken, reviewJobId, reviewRetry]);
  const review = reviewRead?.token === reviewToken ? reviewRead?.preview : undefined;
  const reviewError = reviewRead?.token === reviewToken ? reviewRead?.error : undefined;
  const reviewCurrent = review && review.revision === snapshot.revision;
  const preparationDeletion = useMemo(() => {
    if (!reviewCurrent || !review) return null;
    const deletedIds = new Set(review.deletedIds);
    return { deletedIds, deleted: snapshot.context.summaries.filter(node => deletedIds.has(node.id)), restoredTurnIds: review.restoredTurnIds };
  }, [reviewCurrent, review, snapshot.context.summaries]);
  const deletionHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (deletionTarget || reviewCurrent) deletionHeading.current?.focus(); }, [deletionTarget, reviewCurrent, reviewToken]);
  const manualDeletion = useMemo(() => deletionTarget && deletionTarget.revision === snapshot.revision
    ? summaryDeletion(snapshot.context, deletionTarget.node) : null, [deletionTarget, snapshot.context, snapshot.revision]);
  const deletion = reviewToken ? preparationDeletion : manualDeletion;
  const restoring = new Set(deletion?.restoredTurnIds ?? []);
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
  const active = snapshot.context.jobs.find(job => job.status === 'running');
  const awaiting = snapshot.context.jobs.find(job => job.status === 'awaiting_review');
  const locked = busy || Boolean(active) || snapshot.generating;
  const selected = useMemo(() => new Set(snapshot.context.selected.map(refKey)), [snapshot.context.selected]);
  const archived = useMemo(() => new Set(snapshot.context.archivedTurnIds), [snapshot.context.archivedTurnIds]);
  const stale = useMemo(() => staleSummarySources(snapshot.turnSources, snapshot.context), [snapshot.turnSources, snapshot.context]);
  const viewTurnIds = useMemo(() => snapshot.turnSources.map(source => source.turnId), [snapshot.turnSources]);
  const nodes = useMemo(() => layerSummaries(snapshot.context.summaries, selected), [snapshot.context.summaries, selected]);
  const deletionRows = deletion ? summaryDeletionRows(nodes.filter(node => deletion.deletedIds.has(node.id)), viewTurnIds, selected, stale) : [];
  const currentPlan = planCurrent ? plan : null;
  const replay = currentPlan?.preparation;
  const blocked = plan?.blockedMessage ? formatMessage(plan.blockedMessage) : plan?.blocked;
  const replayBlocked = replay?.blockedMessage ? formatMessage(replay.blockedMessage) : replay?.blocked;
  const activeMode = activeMemoryMode(savedMode, summariesEnabled, Boolean(savedPresetId));
  const forecast = activeMode === 'cache' && !active && !snapshot.generating && !blocked && !replayBlocked
    ? currentPlan?.cacheForecast : undefined;
  const pricing = forecast && cacheSetup(library, snapshot.settings.connectionId, savedPresetId);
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
    if (mode !== 'repair') {
      if (retrySettingsUnavailable) return;
      const input = retryControls.current?.querySelector<HTMLInputElement>('input[required]');
      if (autoRetry && input && !input.validity.valid) {
        flushSync(() => setTab('settings'));
        input.reportValidity();
        return;
      }
    }
    return run(async () => {
      const result = await api<{ jobId: string }>(`/chats/${snapshot.id}/context/prepare`, 'POST', { revision: snapshot.revision, requestId: newId(), mode, ...(autoRetry && mode !== 'repair' ? { retry: { maxRetries } } : {}) });
      if (mode === 'repair') setRepairSession(result.jobId);
      setTab('current');
    });
  }
  const prepared = latestJob?.sourceRevision === snapshot.revision && latestJob.status === 'succeeded' && latestJob.outcome ? latestJob : null;
  const selectionReport = prepared?.finalRefresh ?? prepared?.refresh;
  const draftMode = activeMemoryMode(mode, summariesEnabled, Boolean(presetId));
  const unsavedSettings = hasLimitDraft(draftMode, numberDraft.values) || mode !== savedMode || presetId !== (savedPresetId ?? '')
    || target !== snapshot.settings.targetInputTokens || cacheLimit !== (snapshot.settings.cacheInputLimit ?? null);
  useWarnOnEditorLeave(leaveGuard, unsavedSettings || summaryDirty);
  function saveMemorySettings() {
    const { id, revision } = snapshot;
    const contextPresetId = presetId || null;
    const settings = { title: snapshot.settings.title, memoryMode: mode, targetInputTokens: target, cacheInputLimit: cacheLimit ?? undefined,
      connectionId: snapshot.settings.connectionId,
      promptId: snapshot.settings.promptId, characterId: snapshot.settings.characterId ?? null,
      personaId: snapshot.settings.personaId ?? null, contextPresetId };
    const commit = (memoryImpactToken?: string) => api(`/chats/${id}/selections`, 'PUT', { revision, settings, memoryImpactToken });
    if (contextPresetId !== (savedPresetId ?? null)) {
      void reviewMemoryCleanup({
        path: `/chats/${id}/settings/memory-impact`, body: { revision, contextPresetId },
        copy: saveMemoryCleanupCopy(), commit,
      });
    } else void run(() => commit());
  }
  return <ChatWorkspace chatTitle={snapshot.settings.title} returnToChat={returnToChat} sidebar={<>
      {sidebar}
      {searchOrigin === 'results' && <button type="button" className="quiet text-link memory-search-return" onClick={reopenSearch}>
        <Icon name="ArrowShortBack" />{t('search.back_to_results')}
      </button>}
    </>} actions={<button type="button" className="secondary" onClick={returnToChat} aria-label={t('app.return_to_chat')} title={t('app.return_to_chat')}>
      <Icon name="Close" /><span>{t('app.return_to_chat')}</span>
    </button>}>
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
        {plan ? <div className="budget memory-overview">
          <div className="memory-measurements">
            {status && status !== stoppedMessage && <p role="status" data-testid="memory-status">{status}</p>}
            <div className="memory-estimate">
              <EstimatedInput input={plan.inputTokens} limit={plan.effectiveLimit} kind={plan.limitKind ?? 'target'} memoryMode={activeMode} />
            </div>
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
                disabled={locked || unsavedSettings || summaryDirty} onClick={() => editPricing(item.id)}>
                <Icon name="EditOutline" />{t(item.id === pricing.story?.id ? 'memory.price_story' : 'memory.price_summaries', { name: item.name })}
              </button>)}
            </div>} />}
          {replayBlocked && !active && replayBlocked !== blocked && replayBlocked !== stoppedMessage && <p role="status">{replayBlocked}</p>}
          {plan.overflowEstimate && <BudgetBreakdown request={plan.overflowEstimate} />}
          {(plan.blockedMessage?.key === 'pins.required_budget' || Boolean(plan.overflowEstimate?.allocations.pinned)) && <button type="button" className="secondary" onClick={openPins}>{t('pins.title')}</button>}
        </div> : status && <p role="status" data-testid="memory-status">{status}</p>}
        {!hasConnection && <WarningActions><WarningDetails message={t('errors.select_a_roleplay_connection_to_measure_the_complete')}
          actions={close => <button type="button" className="secondary" onClick={() => { close(); openSettings(); }}>{t('app.chat_settings')}</button>} /></WarningActions>}
        {calculation.error && <ReadFailure message={calculation.error} retry={calculation.retry} />}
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
        {(unsavedSettings || retrySettings.error != null) && <button type="button" className="quiet text-link" onClick={() => {
          setTab('settings');
          document.getElementById('memory-view-settings-tab')?.focus();
        }}>{t(retrySettings.error ? 'memory.settings_save_failed' : 'memory.settings_unsaved')}</button>}
        {summariesEnabled && prepared && <p role="status" data-testid="memory-prepare-result">
          {t("memory.saved_summaries_reused_new_summaries_generated", { value: prepared.mode === 'step' ? t("interface.summary_step_saved") : t("interface.memory_prepared"), value2: prepared.reusedCount ?? 0, value3: prepared.generatedCount ?? 0 })}
          {selectionReport?.limitation && <> {formatMessage(selectionReport.limitationMessage ?? selectionReport.limitation)}</>}
        </p>}
        {latestJob?.mode === 'repair' && latestJob.status === 'succeeded' && latestJob.sourceRevision === snapshot.revision && <p role="status" data-testid="memory-repair-result">{t("memory.repair_complete_approved_unchanged_after_model_check", { value: latestJob.reviewedCount ?? 0, value2: latestJob.unchangedCount ?? 0, value3: latestJob.revalidatedCount ?? 0 })}</p>}
        <MemoryLayerPlot nodes={nodes} selected={selected} stale={stale} archived={archived} turnIds={viewTurnIds} operation={operation} reusable={currentPlan?.reusable}
            levels={levels} zoom={zoom} setZoom={setZoom} inspectedId={inspected?.id ?? null} deleting={deletion?.deletedIds} restoring={restoring} inspect={inspectSummary} clear={() => inspectSummary(null)} summariesEnabled={summariesEnabled} />
        {(deletionTarget || reviewToken) && <section className="summary-deletion" aria-label={t("memory.summary_deletion_preview")}>
          <h3 ref={deletionHeading} tabIndex={-1}>{t("memory.delete_summary_and_dependents")}</h3>
          {reviewToken && <p>{t('memory.preparation_deletion_description')}</p>}
          {deletion ? <>
            <p role="status">{t("memory.summaries_saved_versions_will_be_deleted_including", { size: deletion.deletedIds.size, length: deletion.deleted.length })}</p>
            {deletion.restoredTurnIds.length > 0 && <p>{t('memory_cleanup.restored', { count: deletion.restoredTurnIds.length })}</p>}
            {deletion.deleted.some(node => node.manual) && <p><strong>{t("memory.this_includes_manually_corrected_summaries")}</strong></p>}
            <p>{t("memory.all_versions_of_these_summaries_are_removed")}</p>
            {awaiting && <p role="status">{t("memory.close_the_repair_review_before_deleting_summaries")}</p>}
            <ul>{deletionRows.map(({ node, label }) => <li key={node.id}>{label}
              {reviewToken && node.manual && <p>{node.text}</p>}</li>)}</ul>
          </> : reviewError ? <ReadFailure message={reviewError} retry={() => { setReviewRead(undefined); setReviewRetry(value => value + 1); }} />
            : <p role="status">{t(reviewToken ? 'memory.loading_preparation_deletion' : 'memory.the_chat_or_view_changed_cancel_this')}</p>}
          <div className="actions">
            {deletion && (reviewJobId && review
              ? <button type="button" disabled={busy} onClick={() => void run(() => api(`/context/jobs/${reviewJobId}/deletion`, 'POST', { token: review.token }))}>{t('memory.delete_and_continue_preparation')}</button>
              : deletionTarget && <button type="button" disabled={locked || Boolean(awaiting)} onClick={() => void run(async () => {
                await api(`/chats/${snapshot.id}/context/summaries/${deletionTarget.node.id}`, 'DELETE', { revision: deletionTarget.revision, summaryRevision: deletionTarget.node.revision });
                setDeletionTarget(null); setInspected(undefined);
              })}>{t("memory.delete_summaries", { size: deletion.deletedIds.size })}</button>)}
            {reviewJobId && preparation ? <button type="button" className="quiet" disabled={busy} onClick={() => void run(() => api(preparation.generationId ? `/generations/${preparation.generationId}/cancel` : `/context/jobs/${reviewJobId}/cancel`, 'POST', {}))}>{t('memory.decline_preparation_deletion')}</button>
              : <button type="button" className="quiet" disabled={busy} onClick={() => setDeletionTarget(null)}>{t("memory.cancel_deletion")}</button>}
          </div>
        </section>}
        <MemoryCoverage snapshot={snapshot} stale={stale} inspected={inspected} previewFirst={inspectedKey === undefined} inspect={inspectSummary}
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
        <div className="memory-configuration">
          <form className="memory-selection" onSubmit={e => { e.preventDefault(); if (!locked && unsavedSettings) saveMemorySettings(); }}>
            <fieldset disabled={locked}>
              <legend className="sr-only">{t('memory.preparation_settings')}</legend>
              <p className="small muted">{t('memory.settings_scope')}</p>
              <div className="memory-settings-fields">
                <div className="memory-preset-row">
                  <label>
                    <span>{t("libraries.context_preset")}</span>
                    <Dropdown aria-label={t("libraries.context_preset")} value={presetId} onChange={setPresetId} options={[
                      { value: '', label: t("memory.no_context_preset") },
                      ...sortLibraryRecords(library.contexts, 'contexts', library.dates).map(item => ({ value: item.id, label: item.name })),
                    ]} />
                  </label>
                  {snapshot.context.preset && savedPresetId && summariesEnabled &&
                    <button type="button" className="quiet text-link memory-edit-preset" disabled={unsavedSettings} onClick={() => editPreset(savedPresetId)}>
                      <Icon name="EditOutline" />{t("memory.edit_context_preset")}
                    </button>}
                </div>
                <MemoryModeField mode={mode} onChange={setMode} summariesEnabled={summariesEnabled} hasPreset={Boolean(presetId)} />
                <NumberDraftContext.Provider value={numberDraft}>
                  {draftMode === 'cache' && <CacheInputLimit value={cacheLimit ?? undefined} target={target}
                    setup={cacheSetup(library, snapshot.settings.connectionId, presetId)} onChange={value => setCacheLimit(value ?? null)} />}
                  {draftMode === 'target' && <label className="memory-number-field">
                    <span>{t("app.input_target")}</span>
                    <NumberInput draftField="targetInputTokens" required value={target} onChange={setTarget} />
                  </label>}
                </NumberDraftContext.Provider>
                <button type="submit" className="secondary memory-save-settings" disabled={!unsavedSettings}>{t("editor_actions.save")}</button>
              </div>
            </fieldset>
          </form>
          {summariesEnabled && <div className="memory-retry-section">
            <fieldset ref={retryControls} disabled={locked || !retrySettings.draft}>
              <legend>{t("memory.preparation_retries")}</legend>
              <div className="summary-retry-controls">
                <small className="muted">{t('memory.retry_scope')}</small>
                <SettingsSaveStatus saving={retrySettings.saving} error={retrySettings.error} retry={behavior.retry} />
                <label className="checkbox">
                  <input type="checkbox" checked={autoRetry} onChange={event => behavior.update({ autoRetryMemory: event.target.checked })} />
                  <span>{t("memory.auto_retry_failed_or_refused_requests")}</span>
                </label>
                {autoRetry && <>
                  <label className="memory-number-field">
                    <span>{t("memory.maximum_retries")}</span>
                    <NumberInput required min={0} max={Number.MAX_SAFE_INTEGER} aria-describedby={retryHelpId} value={maxRetries}
                      onChange={value => { if (Number.isSafeInteger(value) && value >= 0) behavior.update({ memoryMaxRetries: value }); }} />
                  </label>
                  <small id={retryHelpId} className="muted">{t("memory.retries_after_the_initial_attempt_per_request", {
                    defaultRetries: defaultChatBehavior.memoryMaxRetries,
                  })}</small>
                </>}
              </div>
            </fieldset>
          </div>}
        </div>
      </div>
    </section>
  </ChatWorkspace>;
}
