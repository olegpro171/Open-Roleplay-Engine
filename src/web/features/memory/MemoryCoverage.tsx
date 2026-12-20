import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MemorySnapshot } from '../../../shared/contracts';
import { refKey, type SummaryNode } from '../../../shared/context';
import { Icon } from '../../ui/Icon';
import { t, useLocale } from '../../localization/localization';
import { SummarySource, coverageLabel } from './SummaryInspection';
import './memory-reader.css';

type Props = {
  snapshot: MemorySnapshot;
  stale: Set<string>;
  inspected?: SummaryNode;
  previewFirst: boolean;
  inspect: (node: SummaryNode | null, after?: () => void) => void;
  verbatimTurnIds?: string[];
  renderSummary: (node: SummaryNode) => ReactNode;
};

const pageSize = 20;

export function MemoryCoverage({ snapshot, stale, inspected, previewFirst, inspect, verbatimTurnIds, renderSummary }: Props) {
  useLocale();
  const region = useRef<HTMLElement>(null);
  const reader = useRef<HTMLDivElement>(null);
  const returnTarget = useRef<HTMLElement | null>(null);
  const returning = useRef(false);
  const inspectedRow = useRef(-1);
  const [split, setSplit] = useState(false);
  const [verbatim, setVerbatim] = useState(false);
  const [pageNumber, setPageNumber] = useState(0);
  const [sourcePage, setSourcePage] = useState(0);
  const positions = useMemo(() => new Map(snapshot.turnSources.map((turn, index) => [turn.turnId, index + 1])), [snapshot.turnSources]);
  const summaries = useMemo(() => {
    const byKey = new Map(snapshot.context.summaries.map(node => [refKey(node), node]));
    const nodes = snapshot.context.selected.flatMap(ref => byKey.get(refKey(ref)) ?? []);
    return nodes.sort((a, b) => (positions.get(a.turns[0]?.turnId) ?? Infinity) - (positions.get(b.turns[0]?.turnId) ?? Infinity));
  }, [snapshot.context.selected, snapshot.context.summaries, positions]);
  const originals = verbatimTurnIds ?? [];
  const hasOriginals = originals.length > 0;
  const originalRange = coverageLabel(positions.get(originals[0]), positions.get(originals[originals.length - 1]));
  const originalPage = Math.min(sourcePage, Math.max(0, Math.ceil(originals.length / pageSize) - 1));
  const pageCount = Math.max(1, Math.ceil((summaries.length + Number(hasOriginals)) / pageSize));
  const page = Math.min(pageNumber, pageCount - 1);
  const listNodes = summaries.slice(page * pageSize, (page + 1) * pageSize);
  const showVerbatim = hasOriginals && verbatim && !inspected;
  if (inspected && verbatim) setVerbatim(false);
  const node = inspected ?? (previewFirst && split && !showVerbatim ? listNodes[0] : undefined);
  const detail = Boolean(node || showVerbatim);
  const explicitKey = inspected ? refKey(inspected) : showVerbatim ? 'verbatim' : null;
  const focusRowDetail = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const selectedIndex = inspected ? summaries.findIndex(summary => summary.id === inspected.id) : -1;
  useLayoutEffect(() => {
    if (selectedIndex < 0) return;
    inspectedRow.current = selectedIndex;
    setPageNumber(Math.floor(selectedIndex / pageSize));
  }, [selectedIndex, explicitKey]);

  useLayoutEffect(() => {
    const panel = region.current!;
    const measure = () => setSplit(panel.clientWidth >= 640);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (returning.current && !explicitKey) {
      returning.current = false;
      const target = returnTarget.current;
      const fallback = region.current?.querySelector<HTMLElement>(`[data-coverage-index="${inspectedRow.current}"]`) ??
        region.current?.querySelector<HTMLElement>('.memory-coverage-list button') ?? region.current?.querySelector<HTMLElement>('h2');
      (target?.isConnected && target.getClientRects().length ? target : fallback)?.focus();
    } else if (explicitKey && focusRowDetail.current) {
      focusRowDetail.current = false;
      if (!split) reader.current?.focus();
    } else if (explicitKey && document.activeElement instanceof HTMLElement && document.activeElement.closest('.memory-chart')) {
      returnTarget.current = document.activeElement;
    }
  }, [explicitKey, split]);

  useLayoutEffect(() => {
    const container = list.current;
    if (!split || !container) return;
    const row = container.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!row) { container.scrollTop = 0; return; }
    const top = row.offsetTop;
    if (top < container.scrollTop) container.scrollTop = top;
    else if (top + row.offsetHeight > container.scrollTop + container.clientHeight) {
      container.scrollTop = top + row.offsetHeight - container.clientHeight;
    }
  }, [page, explicitKey, split]);

  function selectFromRow(target: HTMLButtonElement, next: SummaryNode | null) {
    if ((next && inspected && refKey(next) === refKey(inspected)) || (!next && showVerbatim)) return;
    inspect(next, () => {
      returnTarget.current = target;
      focusRowDetail.current = true;
      setVerbatim(!next);
      setSourcePage(0);
    });
  }

  return <section ref={region} className="memory-coverage" aria-label={t('memory_coverage.title')}
    data-split={split} data-detail={detail}>
    <div className="memory-coverage-index">
      <h2 tabIndex={-1}>{t('memory_coverage.title')}</h2>
      <div className="memory-coverage-list" ref={list}>
        {listNodes.map((item, i) => {
          const first = positions.get(item.turns[0]?.turnId), last = positions.get(item.turns.at(-1)?.turnId ?? '');
          return <button type="button" key={refKey(item)} className="quiet memory-coverage-row" data-coverage-index={page * pageSize + i} aria-pressed={node !== undefined && refKey(item) === refKey(node)}
            onClick={event => selectFromRow(event.currentTarget, item)}>
            <strong>{coverageLabel(first, last)}</strong>
            <small>{t(snapshot.summariesEnabled ? 'memory_coverage.level' : 'memory_coverage.saved_level', { level: item.level })}
              {item.manual && t('interface.manually_edited')}{stale.has(refKey(item)) && t('memory_timeline.stale')}</small>
            <span className="memory-row-excerpt">{item.text.slice(0, 240)}</span>
          </button>;
        })}
        {hasOriginals && page === pageCount - 1 && <button type="button" className="quiet memory-coverage-row"
          aria-pressed={showVerbatim} onClick={event => selectFromRow(event.currentTarget, null)}>
          <strong>{originalRange}</strong><small>{t('memory.verbatim_count')}</small>
        </button>}
      </div>
      {pageCount > 1 && <div className="actions memory-coverage-pages">
        <button type="button" className="quiet" disabled={!page} onClick={() => setPageNumber(page - 1)}>{t('lorebook_editor.previous_page')}</button>
        <small>{t('memory_coverage.page', { page: page + 1, total: pageCount })}</small>
        <button type="button" className="quiet" disabled={page + 1 === pageCount} onClick={() => setPageNumber(page + 1)}>{t('lorebook_editor.next_page')}</button>
      </div>}
      {!summaries.length && !hasOriginals && <p className="small muted">{t(!snapshot.turnSources.length ? 'memory_coverage.empty' :
        verbatimTurnIds ? 'memory_coverage.no_input' : 'memory_coverage.no_selection')}</p>}
    </div>
    {detail && <div className="memory-coverage-reader" ref={reader} tabIndex={-1} aria-label={t('memory_coverage.reader')} role="region">
      {!split && <button type="button" className="quiet memory-coverage-back" onClick={() => inspect(null, () => {
        returning.current = true; setVerbatim(false);
      })}><Icon name="ArrowShortBack" />{t('memory_coverage.back')}</button>}
      {node ? renderSummary(node) : <section className="memory-verbatim-reader">
        <h2>{originalRange}</h2><p className="small muted">{t('memory_coverage.verbatim_description')}</p>
        {originals.slice(originalPage * pageSize, (originalPage + 1) * pageSize).map(id => <SummarySource key={id}
          chatId={snapshot.id} revision={snapshot.revision} turnId={id} ordinal={positions.get(id)} />)}
        {originals.length > pageSize && <div className="actions">
          <button type="button" className="quiet" disabled={!originalPage} onClick={() => setSourcePage(originalPage - 1)}>{t('lorebook_editor.previous_page')}</button>
          <button type="button" className="quiet" disabled={(originalPage + 1) * pageSize >= originals.length} onClick={() => setSourcePage(originalPage + 1)}>{t('lorebook_editor.next_page')}</button>
        </div>}
      </section>}
    </div>}
  </section>;
}
