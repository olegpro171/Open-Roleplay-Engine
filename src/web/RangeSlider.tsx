import type { ComponentProps } from 'react';

type SliderProps = Omit<ComponentProps<'input'>, 'type' | 'className'> & {
  colorTrack?: boolean;
};

/** Native range keyboard, pointer, disabled and form behavior with shared styling. */
export function RangeSlider({ colorTrack, ...props }: SliderProps) {
  return <input {...props} type="range" className="range-slider" data-color-track={colorTrack || undefined} />;
}

/** Labels never affect tick spacing; the outer ticks align to the thumb centres. */
export function RangeTicks({ stops, label, defaultStop }: {
  stops: readonly number[];
  label: (stop: number) => string | undefined;
  defaultStop?: { value: number; label: string; id: string };
}) {
  return <div className="range-ticks">
    {stops.map(stop => {
      const isDefault = stop === defaultStop?.value;
      const text = isDefault ? defaultStop.label : label(stop);
      return <span key={stop} data-default={isDefault || undefined}>
        {text && <span id={isDefault ? defaultStop.id : undefined} aria-hidden={!isDefault || undefined}>{text}</span>}
      </span>;
    })}
  </div>;
}
