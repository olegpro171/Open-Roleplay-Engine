import { ReadFailure } from './InlineNotice';
import { useBranchReads } from './retained-reads';
import { useRetainedRead } from './useRetainedRead';
import { DisclosureSummary } from './DisclosureSummary';
import { errorText, message, t, useLocale, locale, type MessageText } from './localization';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { MemorySnapshot } from '../shared/contracts';
import { refKey, type SummaryNode, type SummaryTokenCount } from '../shared/context';
import { selectionRepresents } from '../core/context-corrections';
import { staleSummarySources } from '../core/context';
import { Dropdown } from './Controls';
import { api, datasetChanged } from './api';
import { EditorTokenEstimates, EditorTokenLabel } from './EditorTokenEstimate';
import type { BranchSearchHit } from '../shared/branch-search';
import { focusSearchRange } from './ChatTextarea';

function SummarySource({ chatId, revision, turnId, ordinal }: {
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

export function SummaryInspection({ initialSearch, reportDirty, snapshot, node, historical, selected, locked, inspect, saved, run, previewDelete }: {
  initialSearch: SummarySearchTarget | null;
  reportDirty: (dirty: boolean) => void; snapshot: MemorySnapshot; node: SummaryNode; historical: boolean; selected: Set<string>; locked: boolean;
  inspect: (node: SummaryNode) => void; saved: () => void; run: (action: () => Promise<unknown>) => Promise<boolean>;
  previewDelete: (node: SummaryNode) => void;
}) {
  useLocale();
  const estimateId = useId();
  const summaryKey = refKey(node);
  const versions = snapshot.context.summaries.filter(version => version.id === node.id && version.approved).sort((a, b) => b.revision - a.revision);
  const latest = versions[0]?.revision === node.revision;
  const canEdit = latest && !historical && !locked;
  const [match, setMatch] = useState(initialSearch?.hit);
  if (match && refKey(match) !== summaryKey) setMatch(undefined);
  const [edit, setEdit] = useState<{ summary: string; text: string; revision: number } | null>(() => initialSearch?.edit && canEdit
    ? { summary: summaryKey, text: node.text, revision: snapshot.revision } : null);
  if (edit && edit.summary !== summaryKey) setEdit(null);
  const dirty = Boolean(edit && edit.summary === summaryKey && edit.text !== node.text);
  useLayoutEffect(() => { reportDirty(dirty); return () => reportDirty(false); }, [dirty, reportDirty]);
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
  const countPath = `/chats/${snapshot.id}/context/summaries/${node.id}/versions/${node.revision}/token-count`;
  const retained = useBranchReads();
  const count = useRetainedRead(retained.counts, countPath, async signal =>
    (await api<SummaryTokenCount>(countPath, 'GET', undefined, signal)).tokens);
  const stale = staleSummarySources(snapshot.turnSources, snapshot.context).has(refKey(node));
  const represented = selectionRepresents(snapshot.context, node);
  const summariesEnabled = snapshot.summariesEnabled;
  const directlySelected = snapshot.context.selected.some(ref => refKey(ref) === summaryKey);
  const positions = new Map(snapshot.turnSources.map((source, index) => [source.turnId, index + 1]));
  const status = !latest ? t("summary_inspection.historical_version_editing_uses_the_current_approved")
    : represented && stale && summariesEnabled ? t("summary_inspection.stale_selected_dependency")
    : represented ? t(summariesEnabled
      ? directlySelected ? "summary_inspection.represented_in_the_saved_model_input" : "summary_inspection.represented_in_input_through_higher_summary"
      : directlySelected ? "summary_inspection.represented_in_saved_memory_summaries_are_disabled" : "summary_inspection.represented_in_memory_through_higher_summary")
    : t("summary_inspection.retained_for_inspection_this_summary_is_not");
  return <section className="summary-inspection">
    <h2>{t("summary_inspection.level_summary_revision", { level: node.level, revision: node.revision })}</h2>
    <label>{t("summary_inspection.summary_version")}<Dropdown aria-label={t("summary_inspection.summary_version")} value={refKey(node)} onChange={key => {
      const version = versions.find(version => refKey(version) === key);
      if (version) inspect(version);
    }} options={versions.map(version => ({ value: refKey(version), label: t("summary_inspection.revision", { revision: version.revision, value: version.revision === versions[0]?.revision ? t("interface.current_approved") : t("interface.historical"), value2: version.manual ? t("interface.manually_corrected_2") : '' }) }))} /></label>
    {count.value === undefined && !count.error ? <p className="small muted">{t('summary_inspection.counting_text_tokens')}</p>
      : count.error ? <ReadFailure message={count.error} retry={count.retry} />
      : <p className="small muted">{t("summary_inspection.source_turns_and_tokens", {
        count: node.turns.length,
        tokens: count.value!.toLocaleString(locale()),
        selection: selected.has(summaryKey) ? t("interface.selected_in_this_view") : t("interface.retained_in_this_view"),
        freshness: stale ? t("interface.stale") : t("interface.fresh"),
        correction: node.manual ? t("interface.manually_corrected_2") : '',
      })}</p>}
    <p role="status" data-testid="summary-authority">{status}</p>
    {edit ? <EditorTokenEstimates><form onSubmit={async event => {
      event.preventDefault();
      if (await run(() => api(`/chats/${snapshot.id}/context/summaries/${node.id}`, 'PATCH', { revision: edit.revision, summaryRevision: node.revision, text: edit.text }))) saved();
    }}>
      <label>
        <EditorTokenLabel id={estimateId} label={t('summary_inspection.summary_text')} value={edit.text} options={{ omitBlank: true }} />
        <textarea ref={editor} className="summary-edit-text" aria-label={t('summary_inspection.summary_text')} aria-describedby={estimateId}
          required maxLength={1_000_000} value={edit.text} onChange={event => setEdit({ ...edit, text: event.target.value })} />
      </label>
      <p className="field-help small muted">{t("summary_inspection.an_unchanged_save_does_nothing_changed_text")}</p>
      <div className="actions"><button disabled={locked || edit.revision !== snapshot.revision || !edit.text.trim()}>{t("summary_inspection.save_summary_edit")}</button><button type="button" className="quiet" onClick={() => setEdit(null)}>{t("app.cancel_edit")}</button></div>
      {edit.revision !== snapshot.revision && <p role="status">{t("summary_inspection.the_chat_changed_cancel_and_reopen_the")}</p>}
    </form></EditorTokenEstimates> : <><div ref={summaryText} className="prose summary-text" role="region" aria-label={t("summary_inspection.summary_text")} tabIndex={0}>{match
      ? <>{node.text.slice(0, match.start)}<mark className="story-search-match" tabIndex={-1}>{node.text.slice(match.start, match.end)}</mark>{node.text.slice(match.end)}</>
      : node.text}</div>{!historical && latest && <button type="button" className="quiet" disabled={locked} onClick={() => setEdit({ summary: summaryKey, text: node.text, revision: snapshot.revision })}>{t("summary_inspection.edit_summary")}</button>}</>}
    {!historical && latest && !edit && <button type="button" className="quiet" disabled={locked} onClick={() => previewDelete(node)}>{t("summary_inspection.delete_summary")}</button>}
    <details><DisclosureSummary>{t("summary_inspection.source_turns_and_dependencies")}</DisclosureSummary><pre>{JSON.stringify({ id: node.id, turns: node.turns, children: node.children, earlierContext: node.prior, reconciledCorrections: node.corrections ?? [] }, null, 2)}</pre>
      {node.turns.slice(0, 30).map(source => <SummarySource key={source.turnId} chatId={snapshot.id}
        revision={snapshot.revision} turnId={source.turnId} ordinal={positions.get(source.turnId)} />)}
      {node.turns.length > 30 && <p className="small muted">{t("summary_inspection.first_30_source_texts_shown_all_source")}</p>}
    </details>
  </section>;
}
