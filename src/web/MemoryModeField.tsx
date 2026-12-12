import { useContext, useId } from 'react';
import type { MemoryMode } from '../shared/memory-mode';
import { NumberDraftContext, NumberInput } from './Controls';
import { t, useLocale } from './localization';

export const memoryModeLabels = {
  target: 'memory.target', maximum: 'memory.maximum', cache: 'memory.cache',
} as const satisfies Record<MemoryMode, string>;

// Keep an unfinished number for switching back without marking a newly saved
// mode dirty because its inactive field cannot be submitted.
export function hasLimitDraft(active: MemoryMode, values: Readonly<Record<string, string>>) {
  return active === 'target' ? values.targetInputTokens !== undefined : active === 'cache' && values.cacheInputLimit !== undefined;
}

export function MemoryModeField({ mode, onChange, summariesEnabled, hasPreset, disabled }: {
  mode: MemoryMode; onChange: (mode: MemoryMode) => void; summariesEnabled: boolean; hasPreset: boolean; disabled?: boolean;
}) {
  useLocale();
  const id = useId();
  const missing = !summariesEnabled ? 'memory.requires_summary' : !hasPreset ? 'memory.requires_preset' : null;
  const options = [
    { value: 'target', help: missing ? 'memory.target_without_summary' : 'memory.target_help' },
    { value: 'maximum', help: missing ?? 'memory.cost' },
    { value: 'cache', help: missing ?? 'memory.cache_help' },
  ] as const;
  return <fieldset className="memory-mode-field" disabled={disabled}>
    <legend>{t('memory.mode')}</legend>
    <div className="memory-mode-choices">
      {options.map(({ value, help }) => {
        const labelId = `${id}-${value}`;
        const helpId = `${labelId}-help`;
        return <label key={value} className="radio-option">
          <input type="radio" name={id + '-mode'} checked={mode === value} onChange={() => onChange(value)}
            aria-labelledby={labelId} aria-describedby={helpId} />
          <span><span id={labelId}>{t(memoryModeLabels[value])}</span><small id={helpId}>{t(help)}</small></span>
        </label>;
      })}
    </div>
  </fieldset>;
}

export function CacheInputLimit({ value, target, onChange, disabled, autosave }: {
  value?: number; target: number; onChange: (value: number | undefined) => void; disabled?: boolean; autosave?: boolean;
}) {
  useLocale();
  const draft = useContext(NumberDraftContext);
  const label = t('memory.cache_limit');
  return <div className="cache-limit">
    <label className="checkbox">
      <input type="checkbox" checked={value !== undefined} disabled={disabled} onChange={event => {
        draft?.set('cacheInputLimit', undefined);
        onChange(event.target.checked ? target : undefined);
      }} />
      <span>{t('memory.cache_limit_enable')}</span>
    </label>
    {value !== undefined && (autosave
      ? <NumberInput autosaveLabel={label} required value={value} onChange={onChange} disabled={disabled} />
      : <label className="memory-number-field">
          <span>{label}</span>
          <NumberInput draftField="cacheInputLimit" required value={value} onChange={onChange} disabled={disabled} />
        </label>)}
  </div>;
}
