import { useLayoutEffect, useRef, useState } from 'react';

export const splitReaderWidth = 640;
type Origin = 'timeline' | 'coverage';

/** Only an explicit activation moves the view. Resizing, a refreshed plan,
 * or switching revisions in the reader should preserve the reading position. */
export function useTimelineReader() {
  const reader = useRef<HTMLDivElement>(null);
  const [activation, setActivation] = useState<{ target: HTMLButtonElement; origin: Origin }>();
  useLayoutEffect(() => {
    const panel = reader.current?.parentElement;
    if (!activation || !panel || panel.clientWidth >= splitReaderWidth) return;
    reader.current?.focus({ preventScroll: true });
    reader.current?.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, [activation]);
  return {
    reader, activation,
    open: (target: HTMLButtonElement, origin: Origin) => setActivation({ target, origin }),
  };
}
