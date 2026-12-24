import { useId, type ComponentProps, type ReactNode } from 'react';
import { refKey, type SummaryNode } from '../../../shared/context';
import { Icon } from '../../ui/Icon';
import { t, useLocale } from '../../localization/localization';
import { MemoryTimeline } from './MemoryTimeline';

// One lane per summary identity, preferring the exact revision selected in this view.
export function layerSummaries(summaries: SummaryNode[], selected: Set<string>, through?: string) {
  const latest = new Map<string, SummaryNode>();
  for (const node of summaries) {
    const active = selected.has(refKey(node));
    if (!active && (!node.approved || (through !== undefined && node.createdAt > through))) continue;
    const previous = latest.get(node.id);
    if (!previous || active || (!selected.has(refKey(previous)) && node.revision > previous.revision)) latest.set(node.id, node);
  }
  return [...latest.values()];
}

export function summaryDeletionRows(nodes: SummaryNode[], turnIds: string[], selected: Set<string>, stale: Set<string>) {
  const positions = new Map(turnIds.map((id, index) => [id, index + 1]));
  const labels = new Map<string, number>();
  const options = nodes.map(node => {
    let first: number | undefined, last: number | undefined;
    for (const turn of node.turns) {
      const position = positions.get(turn.turnId);
      if (position === undefined) continue;
      first ??= position;
      last = position;
    }
    const range = first === undefined ? t('memory.deleted_coverage') : t('memory.turns', { value: first, value2: last ?? first });
    const key = refKey(node);
    const excerpt = node.text.slice(0, 96).replace(/\s+/gu, ' ').trim() + (node.text.length > 96 ? '…' : '');
    const label = t('memory.summary_option', {
      level: node.level, range, excerpt, state: selected.has(key) ? t('interface.selected') : t('labels.state.retained'),
      freshness: t(stale.has(key) ? 'memory_timeline.stale' : 'memory_timeline.fresh'),
      correction: node.manual ? t('interface.manually_corrected_2') : '',
    });
    const occurrence = (labels.get(label) ?? 0) + 1;
    labels.set(label, occurrence);
    return { node, label, occurrence };
  });
  return options.map(({ node, label, occurrence }) => ({
    node, label: labels.get(label) === 1 ? label : t('memory.alternative_option', { label, number: occurrence }),
  }));
}

// Early language packs supplied the decorative bullet as part of the legend label.
function legendText(value: string) { return value.replace(/^●\s*/u, ''); }

export function MemoryLayerPlot({ summariesEnabled, clear, setZoom, children, ...timeline }: ComponentProps<typeof MemoryTimeline> & {
  summariesEnabled: boolean; clear: () => void; setZoom: (zoom: boolean) => void; children?: ReactNode;
}) {
  useLocale();
  const heading = useId();
  const deleting = Boolean(timeline.deleting?.size);
  const restoring = timeline.restoring?.size ?? 0;
  // Saved frames record selection and cutoff, but do not capture the source freshness at that time.
  const selectionLabel = !timeline.stale ? t('memory.history_selected') : !summariesEnabled ? t('memory.saved_selection_disabled') : undefined;
  return <section className="memory-chart" aria-labelledby={heading} onClick={event => {
    if (event.target instanceof Element && !event.target.closest('button, label, h2, p, .turn-tick, .summary-span, .memory-legend span')) clear();
  }} onKeyDown={event => {
    if (event.key === 'Escape' && !event.repeat && timeline.inspectedId && event.target instanceof Element && event.target.closest('.timeline-scroll')) {
      event.preventDefault();
      clear();
    }
  }}>
    <div className="memory-chart-heading">
      <h2 id={heading}>{t('memory.summary_layers')}</h2>
      <label className="checkbox"><input type="checkbox" checked={timeline.zoom} onChange={event => setZoom(event.target.checked)} />{t('memory.zoom_timeline')}</label>
    </div>
    {children}
    <div className="memory-plot">
      <MemoryTimeline {...timeline} selectedLabel={selectionLabel} />
      <div className="memory-legend">
        {deleting && <span className="deleting"><i className="memory-legend-swatch" aria-hidden="true" />{t('memory.legend_delete')}</span>}
        {restoring > 0 && <span className="restoring"><i className="memory-legend-swatch" aria-hidden="true" />{t('memory.legend_restore', { count: restoring })}</span>}
        <span className="active"><i className="memory-legend-swatch" aria-hidden="true" />{selectionLabel ?? t('memory.active_in_input')}</span>
        {(!deleting || timeline.operation) && <span className="preparing"><i className="memory-legend-swatch" aria-hidden="true" />{legendText(t('memory.next_batch'))}</span>}
        <span className="retained"><i className="memory-legend-swatch" aria-hidden="true" />{legendText(t('memory.retained_alternatives'))}</span>
        {timeline.stale && (!deleting || timeline.stale.size > 0) && <span className="stale"><i className="memory-legend-swatch" aria-hidden="true" />{legendText(t('memory.out_of_date'))}</span>}
        {(!deleting || timeline.nodes.some(item => item.manual)) && <span className="manual"><Icon name="Edit" />{legendText(t('memory.manually_edited'))}</span>}
      </div>
    </div>
  </section>;
}
