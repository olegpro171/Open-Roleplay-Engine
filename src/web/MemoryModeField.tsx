import { useId } from 'react';
import type { MemoryMode } from '../shared/memory-mode';
import { t, useLocale } from './localization';

export function MemoryModeField({ mode, onChange, summariesEnabled, hasPreset, disabled }: {
  mode: MemoryMode; onChange: (mode: MemoryMode) => void; summariesEnabled: boolean; hasPreset: boolean; disabled?: boolean;
}) {
  useLocale();
  const id = useId();
  const maximumHelp = !summariesEnabled ? 'memory.requires_summary' : !hasPreset ? 'memory.requires_preset' : 'memory.cost';
  const options = [
    { value: 'target', label: 'memory.target', help: summariesEnabled && hasPreset ? 'memory.target_help' : 'memory.target_without_summary' },
    { value: 'maximum', label: 'memory.maximum', help: maximumHelp },
  ] as const;
  return <fieldset className="memory-mode-field" disabled={disabled}>
    <legend>{t('memory.mode')}</legend>
    <div className="memory-mode-choices">
      {options.map(({ value, label, help }) => {
        const labelId = `${id}-${value}`;
        const helpId = `${labelId}-help`;
        return <label key={value} className="radio-option">
          <input type="radio" name={id + '-mode'} checked={mode === value} onChange={() => onChange(value)}
            aria-labelledby={labelId} aria-describedby={helpId} />
          <span><span id={labelId}>{t(label)}</span><small id={helpId}>{t(help)}</small></span>
        </label>;
      })}
    </div>
  </fieldset>;
}
