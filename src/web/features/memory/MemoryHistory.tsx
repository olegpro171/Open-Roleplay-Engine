import { Icon } from '../../ui/Icon';
import { useTimelineReader } from './useTimelineReader';
import { useState } from 'react';
import type { MemorySnapshot } from '../../../shared/contracts';
import { refKey, type ContextHistory, type ContextRefresh, type SummaryNode } from '../../../shared/context';
import { inspectorKey } from '../../../shared/request-history';
import { api } from '../../platform/api';
import { Dropdown } from '../../ui/controls/Dropdown';
import { ReadFailure } from '../../ui/InlineNotice';
import { formatMessage, locale, t, useLocale } from '../../localization/localization';
import { stateLabel } from '../../localization/localization-labels';
import { layerSummaries, MemoryLayerPlot } from './MemoryLayerPlot';
import { RangeSlider } from '../../ui/controls/RangeSlider';
import { useBranchReads } from '../../workspace/sync/retained-reads';
import { SummaryInspection } from './SummaryInspection';
import { useRetainedRead } from '../../workspace/sync/useRetainedRead';

type HistoryProps = {
  snapshot: MemorySnapshot;
  refreshId: number;
  inspectRequest: (id: string) => void;
};

export function MemoryHistory({ snapshot, refreshId, inspectRequest }: HistoryProps) {
  useLocale();
  const [runId, setRunId] = useState(snapshot.context.jobs[0]?.id);
  const job = snapshot.context.jobs.find(item => item.id === runId) ?? snapshot.context.jobs[0];
  const finished = job && job.status !== 'running' && job.status !== 'awaiting_review';
  const cache = useBranchReads();
  const historyPath = job && `/chats/${snapshot.id}/context/jobs/${job.id}/frames`;
  const key = job ? JSON.stringify([job.id, job.updatedAt, job.status, snapshot.context.revision, finished ? null : refreshId]) : null;
  const read = useRetainedRead(cache.frames, key, signal =>
    api<ContextHistory>(historyPath, 'GET', undefined, signal), { retain: Boolean(finished) });
  if (!job) return <p className="muted">{t('memory.history_empty')}</p>;
  return <section className="memory-history">
    <label>{t('memory.saved_preparation')}<Dropdown aria-label={t('memory.saved_preparation')}
      value={job.id} onChange={setRunId} options={snapshot.context.jobs.map(item => ({
        value: item.id, label: [new Date(item.createdAt).toLocaleString(locale()), stateLabel(item.mode), stateLabel(item.status)].join(', '),
      }))} /></label>
    <p className="small muted">{t('memory.history_inspection_only_current_chat_memory_is')}</p>
    {read.error ? <ReadFailure message={read.error} retry={read.retry} />
      : read.value ? <SavedPreparation key={job.id} details={read.value} snapshot={snapshot} inspectRequest={inspectRequest} />
      : <p role="status">{t('app.loading_history')}</p>}
  </section>;
}

function refreshFrame(refresh: ContextRefresh, createdAt: string) {
  return { before: refresh.before, after: refresh.after, operation: null, createdAt };
}

function SavedPreparation({ details, snapshot, inspectRequest }: Pick<HistoryProps, 'snapshot' | 'inspectRequest'> & { details: ContextHistory }) {
  const { job, steps } = details;
  const [chosenStep, setChosenStep] = useState<number | null>(null);
  const [inspectedKey, setInspected] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);
  const frames = [
    ...(job.refresh ? [refreshFrame(job.refresh, job.createdAt)] : []),
    ...steps,
    ...(job.finalRefresh ? [refreshFrame(job.finalRefresh, job.updatedAt)] : []),
  ];
  const frame = Math.min(chosenStep ?? frames.length, frames.length);
  const step = frames[Math.max(0, frame - 1)];
  const view = frame === 0 ? step?.before : step?.after ?? step?.before;
  const result = frame > 0 && step && 'result' in step ? step.result : null;
  const savedResult = result && snapshot.context.summaries.find(node => refKey(node) === refKey(result));
  // A provider step starts before its new revision exists. Include that revision even when
  // the result of a repair was retained outside the selected coverage.
  const through = frame === 0 ? job.createdAt
    : savedResult && savedResult.createdAt > step.createdAt ? savedResult.createdAt : step?.createdAt;
  const selected = new Set(view?.selected.map(refKey));
  const nodes = layerSummaries(snapshot.context.summaries, selected, through);
  const inspected = inspectedKey && snapshot.context.summaries.find(node => refKey(node) === inspectedKey);
  const timeline = useTimelineReader();
  const inspect = (node: SummaryNode) => setInspected(refKey(node));
  const operation = frame === 0 || !step?.after ? step?.operation : null;
  const reusable = step && 'reused' in step && step.reused ? step.result : null;
  const stepRequest = frame > 0 && step && 'requestAvailable' in step && step.requestAvailable ? step : null;
  const reverseSteps = steps.slice().reverse();
  const request = stepRequest ?? reverseSteps.find(item => item.requestAvailable);
  const inputBefore = job.refresh?.inputBefore ?? steps[0]?.inputBefore ?? job.finalRefresh?.inputBefore;
  const inputAfter = job.outcome?.inputTokens ?? job.finalRefresh?.inputAfter
    ?? reverseSteps.find(item => item.inputAfter !== null)?.inputAfter ?? job.refresh?.inputAfter;
  const missingSelected = view && view.selected.length > nodes.filter(node => selected.has(refKey(node))).length;
  const resultDeleted = result && !savedResult;
  const operationTurns = frame > 0 && step?.operation?.turnIds;
  const first = operationTurns && job.historyTurnIds.indexOf(operationTurns[0]) + 1;
  const last = operationTurns && job.historyTurnIds.indexOf(operationTurns[operationTurns.length - 1]) + 1;
  return <>
    <section className="settings-section" aria-label={t('memory.saved_run_summary')}>
      <h2>{t('memory.saved_run_summary')}</h2>
      <p>{t('memory.saved_run_counts', {
        count: job.generatedCount ?? steps.filter(item => item.requestAvailable && item.result).length,
        reused: job.reusedCount ?? steps.filter(item => item.reused).length,
      })}</p>
      {inputBefore !== undefined && inputAfter != null && <p>{t('memory.saved_run_input', {
        before: inputBefore.toLocaleString(locale()), after: inputAfter.toLocaleString(locale()),
      })}</p>}
      {job.error && <p>{t('memory.saved_outcome', { error: formatMessage(job.errorMessage ?? job.error) })}</p>}
    </section>
    {step && view ? <>
      <MemoryLayerPlot summariesEnabled nodes={nodes} selected={selected} archived={new Set(view.archivedTurnIds)}
        turnIds={job.historyTurnIds} operation={operation} reusable={reusable}
        levels={nodes.reduce((max, node) => Math.max(max, node.level), Math.max(1, operation?.level ?? 0))}
        zoom={zoom} inspectedId={inspected ? inspected.id : null} inspect={(node, marker) => { inspect(node); timeline.open(marker, 'timeline'); }} clear={() => setInspected(null)} setZoom={setZoom}>
        <label className="snapshot-slider">{t('memory.saved_step', { frame, frameCount: frames.length })}
          <RangeSlider aria-label={t('memory.saved_preparation_step')} min={0} max={frames.length} value={frame}
            onChange={event => { setChosenStep(Number(event.target.value)); setInspected(null); }} />
        </label>
        <p className="small" role="status">{frame === 0 ? t('memory.history_before')
          : step.operation && first && last ? t('memory.history_source_range', { level: step.operation.level, first, last })
          : !step.operation ? t('memory.history_selection_step') : null}</p>
      </MemoryLayerPlot>
      {(missingSelected || resultDeleted) && <p className="small muted">{t('memory.history_deleted')}</p>}
      {request && <button type="button" className="secondary" onClick={() => inspectRequest(inspectorKey('memory', request.id))}>
        {t(stepRequest ? 'memory.open_in_request_inspector' : 'memory.history_last_request')}
      </button>}
      {inspected && <div role="region" ref={timeline.reader} tabIndex={-1} className="memory-history-reader" aria-label={t('memory.inspect_saved_summary')}>
        <button type="button" className="quiet memory-coverage-back" onClick={() => {
          setInspected(null);
          timeline.activation?.target.focus();
        }}><Icon name="ArrowShortBack" />{t('memory.back_to_timeline')}</button>
        <SummaryInspection historical snapshot={snapshot} node={inspected} selected={selected} inspect={inspect} turnIds={job.historyTurnIds} />
      </div>}
    </> : <p className="small muted">{t('memory.history_no_steps')}</p>}
  </>;
}
