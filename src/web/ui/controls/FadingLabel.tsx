import { useLayoutEffect, useRef, useState } from 'react';

export function FadingLabel({ label, className, id }: { label: string; className: string; id?: string }) {
  const clipped = useRef<HTMLSpanElement>(null);
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const element = clipped.current;
    if (!element) return;
    const measure = () => setOverflows(element.scrollWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [label]);
  return <span id={id} className={`${className} fading-label`} ref={clipped} data-overflows={overflows || undefined}
    title={overflows ? label : undefined}>{label}</span>;
}
