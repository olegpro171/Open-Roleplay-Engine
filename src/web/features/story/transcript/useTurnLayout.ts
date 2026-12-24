import { useLayoutEffect, useRef, useState } from 'react';

type Labels = 'all' | 'edits' | 'none';

export function useTurnLayout(transcript?: { hasAction: boolean; hasInput: boolean; hasPin: boolean }) {
  const { hasAction, hasInput, hasPin = false } = transcript ?? {};
  const controls = useRef<HTMLDivElement>(null);
  const [labels, setLabels] = useState<Labels>('none');
  const [pinInMenu, setPinInMenu] = useState(false);

  useLayoutEffect(() => {
    const row = controls.current;
    if (!row) return;
    const variants = row.querySelector<HTMLElement>('.variant-selector');
    const actions = row.querySelector<HTMLElement>('.turn-actions');
    const button = actions?.querySelector<HTMLElement>('.turn-action');
    if (!variants || !actions || !button) return;
    // Measure the translated labels even when visually collapsed. Each button
    // uses one square hit area plus exactly the width of its visible label.
    const captions = actions.querySelectorAll<HTMLElement>('.turn-action-label');
    const measure = () => {
      const width = row.getBoundingClientRect().width;
      if (!width) return;
      const padding = getComputedStyle(actions);
      const room = width - variants.getBoundingClientRect().width - parseFloat(getComputedStyle(row).columnGap)
        - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
      // The minimum stays constant when labels return. Suggestions reserve
      // the Cancel slot even while idle so starting a retry cannot shift actions.
      const buttonWidth = parseFloat(getComputedStyle(button).minWidth);
      const available = room - actions.childElementCount * buttonWidth;
      // Allow for the missing button before restoring it. Otherwise a wider
      // version counter can send Pin back and forth between the row and menu.
      setPinInMenu(hasPin && (width <= 420 || available < (pinInMenu ? buttonWidth : 0)));
      let all = 0, edits = 0;
      for (const caption of captions) {
        const size = caption.getBoundingClientRect().width;
        all += size;
        if (caption.closest('.turn-action-input,.turn-action-response')) edits += size;
      }
      setLabels(all <= available ? 'all' : edits > 0 && edits <= available ? 'edits' : 'none');
    };
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(variants);
    captions.forEach(label => observer.observe(label));
    measure();
    return () => observer.disconnect();
  }, [hasAction, hasInput, hasPin, pinInMenu]);

  return { controls, labels, pinInMenu };
}
