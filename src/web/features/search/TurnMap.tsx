import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { BranchSearchBin } from '../../../shared/branch-search';
import { t } from '../../localization/localization';
import { Icon } from '../../ui/Icon';

type Target = { turn: number; index: number };
type Selection = { bin: BranchSearchBin; turns: Target[]; parent?: Selection; focusTurn?: number };

function targets(bin: BranchSearchBin): Target[] {
  return bin.runs.flatMap(run => [
    { turn: run.first, index: run.firstResult },
    ...(run.nextResults ?? []).map((index, i) => ({ turn: run.first + i + 1, index })),
  ]);
}

// Limit each choice to a short set, even if thousands of consecutive turns match.
function choices(turns: Target[]) {
  const size = Math.ceil(turns.length / 8);
  const groups: Target[][] = [];
  for (let i = 0; i < turns.length; i += size) groups.push(turns.slice(i, i + size));
  return groups;
}

export function searchTurnRange(first: number, last: number) {
  if (!first) return t('search.no_source');
  return first === last ? t('app.turn', { ordinal: first }) : t('search.turn_range', { first, last });
}

export function TurnMap({ bins, total, selected, disabled, choose }: {
  bins: BranchSearchBin[]; total: number; selected?: number; disabled: boolean; choose: (index: number) => void;
}) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const track = useRef<HTMLDivElement>(null);
  const chooser = useRef<HTMLDivElement>(null);
  const id = useId();
  if (selection && !bins.includes(selection.bin)) setSelection(null);
  useLayoutEffect(() => {
    if (!selection) return;
    const field = chooser.current;
    const focusTurn = selection.focusTurn ?? selection.turns[0].turn;
    field?.querySelector<HTMLButtonElement>(`[data-first-turn="${focusTurn}"]`)?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: 'nearest' });
  }, [selection]);

  function back() {
    if (selection?.parent) {
      setSelection({ ...selection.parent, focusTurn: selection.turns[0].turn });
    } else {
      track.current?.querySelector<HTMLButtonElement>('[aria-expanded=true]')?.focus();
      setSelection(null);
    }
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && selection) {
      event.preventDefault();
      event.stopPropagation();
      back();
      return;
    }
    const delta = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : 0;
    if (!delta || !(event.target instanceof HTMLButtonElement)) return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    buttons[(buttons.indexOf(event.target) + delta + buttons.length) % buttons.length]?.focus();
  }

  const position = (first: number, last: number) => ({
    insetInlineStart: (first - 1) / total * 100 + '%',
    width: (last - first + 1) / total * 100 + '%',
  });
  return <>
    <div className="branch-search-lane"><span>{t('memory_timeline.turns')}</span>
      <div ref={track} className="branch-search-track" data-dense={total > 300 || undefined} role="group"
        aria-label={t('memory_timeline.turns')} data-layer="turn" onKeyDown={navigate}>
        {total > 0 && <span className="search-turn-base" style={{ backgroundSize: `${100 / total}% 100%` }} />}
        {bins.map(bin => {
          const label = t('search.turn_map_area', { range: searchTurnRange(bin.firstTurn, bin.lastTurn), matches: t('search.matches', { count: bin.count }) });
          const multiple = bin.firstTurn !== bin.lastTurn;
          const open = selection?.bin === bin;
          return <button type="button" key={bin.firstTurn} disabled={disabled} aria-label={label} title={label}
            className="search-map-target" style={position(bin.slotFirstTurn, bin.slotLastTurn)}
            aria-expanded={multiple ? open : undefined} aria-controls={open ? id : undefined}
            data-current-location={selected && selected >= bin.firstTurn && selected <= bin.lastTurn || undefined}
            onClick={() => {
              if (!multiple) { setSelection(null); choose(bin.firstResult); }
              else setSelection(open ? null : { bin, turns: targets(bin) });
            }}>
            {bin.runs.map(run => {
              const slotSize = bin.slotLastTurn - bin.slotFirstTurn + 1;
              return <span className="branch-search-marker" key={run.first} style={{
                insetInlineStart: (run.first - bin.slotFirstTurn) / slotSize * 100 + '%',
                width: (run.last - run.first + 1) / slotSize * 100 + '%',
                backgroundSize: `${100 / (run.last - run.first + 1)}% 100%`,
              }} />;
            })}
          </button>;
        })}
        {selected && <span className="branch-search-position" style={position(selected, selected)} />}
      </div>
    </div>
    {total > 0 && <div className="branch-search-axis" aria-hidden="true">
      <span>{t('app.turn', { ordinal: 1 })}</span>
      {total > 1 && <span>{t('app.turn', { ordinal: total })}</span>}
    </div>}
    {selection && <div ref={chooser} role="group" className="search-map-choices" id={id}
      aria-label={t('search.choose_turn')} onKeyDown={navigate}>
      {selection.parent && <button type="button" className="quiet" disabled={disabled} onClick={back}
        aria-label={t('search.back_to_ranges')} title={t('search.back_to_ranges')}><Icon name="ArrowShortBack" /></button>}
      {choices(selection.turns).map(group => {
        const first = group[0], last = group[group.length - 1];
        return <button key={first.turn} data-first-turn={first.turn} type="button" className="secondary" disabled={disabled}
          aria-label={searchTurnRange(first.turn, last.turn)} aria-current={selected === first.turn && group.length === 1 || undefined}
          onClick={() => {
            if (group.length === 1) { setSelection(null); choose(first.index); }
            else setSelection({ bin: selection.bin, turns: group, parent: selection });
          }}>{first.turn}{last !== first && '–' + last.turn}</button>;
      })}
    </div>}
  </>;
}
