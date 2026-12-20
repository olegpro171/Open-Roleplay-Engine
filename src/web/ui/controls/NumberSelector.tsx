import { storyShortcutProps } from '../../platform/input/story-shortcuts';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';

type NumberSelectorProps = {
  number: number; total: number; locked: boolean; selectionIdentity: string;
  labels: { group: string; previous: string; next: string; number: string; total: string; jump: string };
  choose: (number: number) => Promise<unknown> | void;
  nextAction?: { label: string; run: () => void; shortcut?: 'regenerate' };
};

export function NumberSelector({ number, total, locked, selectionIdentity, choose, nextAction, labels }: NumberSelectorProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const selecting = useRef(false);
  const validDraft = draft === null || (/^\d+$/.test(draft) && Number(draft) >= 1 && Number(draft) <= total);
  useEffect(() => setDraft(null), [selectionIdentity, number, total]);

  async function selectNumber(target: number) {
    if (locked || selecting.current) return;
    setDraft(null);
    if (target === number || target < 1 || target > total) return;
    // Enter, blur and arrow clicks can arrive before a selection is acknowledged.
    selecting.current = true;
    try { await choose(target); }
    finally { selecting.current = false; }
  }
  function commitDraft() {
    if (draft === null) return;
    if (validDraft) void selectNumber(Number(draft));
    else setDraft(null);
  }

  return <div className="variant-selector" role="group" aria-label={labels.group}>
    <button type="button" className="quiet variant-arrow" aria-label={labels.previous} title={labels.previous}
      disabled={locked || number <= 1} onPointerDown={event => event.preventDefault()} onClick={() => void selectNumber(number - 1)}>
      <Icon name="ArrowShortBack" />
    </button>
    <input className="variant-number" type="text" inputMode="numeric" aria-label={labels.number}
      title={total ? labels.jump : undefined}
      autoComplete="off" spellCheck={false} disabled={locked || !total} aria-invalid={!validDraft || undefined}
      value={draft ?? String(number)} onChange={event => setDraft(event.target.value)}
      onFocus={event => event.currentTarget.select()}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); commitDraft(); }
        else if (event.key === 'Escape' && draft !== null) { event.preventDefault(); event.stopPropagation(); setDraft(null); }
      }}
      onBlur={commitDraft} />
    <span className="variant-total" aria-label={labels.total}>/ {total}</span>
    <button {...storyShortcutProps(nextAction?.shortcut)} type="button" className="quiet variant-arrow" aria-label={labels.next} aria-description={nextAction?.label} title={nextAction?.label ?? labels.next}
      disabled={locked || (!nextAction && (number === 0 || number === total))} onPointerDown={event => event.preventDefault()} onClick={() => {
        if (locked || selecting.current) return;
        if (nextAction) { setDraft(null); nextAction.run(); }
        else void selectNumber(number + 1);
      }}>
      <Icon name="ArrowShortForward" />
    </button>
  </div>;
}
