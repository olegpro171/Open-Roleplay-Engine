import { InlineNotice, NoticeDismiss, ReadFailure } from './InlineNotice';
import { useBranchReads } from './retained-reads';
import { useRetainedRead } from './useRetainedRead';
import { useConfirmEditorLeave, useWarnOnEditorLeave, type useEditorLeaveGuard } from './EditorLeaveGuard';
import { RangeSlider } from './RangeSlider';
import { DisclosureSummary } from './DisclosureSummary';
import { usesMaximumCompression } from '../shared/memory-mode';
import { MemoryModeField } from './MemoryModeField';
import { stateLabel } from './localization-labels';
import { sortLibraryRecords } from './library-sorting';
import type { MessageText } from './localization';
import { formatMessage } from './localization';
import { errorText, t, useLocale, locale } from './localization';
import { newId } from './uuid';
import { useConfirmation } from './Confirmation';
import { saveMemoryCleanupCopy, useMemoryCleanup } from './MemoryCleanupReview';
import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { MemorySnapshot } from '../shared/contracts';
import type { LibrarySnapshot } from '../shared/library';
import { refKey, type ContextInspection, type ContextHistory, type ContextJob, type PreparationDeletionPreview, type SummaryNode } from '../shared/context';
import type { StoryPreparation } from '../shared/transcript';
import { summaryDeletion } from '../core/context-delete';
import { staleSummarySources } from '../core/context';
import { api } from './api';
import { Dropdown, NumberDraftContext, NumberInput, useNumberDraft } from './Controls';
import { Icon } from './Icon';
import { BudgetBreakdown, EstimatedInput } from './PromptPeek';
import { SummaryInspection, type SummarySearchTarget } from './SummaryInspection';
import { MemoryTimeline } from './MemoryTimeline';
import { RefusalReview } from './RefusalReview';
import { inspectorKey } from '../shared/request-history';
import { SummaryFiles } from './SummaryFiles';
import { defaultChatBehavior, type ChatBehaviorStatus } from '../shared/chat-behavior';
import type { SettingsAutosave } from './settings-autosave';
import { FloatingWarningActions, WarningDetails } from './WarningDialog';
import type { OutcomeReceipts } from './ComposerNotices';
import { SettingsSaveStatus, useSettingsState } from './useSettingsAutosave';
const RepairReview = lazy(() => import('./RepairReview').then(module => ({ default: module.RepairReview })));

// Older custom language packs included the decorative bullet in these labels.
function legendText(value: string): string {
  return value.replace(/^●\s*/u, '');
}

// Keep each local choice until the saved value catches up or the owner reverts it.
function useMemorySetting<T>(saved: T) {
  const [override, setOverride] = useState<T>();
  if (override !== undefined && override === saved) setOverride(undefined);
  return [override ?? saved, (value: T) => setOverride(value === saved ? undefined : value)] as const;
}

type Run = (action: () => Promise<unknown>) => Promise<boolean>;
export function Memory({ initialSearch, reopenSearch, leaveGuard, refreshId, snapshot, library, busy, run, editPreset, behavior, outcomes, hasConnection, openSettings, openPins, preparation, inspectRequest }: { initialSearch: SummarySearchTarget | null; reopenSearch: () => void; leaveGuard: ReturnType<typeof useEditorLeaveGuard>; refreshId: number; snapshot: MemorySnapshot; library: LibrarySnapshot; busy: boolean; run: Run; editPreset: (id: string) => void; openPins: () => void; outcomes: OutcomeReceipts; hasConnection: boolean; openSettings: () => void; behavior: SettingsAutosave<ChatBehaviorStatus['settings'], ChatBehaviorStatus>; preparation?: StoryPreparation; inspectRequest: (id: string) => void }) {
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
    api<ContextInspection>(`/chats/${snapshot.id}/context/plan`, 'GET', undefined, signal));
  const plan = calculation.value ?? calculation.previous;
  const planCurrent = Boolean(calculation.value && !calculation.error);
  const numberDraft = useNumberDraft();
  const [summaryDirty, setSummaryDirty] = useState(false);
  const leaveSummary = useConfirmEditorLeave(snapshot.id, () => summaryDirty);
  const savedPresetId = snapshot.settings.contextPresetId;
  const savedMode = snapshot.settings.memoryMode ?? 'target';
  const [mode, setMode] = useMemorySetting(savedMode);
  const [presetId, setPresetId] = useMemorySetting(savedPresetId ?? '');
  const [target, setTarget] = useMemorySetting(snapshot.settings.targetInputTokens);
  const [historyId, setHistoryId] = useState('');
  const [selectedStep, setSelectedStep] = useState<{ key: string; step: number } | null>(null);
  const [repairSession, setRepairSession] = useState('');
  const [zoom, setZoom] = useState(false);
  const [inspectedKey, setInspected] = useState<string | null>(() => {
    if (!initialSearch || initialSearch.branchRevision !== snapshot.revision) return null;
    const hit = initialSearch.hit;
    const node = snapshot.context.summaries.find(node => node.id === hit.id && node.revision === hit.revision);
    return node?.approved && node.text.slice(hit.start, hit.end) === hit.match ? refKey(node) : null;
  });
  const inspected = inspectedKey ? snapshot.context.summaries.find(node => refKey(node) === inspectedKey) : undefined;
  const [searchOrigin, setSearchOrigin] = useState(initialSearch ? (inspectedKey ? 'results' : 'stale') : null);
  const [deletionTarget, setDeletionTarget] = useState<{ node: SummaryNode; revision: number } | null>(null);
  const reviewToken = preparation?.deletionReviewToken;
  const reviewJobId = reviewToken ? preparation?.id : undefined;
  const [reviewRead, setReviewRead] = useState<{ token: string; preview?: PreparationDeletionPreview; error?: MessageText }>();
  const [reviewRetry, setReviewRetry] = useState(0);
  useEffect(() => {
    if (!reviewToken || !reviewJobId) return;
    setHistoryId('');
    setDeletionTarget(null);
    const controller = new AbortController();
    api<PreparationDeletionPreview>(`/context/jobs/${reviewJobId}/deletion`, 'GET', undefined, controller.signal)
      .then(preview => { if (!controller.signal.aborted && preview.token === reviewToken) setReviewRead({ token: reviewToken, preview }); })
      .catch(error => { if (!controller.signal.aborted) setReviewRead({ token: reviewToken, error: errorText(error) }); });
    return () => controller.abort();
  }, [reviewToken, reviewJobId, reviewRetry]);
  const review = reviewRead?.token === reviewToken ? reviewRead?.preview : undefined;
  const reviewError = reviewRead?.token === reviewToken ? reviewRead?.error : undefined;
  const reviewCurrent = review && review.revision === snapshot.revision && !historyId;
  const preparationDeletion = useMemo(() => {
    if (!reviewCurrent || !review) return null;
    const deletedIds = new Set(review.deletedIds);
    return { deletedIds, deleted: snapshot.context.summaries.filter(node => deletedIds.has(node.id)), restoredTurnIds: review.restoredTurnIds };
  }, [reviewCurrent, review, snapshot.context.summaries]);
  const deletionHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (deletionTarget || reviewCurrent) deletionHeading.current?.focus(); }, [deletionTarget, reviewCurrent, reviewToken]);
  const manualDeletion = useMemo(() => deletionTarget && deletionTarget.revision === snapshot.revision && !historyId
    ? summaryDeletion(snapshot.context, deletionTarget.node) : null, [deletionTarget, snapshot.context, snapshot.revision, historyId]);
  const deletion = reviewToken ? preparationDeletion : manualDeletion;
  const restoring = new Set(deletion?.restoredTurnIds ?? []);
  const inspectSummary = (node: SummaryNode | null) => {
    if ((node ? refKey(node) : null) === inspectedKey) return;
    leaveSummary(() => {
      if (searchOrigin === 'stale') setSearchOrigin('results');
      setInspected(node ? refKey(node) : null);
      setDeletionTarget(null);
    });
  };
  const summariesEnabled = snapshot.summariesEnabled;
  const active = snapshot.context.jobs.find(job => job.status === 'running');
  const awaiting = snapshot.context.jobs.find(job => job.status === 'awaiting_review');
  const locked = busy || Boolean(active) || snapshot.generating;
  const historyJob = snapshot.context.jobs.find(job => job.id === historyId);
  const finished = historyJob && historyJob.status !== 'running' && historyJob.status !== 'awaiting_review';
  const frameKey = historyJob ? JSON.stringify([historyId, historyJob.updatedAt, historyJob.status, snapshot.context.revision, finished ? null : refreshId]) : null;
  const frames = useRetainedRead(retained.frames, frameKey, signal =>
    api<ContextHistory>(`/chats/${snapshot.id}/context/jobs/${historyId}/frames`, 'GET', undefined, signal), { retain: Boolean(finished) });
  const details = frames.value;
  const refreshFrame = details?.job.refresh;
  const finalRefresh = details?.job.finalRefresh;
  const historyFrames = details ? [
    ...(refreshFrame ? [{ before: refreshFrame.before, after: refreshFrame.after, operation: null, createdAt: details.job.createdAt }] : []),
    ...details.steps,
    ...(finalRefresh ? [{ before: finalRefresh.before, after: finalRefresh.after, operation: null, createdAt: details.job.updatedAt }] : []),
  ] : [];
  const frameCount = historyFrames.length;
  const frame = selectedStep && selectedStep.key === frameKey ? Math.min(selectedStep.step, frameCount) : frameCount;
  const selectedFrame = historyFrames[Math.max(0, frame - 1)];
  const reverseSteps = details?.steps.slice().reverse();
  const lastRequest = reverseSteps?.find(step => step.requestAvailable);
  const inspectedRequest = frame > 0 && selectedFrame && 'requestAvailable' in selectedFrame && selectedFrame.requestAvailable ? selectedFrame : lastRequest;
  const inputBefore = refreshFrame?.inputBefore ?? details?.steps[0]?.inputBefore ?? finalRefresh?.inputBefore;
  const inputAfter = details?.job.outcome?.inputTokens ?? finalRefresh?.inputAfter ??
    reverseSteps?.find(step => step.inputAfter !== null)?.inputAfter ?? refreshFrame?.inputAfter;
  const view = historyId && selectedFrame ? frame === 0 ? selectedFrame.before : selectedFrame.after ?? selectedFrame.before : snapshot.context;
  const selected = new Set(view.selected.map(refKey)), archived = new Set(view.archivedTurnIds), stale = staleSummarySources(snapshot.turnSources, snapshot.context);
  const viewTurnIds = historyId && details ? details.job.historyTurnIds : snapshot.turnSources.map(source => source.turnId);
  const viewTime = selectedFrame?.createdAt ?? details?.job.updatedAt;
  const allNodes = snapshot.context.summaries.filter(node => node.approved && (!historyId || node.createdAt <= (viewTime ?? '')) || selected.has(refKey(node)));
  const latest = new Map<string, SummaryNode>();
  for (const node of allNodes) if (!latest.has(node.id) || selected.has(refKey(node)) || !selected.has(refKey(latest.get(node.id)!)) && node.revision > latest.get(node.id)!.revision) latest.set(node.id, node);
  const nodes = [...latest.values()];
  const viewPositions = new Map(viewTurnIds.map((id, index) => [id, index + 1]));
  const summaryOptions = nodes.map(node => {
    const surviving = node.turns.flatMap(source => {
      const position = viewPositions.get(source.turnId);
      return position === undefined ? [] : [position];
    });
    const range = surviving.length ? t("memory.turns", { value: surviving[0], value2: surviving.at(-1) ?? '' }) : t("memory.deleted_coverage");
    return { value: node.id, label: t("memory.l", { level: node.level, range: range, value: selected.has(refKey(node)) ? t("interface.selected") : t("labels.state.retained"), value2: stale.has(refKey(node)) ? t("memory_timeline.stale") : t("memory_timeline.fresh"), value3: node.manual ? t("interface.manually_corrected_2") : '', id: node.id }) };
  });
  const currentPlan = planCurrent ? plan : null;
  const replay = currentPlan?.preparation;
  const blocked = plan?.blockedMessage ? formatMessage(plan.blockedMessage) : plan?.blocked;
  const replayBlocked = replay?.blockedMessage ? formatMessage(replay.blockedMessage) : replay?.blocked;
  const maximum = usesMaximumCompression(savedMode, summariesEnabled, Boolean(savedPresetId));
  function memoryStatus() {
    if (summariesEnabled && active) return t('memory.preparing_memory_steps_started_preparation_continues_if', { stepCount: active.stepCount });
    if (blocked) return blocked;
    if (!summariesEnabled) return t('memory.summaries_are_disabled');
    if (!maximum) return plan?.ready ? t('memory.ready_the_current_assembled_input_fits_the') : '';
    if (!currentPlan || replayBlocked) return '';
    const next = currentPlan.next ?? replay?.next;
    if (next) {
      const position = (id: string | undefined) => snapshot.turnSources.findIndex(source => source.turnId === id) + 1;
      return t(next.level === 1 ? 'memory.batch_available' : 'memory.promotion_available', {
        first: position(next.turnIds[0]), last: position(next.turnIds.at(-1)),
      });
    }
    if (replay?.selectionChanged) return t('memory.saved_ready');
    return currentPlan.ready ? t('memory.compacted', { turns: currentPlan.verbatimTurnIds.length }) : '';
  }
  const status = memoryStatus();
  const operation = !historyId ? currentPlan?.next : frame === 0 || !selectedFrame?.after ? selectedFrame?.operation : null;
  const reusable = !historyId ? currentPlan?.reusable
    : selectedFrame && 'reused' in selectedFrame && selectedFrame.reused ? selectedFrame.result : null;
  const levels = Math.max(2, ...nodes.map(node => node.level), operation?.level ?? 0);
  const repairJob = snapshot.context.jobs.find(job => job.mode === 'repair' && (job.status === 'running' || job.status === 'awaiting_review' || job.id === repairSession && ['failed', 'interrupted'].includes(job.status)));
  const latestJob = snapshot.context.jobs[0];
  // An open repair review already presents its job's error and recovery actions.
  const memoryHeading = useRef<HTMLHeadingElement>(null);
  const failedPreparation = latestJob?.error && latestJob.id !== repairJob?.id
    && latestJob.sourceRevision === snapshot.revision && planCurrent && !plan?.ready
    ? { id: 'preparation' as const, occurrence: latestJob.id } : null;
  const stoppedMessage = failedPreparation && !outcomes.has(failedPreparation) ? formatMessage(latestJob.errorMessage ?? latestJob.error) : '';
  const start = (mode: Exclude<ContextJob['mode'], 'refresh'>) => run(async () => {
    if (mode !== 'repair' && (!retrySettings.draft || retrySettings.saving || retrySettings.error || autoRetry && !retryControls.current?.querySelector<HTMLInputElement>('input[required]')?.reportValidity())) return;
    const result = await api<{ jobId: string }>(`/chats/${snapshot.id}/context/prepare`, 'POST', { revision: snapshot.revision, requestId: newId(), mode, ...(autoRetry && mode !== 'repair' ? { retry: { maxRetries } } : {}) });
    if (mode === 'repair') setRepairSession(result.jobId);
    setHistoryId(''); setInspected(null);
  });
  const prepared = latestJob?.sourceRevision === snapshot.revision && latestJob.status === 'succeeded' && latestJob.outcome ? latestJob : null;
  const selectionReport = prepared?.finalRefresh ?? prepared?.refresh;
  const draftMaximum = usesMaximumCompression(mode, summariesEnabled, Boolean(presetId));
  const unsavedSettings = (!draftMaximum && numberDraft.dirty) || mode !== savedMode || presetId !== (savedPresetId ?? '') || target !== snapshot.settings.targetInputTokens;
  useWarnOnEditorLeave(leaveGuard, unsavedSettings || summaryDirty);
  function saveMemorySettings() {
    const { id, revision } = snapshot;
    const contextPresetId = presetId || null;
    const settings = { title: snapshot.settings.title, memoryMode: mode, targetInputTokens: target, connectionId: snapshot.settings.connectionId,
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
  return <section className="document-panel memory-panel chat-panel" aria-label={t("memory.memory")}>
    <h1 ref={memoryHeading} tabIndex={-1}>{t("memory.memory")}</h1>
    {searchOrigin === 'stale' && <InlineNotice message={t('search.open_failed')}>
      <button type="button" className="secondary" onClick={reopenSearch}>{t('search.title')}</button>
    </InlineNotice>}
    <RefusalReview snapshot={snapshot} locked={locked || Boolean(awaiting)} run={run} />
    {plan ? <div className="budget memory-overview">
      <div className="memory-measurements">
        <div className="memory-estimate">
          <EstimatedInput input={plan.inputTokens} limit={plan.effectiveLimit} kind={plan.limitKind ?? 'target'} />
        </div>
        <dl className="memory-counts">
          <div><dt>{t("memory.verbatim_count")}</dt><dd>{plan.verbatimTurnIds.length.toLocaleString(locale())}</dd></div>
          {summariesEnabled && <>
            <div><dt>{t("memory.active_count")}</dt><dd>{snapshot.context.selected.length.toLocaleString(locale())}</dd></div>
            <div><dt>{t("memory.archived_count")}</dt><dd>{snapshot.context.archivedTurnIds.length.toLocaleString(locale())}</dd></div>
          </>}
        </dl>
      </div>
      {status && status !== stoppedMessage && <p role="status" data-testid="memory-status">{status}</p>}
      {replayBlocked && !active && replayBlocked !== blocked && replayBlocked !== stoppedMessage && <p role="status">{replayBlocked}</p>}
      {plan.overflowEstimate && <BudgetBreakdown request={plan.overflowEstimate} />}
      {(plan.blockedMessage?.key === 'pins.required_budget' || Boolean(plan.overflowEstimate?.allocations.pinned)) && <button type="button" className="secondary" onClick={openPins}>{t('pins.title')}</button>}
    </div> : status && <p role="status" data-testid="memory-status">{status}</p>}
    {!hasConnection && <FloatingWarningActions><WarningDetails message={t('errors.select_a_roleplay_connection_to_measure_the_complete')}
      actions={close => <button type="button" className="secondary" onClick={() => { close(); openSettings(); }}>{t('app.chat_settings')}</button>} /></FloatingWarningActions>}
    {calculation.error && <ReadFailure message={calculation.error} retry={calculation.retry} />}
    {failedPreparation && stoppedMessage && <InlineNotice key={latestJob.id} role="status"
      title={t('app.memory_preparation_stopped')} message={stoppedMessage}
      tone={latestJob.status === 'cancelled' ? 'neutral' : 'warning'}
      dismissButton={<NoticeDismiss onClick={event => {
        outcomes.acknowledge(failedPreparation);
        if (event.detail === 0) memoryHeading.current?.focus({ preventScroll: true });
      }} />} />}
    <div className="actions memory-actions">
      <button disabled={!summariesEnabled || locked || retrySettingsUnavailable || !planCurrent || !snapshot.context.preset || !plan || Boolean(plan.stale.length) || Boolean(awaiting) || unsavedSettings} onClick={() => void start('prepare')}>{t("memory.prepare_chat")}</button>
      <button className="secondary" disabled={!summariesEnabled || locked || retrySettingsUnavailable || !planCurrent || !plan?.next || Boolean(plan.blocked) || Boolean(awaiting) || unsavedSettings} onClick={() => void start('step')}>{t("memory.save_next_summary")}</button>
      <div className="memory-repair-actions">
        <button className="secondary" disabled={!summariesEnabled || locked || !planCurrent || !snapshot.context.preset || !plan?.repairCount || Boolean(awaiting)} onClick={() => void start('repair')}>{t("memory.repair_summaries")}</button>
        <SummaryFiles branchId={snapshot.id} revision={snapshot.revision} hasSelection={snapshot.context.selected.length > 0} disabled={busy}
          importLocked={locked || Boolean(awaiting)} run={run} replaced={() => {
            setHistoryId(''); setInspected(null); setDeletionTarget(null); setRepairSession('');
          }} />
      </div>
      {active && !reviewToken && <button className="secondary" disabled={busy} onClick={() => void run(() => active.generationId ? api(`/generations/${active.generationId}/cancel`, 'POST', {}) : api(`/context/jobs/${active.id}/cancel`, 'POST', {}))}>{t("memory.stop_preparation")}</button>}
    </div>
    {summariesEnabled && prepared && <p role="status" data-testid="memory-prepare-result">
      {t("memory.saved_summaries_reused_new_summaries_generated", { value: prepared.mode === 'step' ? t("interface.summary_step_saved") : t("interface.memory_prepared"), value2: prepared.reusedCount ?? 0, value3: prepared.generatedCount ?? 0 })}
      {selectionReport?.limitation && <> {formatMessage(selectionReport.limitationMessage ?? selectionReport.limitation)}</>}
    </p>}
    {latestJob?.mode === 'repair' && latestJob.status === 'succeeded' && latestJob.sourceRevision === snapshot.revision && <p role="status" data-testid="memory-repair-result">{t("memory.repair_complete_approved_unchanged_after_model_check", { value: latestJob.reviewedCount ?? 0, value2: latestJob.unchangedCount ?? 0, value3: latestJob.revalidatedCount ?? 0 })}</p>}
    {repairJob && <Suspense fallback={<p role="status">{t("memory.opening_repair_review")}</p>}><RepairReview key={repairJob.id} snapshot={snapshot} job={repairJob} busy={busy} run={run} dismissed={() => setRepairSession('')} /></Suspense>}
    <section className="memory-chart">
      <div className="memory-chart-heading">
        <h2>{t("memory.summary_layers")}</h2>
        <label className="checkbox"><input type="checkbox" checked={zoom} onChange={e => setZoom(e.target.checked)} />{t("memory.zoom_timeline")}</label>
      </div>
      <label>{t("memory.saved_preparation")}<Dropdown aria-label={t("memory.saved_preparation")} disabled={Boolean(reviewToken)} value={historyId} onChange={id => leaveSummary(() => { setHistoryId(id); setSelectedStep(null); setInspected(null); })} options={[{ value: '', label: t("memory.current_committed_selection") }, ...snapshot.context.jobs.map(job => ({ value: job.id, label: `${new Date(job.createdAt).toLocaleString(locale())}, ${stateLabel(job.mode)}, ${stateLabel(job.status)}` }))]} /></label>
      {frames.error && <ReadFailure message={frames.error} retry={frames.retry} />}
      {details && frameKey && <label className="snapshot-slider">{t("memory.saved_step", { frame: frame, frameCount: frameCount })}<RangeSlider aria-label={t("memory.saved_preparation_step")} min={0} max={frameCount} value={frame} onChange={e => { const next = Number(e.target.value); leaveSummary(() => { setSelectedStep({ key: frameKey, step: next }); setInspected(null); }); }} /><small>{t("memory.history_inspection_only_current_chat_memory_is")}</small></label>}
      <div className="memory-plot">
        <MemoryTimeline nodes={nodes} selected={selected} stale={stale} archived={archived} turnIds={viewTurnIds} operation={operation} reusable={reusable} levels={levels} zoom={zoom} inspectedId={inspected?.id ?? null} deleting={deletion?.deletedIds} restoring={restoring} inspect={inspectSummary} />
        <div className="memory-legend">
          <span className="active"><i className="memory-legend-swatch" aria-hidden="true" />{summariesEnabled || historyId ? t("memory.active_in_input") : t("memory.saved_selection_disabled")}</span>
          <span className="preparing"><i className="memory-legend-swatch" aria-hidden="true" />{legendText(t("memory.next_batch"))}</span>
          <span className="retained"><i className="memory-legend-swatch" aria-hidden="true" />{legendText(t("memory.retained_alternatives"))}</span>
          <span className="stale"><i className="memory-legend-swatch" aria-hidden="true" />{legendText(t("memory.out_of_date"))}</span>
          <span className="manual"><i className="memory-legend-swatch" aria-hidden="true" />{legendText(t("memory.manually_edited"))}</span>
        </div>
      </div>
      {(deletionTarget || reviewToken) && <section className="summary-deletion" aria-label={t("memory.summary_deletion_preview")}>
        <h3 ref={deletionHeading} tabIndex={-1}>{t("memory.delete_summary_and_dependents")}</h3>
        {reviewToken && <p>{t('memory.preparation_deletion_description')}</p>}
        {deletion ? <>
          <p role="status">{t("memory.summaries_saved_versions_will_be_deleted_including", { size: deletion.deletedIds.size, length: deletion.deleted.length })}</p>
          {deletion.restoredTurnIds.length > 0 && <p>{t('memory_cleanup.restored', { count: deletion.restoredTurnIds.length })}</p>}
          {deletion.deleted.some(node => node.manual) && <p><strong>{t("memory.this_includes_manually_corrected_summaries")}</strong></p>}
          <p>{t("memory.all_versions_of_these_summaries_are_removed")}</p>
          {awaiting && <p role="status">{t("memory.close_the_repair_review_before_deleting_summaries")}</p>}
          <ul>{nodes.filter(node => deletion.deletedIds.has(node.id)).map(node => <li key={node.id}>{summaryOptions.find(option => option.value === node.id)?.label}
            {reviewToken && node.manual && <p>{node.text}</p>}</li>)}</ul>
        </> : reviewError ? <ReadFailure message={reviewError} retry={() => { setReviewRead(undefined); setReviewRetry(value => value + 1); }} />
          : <p role="status">{t(reviewToken ? 'memory.loading_preparation_deletion' : 'memory.the_chat_or_view_changed_cancel_this')}</p>}
        <div className="actions">
          {deletion && (reviewJobId && review
            ? <button type="button" disabled={busy} onClick={() => void run(() => api(`/context/jobs/${reviewJobId}/deletion`, 'POST', { token: review.token }))}>{t('memory.delete_and_continue_preparation')}</button>
            : deletionTarget && <button type="button" disabled={locked || Boolean(awaiting)} onClick={() => void run(async () => {
              await api(`/chats/${snapshot.id}/context/summaries/${deletionTarget.node.id}`, 'DELETE', { revision: deletionTarget.revision, summaryRevision: deletionTarget.node.revision });
              setDeletionTarget(null); setInspected(null);
            })}>{t("memory.delete_summaries", { size: deletion.deletedIds.size })}</button>)}
          {reviewJobId && preparation ? <button type="button" className="quiet" disabled={busy} onClick={() => void run(() => api(preparation.generationId ? `/generations/${preparation.generationId}/cancel` : `/context/jobs/${reviewJobId}/cancel`, 'POST', {}))}>{t('memory.decline_preparation_deletion')}</button>
            : <button type="button" className="quiet" disabled={busy} onClick={() => setDeletionTarget(null)}>{t("memory.cancel_deletion")}</button>}
        </div>
      </section>}
    </section>
    {nodes.length > 0 && <label>{t("memory.inspect_saved_summary")}<Dropdown aria-label={t("memory.inspect_saved_summary")} value={inspected?.id ?? ''} onChange={id => inspectSummary(nodes.find(node => node.id === id) ?? null)} options={[{ value: '', label: t("memory.choose_an_identity_and_range") }, ...summaryOptions]} /></label>}
    {searchOrigin === 'results' && <button type="button" className="quiet text-link" onClick={reopenSearch}>
      <Icon name="ArrowShortBack" />{t('search.back_to_results')}
    </button>}
    {inspected && <SummaryInspection initialSearch={initialSearch} reportDirty={setSummaryDirty} snapshot={snapshot} node={inspected} historical={Boolean(historyId)} selected={selected} locked={locked} inspect={inspectSummary} saved={() => setInspected(null)} run={run} previewDelete={node => setDeletionTarget({ node, revision: snapshot.revision })} />}
    {details && <section className="settings-section" aria-label={t('memory.saved_run_summary')}>
      <h2>{t('memory.saved_run_summary')}</h2>
      <p className="small muted">{t('memory.saved_run_counts', {
        generated: details.job.generatedCount ?? details.steps.filter(step => step.requestAvailable && step.result).length,
        reused: details.job.reusedCount ?? details.steps.filter(step => step.reused).length,
      })}</p>
      {inputBefore !== undefined && inputAfter != null && <p className="small muted">{t('memory.saved_run_input', {
        before: inputBefore.toLocaleString(locale()), after: inputAfter.toLocaleString(locale()),
      })}</p>}
      {details.job.error && <p className="small muted">{t('memory.saved_outcome', { error: formatMessage(details.job.errorMessage ?? details.job.error) })}</p>}
      {inspectedRequest && <button className="secondary" type="button" onClick={() => inspectRequest(inspectorKey('memory', inspectedRequest.id))}>
        {t('memory.open_in_request_inspector')}
      </button>}
    </section>}
    <div className="memory-configuration">
      <form className="memory-selection" onSubmit={e => { e.preventDefault(); if (!locked && unsavedSettings) saveMemorySettings(); }}>
        <fieldset disabled={locked}>
          <legend>{t("memory.preparation_settings")}</legend>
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
            {!draftMaximum && <label className="memory-number-field">
              <span>{t("app.input_target")}</span>
              <NumberDraftContext.Provider value={numberDraft}>
                <NumberInput draftField="target" required value={target} onChange={setTarget} />
              </NumberDraftContext.Provider>
            </label>}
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
    {snapshot.context.summaries.length > 0 || snapshot.context.jobs.length > 0 ? <details className="restore-memory"><DisclosureSummary>{t("memory.clear_memory")}</DisclosureSummary><button className="danger" disabled={locked} onClick={() => { confirmAction({ title: t("memory.clear_memory_2"), message: t("memory.clear_all_memory_layers_and_preparation_records"), actionLabel: t("memory.clear_memory"), onConfirm: () => { void run(async () => { await api(`/chats/${snapshot.id}/context/clear`, 'POST', { revision: snapshot.revision }); setHistoryId(''); setInspected(null); }); } }); }}>{t("memory.clear_memory")}</button></details> : null}
  </section>;
}
