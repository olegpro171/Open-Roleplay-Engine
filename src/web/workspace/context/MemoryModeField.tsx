import { NumberDraftContext, NumberInput } from '../../ui/controls/NumberInput';
import { useContext, useId } from 'react';
import { roleplayConnectionId } from '../../../shared/chat-defaults';
import type { LibrarySnapshot } from '../../../shared/library';
import type { MemoryMode } from '../../../shared/memory-mode';
import { locale, t, useLocale } from '../../localization/localization';

export const memoryModeLabels = {
  target: 'memory.target', maximum: 'memory.maximum', cache: 'memory.cache',
} as const satisfies Record<MemoryMode, string>;

export const memoryModeHelp = {
  target: 'memory.target_help', maximum: 'memory.cost', cache: 'memory.cache_help',
} as const satisfies Record<MemoryMode, string>;

export function cacheSetup(library: LibrarySnapshot, connectionId: string | null | undefined, presetId: string | null | undefined) {
  const story = library.connections.find(item => item.id === roleplayConnectionId(connectionId));
  const memoryId = library.contexts.find(item => item.id === presetId)?.connectionId;
  const missing = library.connections.filter(item => !item.chatgptAccountId && !item.pricing && (item.id === story?.id || item.id === memoryId));
  return { story, missing };
}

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
  const missing = !summariesEnabled && !hasPreset ? 'memory.requires_both'
    : !summariesEnabled ? 'memory.requires_summary' : !hasPreset ? 'memory.requires_preset' : null;
  const fallback = mode !== 'target' && missing;
  const options = [
    { value: 'target', help: missing ? 'memory.target_without_summary' : 'memory.target_help' },
    { value: 'maximum', help: memoryModeHelp.maximum },
    { value: 'cache', help: memoryModeHelp.cache },
  ] as const;
  return <fieldset className="memory-mode-field" disabled={disabled}>
    <legend>{t('memory.mode')}</legend>
    <div className="memory-mode-choices">
      {options.map(({ value, help }) => {
        const labelId = `${id}-${value}`;
        const helpId = `${labelId}-help`;
        return <label key={value} className="radio-option">
          <input type="radio" name={id + '-mode'} checked={mode === value} onChange={() => onChange(value)}
            aria-labelledby={labelId} aria-describedby={fallback && value === mode ? `${helpId} ${id}-fallback` : helpId} />
          <span><span id={labelId}>{t(memoryModeLabels[value])}</span><small id={helpId}>{t(help)}</small></span>
        </label>;
      })}
    </div>
    {fallback && <p className="memory-mode-note small" role="status" id={`${id}-fallback`}>{t(fallback)}</p>}
  </fieldset>;
}

export function CacheInputLimit({ value, target, onChange, disabled, autosave, setup }: {
  value?: number; target: number; onChange: (value: number | undefined) => void; disabled?: boolean; autosave?: boolean;
  setup?: ReturnType<typeof cacheSetup>;
}) {
  useLocale();
  const draft = useContext(NumberDraftContext);
  const helpId = useId();
  const label = t('memory.cache_limit');
  const capacity = setup?.story && setup.story.contextWindow - setup.story.maxOutputTokens;
  const missing = setup?.missing ?? [];
  const limitHelp = capacity === undefined ? t('memory.cache_default_limit')
    : t(value !== undefined && value >= capacity ? 'memory.cache_limit_capped'
      : setup?.story?.chatgptAccountId ? 'chatgpt.capacity' : 'memory.cache_capacity',
      { tokens: capacity.toLocaleString(locale()) });
  return <div className="cache-limit">
    {setup && !setup.story ? <p className="memory-mode-note small">{t('memory.cache_connection')}</p>
      : missing.length > 0 && <p className="memory-mode-note small">{t('memory.cache_prices', {
        names: new Intl.ListFormat(locale()).format(missing.map(item => t('memory.connection_name', { name: item.name }))),
      })}</p>}
    <label className="checkbox">
      <input type="checkbox" checked={value !== undefined} disabled={disabled} aria-describedby={helpId} onChange={event => {
        draft?.set('cacheInputLimit', undefined);
        onChange(event.target.checked ? target : undefined);
      }} />
      <span>{t('memory.cache_limit_enable')}</span>
    </label>
    {value !== undefined && (autosave
      ? <NumberInput autosaveLabel={label} aria-describedby={helpId} required value={value} onChange={onChange} disabled={disabled} />
      : <label className="memory-number-field">
          <span>{label}</span>
          <NumberInput draftField="cacheInputLimit" aria-describedby={helpId} required value={value} onChange={onChange} disabled={disabled} />
        </label>)}
    <p id={helpId} className="small muted">{limitHelp}</p>
  </div>;
}
