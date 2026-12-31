import { useId } from 'react';
import { TurnMap, searchTurnRange } from './TurnMap';
import { type SummarySpan, type BranchSearchHit, type BranchSearchPage } from '../../../shared/branch-search';
import { t } from '../../localization/localization';

// Keep overlapping retained alternatives independently visible on the same level.
function summaryRows(spans: SummarySpan[]) {
  const rows: SummarySpan[][] = [];
  for (const span of spans) {
    const row = rows.find(row => row[row.length - 1].lastTurn > 0 && row[row.length - 1].lastTurn < span.firstTurn);
    if (row) row.push(span);
    else rows.push([span]);
  }
  return rows;
}

export function BranchSearchMap({ page, showMatches, selected, disabled, choose }: {
  page: BranchSearchPage;
  showMatches: boolean;
  selected?: BranchSearchHit;
  disabled: boolean;
  choose: (index: number) => void;
}) {
  const title = useId();
  const levels = new Map<number, SummarySpan[]>();
  for (const span of page.summarySpans) {
    const lane = levels.get(span.level);
    if (lane) lane.push(span);
    else levels.set(span.level, [span]);
  }
  const position = (first: number, last: number) => ({
    insetInlineStart: `${(first - 1) / page.totalTurns * 100}%`,
    width: `${(last - first + 1) / page.totalTurns * 100}%`,
  });
  return <section className="branch-search-map" aria-labelledby={title}>
    <div className="branch-search-map-heading">
      <h3 id={title}>{t('search.map')}</h3>
      {showMatches && <span>{t('search.map_help')}</span>}
    </div>
    <div className="branch-search-map-grid">
      {[...levels.keys()].sort((a, b) => b - a).map(level => {
        const label = t('memory_timeline.l', { value: level });
        return <div key={level} className="branch-search-lane">
          <span>{label}</span>
          <div role="group" aria-label={label}>{summaryRows(levels.get(level)!).map((row, i) =>
            <div className="branch-search-track" data-layer="summary" key={i}>
              {row.map(span => {
                const current = selected?.kind === 'summary' && selected.id === span.id && selected.firstTurn === span.firstTurn && selected.lastTurn === span.lastTurn;
                const text = t('search.map_area', { level: label, range: searchTurnRange(span.firstTurn, span.lastTurn), matches: t('search.matches', { count: showMatches ? span.count : 0 }) });
                const props = { title: text, 'aria-label': text, 'data-current-location': current || undefined,
                  className: 'search-summary-span', style: span.firstTurn ? position(span.firstTurn, span.lastTurn) : undefined };
                const content = span.firstTurn ? null : t('search.no_source');
                return showMatches && span.count ? <button {...props} key={span.id} type="button" disabled={disabled} onClick={() => choose(span.firstResult)}>{content}</button>
                  : <span {...props} key={span.id} role="img">{content}</span>;
              })}
            </div>)}</div>
        </div>;
      })}
      <TurnMap total={page.totalTurns} bins={showMatches ? page.map : []} disabled={disabled}
        selected={selected?.kind === 'turn' ? selected.firstTurn : undefined} choose={choose} />
    </div>
  </section>;
}
