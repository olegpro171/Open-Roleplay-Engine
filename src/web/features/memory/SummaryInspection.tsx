import type { RunCommand } from '../../workspace/sync/useWorkspaceCommands';
import { ReadFailure } from '../../ui/InlineNotice';
import { useBranchReads } from '../../workspace/sync/retained-reads';
import { useRetainedRead } from '../../workspace/sync/useRetainedRead';
import { DisclosureSummary } from '../../ui/DisclosureSummary';
import { errorText, message, t, useLocale, locale, type MessageText } from '../../localization/localization';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MemorySnapshot } from '../../../shared/contracts';
import { refKey, type SummaryNode, type SummaryRef, type SummaryTokenCount } from '../../../shared/context';
import { representedSummaryKeys } from '../../../core/context-corrections';
import { staleSummarySources } from '../../../core/context';
import { Dropdown } from '../../ui/controls/Dropdown';
import { api, datasetChanged } from '../../platform/api';
import { EditorTokenEstimates, EditorTokenLabel } from '../../ui/editors/EditorTokenEstimate';
import type { BranchSearchHit } from '../../../shared/branch-search';
import { focusSearchRange } from '../../ui/text/ChatTextarea';

export function SummarySource({ chatId, revision, turnId, ordinal }: {
  chatId: string; revision: number; turnId: string; ordinal?: number;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ path: string } & ({ text: string } | { error: MessageText })>();
  const path = `/chats/${encodeURIComponent(chatId)}/turns/${encodeURIComponent(turnId)}/source?revision=${revision}`;
  const current = result?.path === path ? result : undefined;
  useEffect(() => {
    if (!open || ordinal === undefined || current) return;
    const controller = new AbortController();
    void api<{ user: string; assistant: string }>(path, 'GET', undefined, controller.signal)
      .then(({ user, assistant }) => {
        if (!controller.signal.aborted && !datasetChanged()) setResult({ path, text: `${user}\n\n${assistant}` });
      }).catch(error => {
        if (!controller.signal.aborted && !datasetChanged()) setResult({ path, error: errorText(error, message('app.cannot_load_this_part_of_the_story')) });
      });
    return () => controller.abort();
  }, [open, ordinal, path, current]);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <DisclosureSummary>{t('summary_inspection.turn_current_source_text', { value: ordinal ?? 'deleted' })}</DisclosureSummary>
    {open && (ordinal === undefined ? <div className="prose">{t('summary_inspection.this_source_turn_has_been_deleted')}</div>
      : !current ? <p role="status">{t('app.loading_history')}</p>
      : 'text' in current ? <div className="prose">{current.text}</div>
      : <ReadFailure message={current.error} retry={() => setResult(undefined)} />)}
  </details>;
}

export type SummarySearchTarget = { hit: Extract<BranchSearchHit, { kind: 'summary' }>; branchRevision: number; edit: boolean };

export function coverageLabel(first?: number, last?: number): string {
  if (first === undefined || last === undefined) return t('memory.deleted_coverage');
  return first === last ? t('memory_coverage.turn', { turn: first }) : t('search.turn_range', { first, last });
}

type SummaryInspectionProps = {
  snapshot: MemorySnapshot; node: SummaryNode; selected: Set<string>;
  inspect: (node: SummaryNode) => void; turnIds?: string[];
} & ({
  historical: true;
  initialSearch?: never; reportDirty?: never; locked?: never; saved?: never; run?: never; previewDelete?: never;
} | {
  historical: false; initialSearch: SummarySearchTarget | null; reportDirty: (node: SummaryNode | null) => void;
  locked: boolean; saved: (ref: SummaryRef) => void;
  run: RunCommand; previewDelete: (node: SummaryNode) => void;
});

export function SummaryInspection({ initialSearch, reportDirty, snapshot, node, historical, selected, locked, inspect, saved, run, previewDelete, turnIds }: SummaryInspectionProps) {
  useLocale();
  const estimateId = useId();
  const [technical, setTechnical] = useState(false);
  const childTarget = useRef<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const summaryKey = refKey(node);
  const versions = snapshot.context.summaries.filter(version => version.id === node.id && version.approved).sort((a, b) => b.revision - a.revision);
  const latest = versions[0]?.revision === node.revision;
  useLayoutEffect(() => {
    if (childTarget.current === summaryKey) {
      childTarget.current = null;
      title.current?.focus();
    }
  }, [summaryKey]);
  const canEdit = latest && !historical && !locked;
  const [match, setMatch] = useState(initialSearch?.hit);
  if (match && refKey(match) !== summaryKey) setMatch(undefined);
  const [edit, setEdit] = useState<{ summary: string; text: string; revision: number } | null>(() => initialSearch?.edit && refKey(initialSearch.hit) === summaryKey && canEdit
    ? { summary: summaryKey, text: node.text, revision: snapshot.revision } : null);
  if (edit && edit.summary !== summaryKey) setEdit(null);
  const dirty = Boolean(edit && edit.summary === summaryKey && edit.text !== node.text);
  useLayoutEffect(() => { reportDirty?.(dirty ? node : null); return () => reportDirty?.(null); }, [dirty, node, reportDirty]);
  const editButton = useRef<HTMLButtonElement>(null);
  const editing = Boolean(edit);
  const wasEditing = useRef(false);
  const summaryText = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const arrival = useRef(initialSearch);
  useLayoutEffect(() => { summaryText.current?.scrollTo(0, 0); }, [summaryKey]);
  useLayoutEffect(() => {
    if (!arrival.current) return;
    const target = editor.current ?? summaryText.current?.querySelector<HTMLElement>('mark');
    target?.scrollIntoView({ block: 'center' });
    if (editor.current) focusSearchRange(editor.current, node.text, arrival.current.hit);
    else target?.focus({ preventScroll: true });
    arrival.current = null;
  }, [node.text]);
  useLayoutEffect(() => {
    if (editing && !wasEditing.current) editor.current?.focus({ preventScroll: true });
    if (!editing && wasEditing.current) (editButton.current ?? title.current)?.focus({ preventScroll: true });
    wasEditing.current = editing;
  }, [editing]);
  const countPath = `/chats/${snapshot.id}/context/summaries/${node.id}/versions/${node.revision}/token-count`;
  const retained = useBranchReads();
  const count = useRetainedRead(retained.counts, countPath, async signal =>
    (await api<SummaryTokenCount>(countPath, 'GET', undefined, signal)).tokens);
  const stale = useMemo(() => !historical && staleSummarySources(snapshot.turnSources, snapshot.context).has(summaryKey),
    [snapshot.turnSources, snapshot.context, summaryKey, historical]);
  const nodes = useMemo(() => new Map(snapshot.context.summaries.map(item => [refKey(item), item])), [snapshot.context.summaries]);
  const positions = useMemo(() => new Map(snapshot.turnSources.map((source, index) => [source.turnId, index + 1])), [snapshot.turnSources]);
  const framePositions = useMemo(() => turnIds ? new Map(turnIds.map((id, i) => [id, i + 1])) : positions, [turnIds, positions]);
  const rangeLabel = (item: SummaryNode) => {
    const first = item.turns.find(source => framePositions.has(source.turnId));
    let last = item.turns.at(-1);
    if (last && !framePositions.has(last.turnId)) last = item.turns.slice().reverse().find(source => framePositions.has(source.turnId));
    return coverageLabel(first && framePositions.get(first.turnId), last && framePositions.get(last.turnId));
  };
  const direct = selected.has(summaryKey);
  const representative = useMemo(() => {
    if (direct || historical) return undefined;
    return snapshot.context.selected.find(ref => representedSummaryKeys(nodes, [ref]).has(summaryKey));
  }, [snapshot.context.selected, summaryKey, direct, historical, nodes]);
  const parent = representative && nodes.get(refKey(representative));
  const status = historical ? t(direct ? 'summary_inspection.frame_selected' : 'summary_inspection.frame_retained')
    : (direct || parent) && stale && snapshot.summariesEnabled ? t('summary_inspection.stale_selected_dependency')
    : direct ? t(snapshot.summariesEnabled ? 'summary_inspection.represented_in_the_saved_model_input' : 'summary_inspection.represented_in_saved_memory_summaries_are_disabled')
    : parent ? t(snapshot.summariesEnabled ? 'summary_inspection.via_summary' : 'summary_inspection.saved_via_summary', { range: rangeLabel(parent) })
    : t('summary_inspection.retained_for_inspection_this_summary_is_not');
  return <section className="summary-inspection" data-versions={versions.length > 1}>
    <div className="summary-reader-heading"><div>
      <h2 ref={title} tabIndex={-1}>{rangeLabel(node)}</h2>
      <h3>{t("summary_inspection.level_summary_revision", { level: node.level, revision: node.revision })}</h3>
      {(!historical || node.manual) && <div className="summary-freshness small">
        {!historical && <span className={stale ? 'stale' : 'muted'}>{t(stale ? 'interface.stale' : 'interface.fresh')}</span>}
        {node.manual && <span>{t('interface.manually_corrected')}</span>}
      </div>}
    </div>
    {!historical && latest && !edit && <button ref={editButton} type="button" className="quiet" disabled={locked} onClick={() => {
      inspect(node);
      setEdit({ summary: summaryKey, text: node.text, revision: snapshot.revision });
    }}>{t("summary_inspection.edit_summary")}</button>}
    </div>
    {edit ? <EditorTokenEstimates><form className="summary-edit-form" onSubmit={async event => {
      event.preventDefault();
      if (historical || locked || !dirty || edit.revision !== snapshot.revision || !edit.text.trim()) return;
      let result: SummaryRef | undefined;
      if (await run(async () => {
        result = await api<SummaryRef>(`/chats/${snapshot.id}/context/summaries/${node.id}`, 'PATCH', {
          revision: edit.revision, summaryRevision: node.revision, text: edit.text,
        });
      }) && result) {
        setEdit(null);
        saved(result);
      }
    }}>
      <label>
        <EditorTokenLabel id={estimateId} label={t('summary_inspection.summary_text')} value={edit.text} options={{ omitBlank: true }} />
        <textarea ref={editor} className="summary-edit-text" aria-label={t('summary_inspection.summary_text')} aria-describedby={estimateId}
          required maxLength={1_000_000} value={edit.text} onChange={event => setEdit({ ...edit, text: event.target.value })} />
      </label>
      <p className="field-help small muted">{t("summary_inspection.an_unchanged_save_does_nothing_changed_text")}</p>
      <div className="actions">
        <button type="submit" disabled={locked || !dirty || edit.revision !== snapshot.revision || !edit.text.trim()}>{t("summary_inspection.save_summary_edit")}</button>
        <button type="button" className="secondary" onClick={() => setEdit(null)}>{t("app.cancel_edit")}</button>
      </div>
      {edit.revision !== snapshot.revision && <p role="status">{t("summary_inspection.the_chat_changed_cancel_and_reopen_the")}</p>}
    </form></EditorTokenEstimates> : <div ref={summaryText} className="prose summary-text" role="region" aria-label={t("summary_inspection.summary_text")} tabIndex={0}>{match
      ? <>{node.text.slice(0, match.start)}<mark className="story-search-match" tabIndex={-1}>{node.text.slice(match.start, match.end)}</mark>{node.text.slice(match.end)}</>
      : node.text}</div>}
    {!historical && versions.length > 1 && <label>{t("summary_inspection.summary_version")}<Dropdown aria-label={t("summary_inspection.summary_version")} value={refKey(node)} onChange={key => {
      const version = versions.find(version => refKey(version) === key);
      if (version) inspect(version);
    }} options={versions.map(version => ({ value: refKey(version), label: t("summary_inspection.revision", { revision: version.revision, value: version.revision === versions[0]?.revision ? t("interface.current_approved") : t("interface.historical"), value2: version.manual ? t("interface.manually_corrected_2") : '' }) }))} /></label>}
    {count.value === undefined && !count.error ? <p className="small muted">{t('summary_inspection.counting_text_tokens')}</p>
      : count.error ? <ReadFailure message={count.error} retry={count.retry} />
      : historical ? <p className="small muted">{t('summary_inspection.frame_tokens', { tokens: count.value!.toLocaleString(locale()) })}</p>
      : <p className="small muted">{t("summary_inspection.source_turns_and_tokens", {
        count: node.turns.length,
        tokens: count.value!.toLocaleString(locale()),
      })}</p>}
    <p className="summary-authority small" role="status" data-testid="summary-authority">{status}</p>
    <details><DisclosureSummary>{t("summary_inspection.source_turns_and_dependencies")}</DisclosureSummary>
      {node.children.length > 0 && <div className="summary-source-links"><strong>{t('summary_inspection.child_summaries')}</strong>
        {node.children.map(ref => {
          const child = nodes.get(refKey(ref));
          return child ? <button key={refKey(ref)} type="button" className="quiet text-link" onClick={() => { childTarget.current = refKey(child); inspect(child); }}>
            {t('summary_inspection.child_summary', { range: rangeLabel(child), level: child.level, revision: child.revision })}
          </button> : <span key={refKey(ref)}>{t('summary_inspection.revision_not_found')}</span>;
        })}
      </div>}
      {node.turns.slice(0, 30).map(source => <SummarySource key={source.turnId} chatId={snapshot.id}
        revision={snapshot.revision} turnId={source.turnId} ordinal={positions.get(source.turnId)} />)}
      {node.turns.length > 30 && <p className="small muted">{t("summary_inspection.first_30_source_texts_shown_all_source")}</p>}
      <details onToggle={event => setTechnical(event.currentTarget.open)}><DisclosureSummary>{t('summary_inspection.technical')}</DisclosureSummary>
        {technical && <pre>{JSON.stringify({ id: node.id, turns: node.turns, children: node.children, earlierContext: node.prior, reconciledCorrections: node.corrections ?? [] }, null, 2)}</pre>}
      </details>
    </details>
    {!historical && !edit && <div className="summary-inspection-footer">
      {latest ? <button type="button" className="quiet" disabled={locked} onClick={() => previewDelete(node)}>{t("summary_inspection.delete_summary")}</button>
        : <small className="muted">{t('summary_inspection.historical_version_editing_uses_the_current_approved')}</small>}
    </div>}
  </section>;
}
