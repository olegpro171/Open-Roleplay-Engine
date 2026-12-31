import { useId, useRef, type InputHTMLAttributes } from 'react';
import { Icon } from '../Icon';
import { t, useLocale } from '../../localization/localization';

export function LibrarySearchField({ label, placeholder = label, value, change, disabled = false, showLabel = false, clearLabel = t('interface.clear_search'), ...inputOptions }: {
  label: string;
  placeholder?: string;
  clearLabel?: string;
  value: string;
  change: (value: string) => void;
  disabled?: boolean;
  showLabel?: boolean;
} & Pick<InputHTMLAttributes<HTMLInputElement>, 'autoComplete' | 'autoCapitalize' | 'spellCheck' | 'maxLength' | 'aria-describedby' | 'aria-invalid'>) {
  useLocale();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return <>
    {showLabel && <label htmlFor={id}>{label}</label>}
    <div className="library-search">
      <Icon name="Search" />
      <input id={id} ref={input} type="search" {...inputOptions} aria-label={showLabel ? undefined : label}
        placeholder={showLabel ? undefined : placeholder} value={value} disabled={disabled}
        onChange={event => change(event.target.value)} />
      {value !== '' && <button type="button" className="quiet search-clear" aria-label={clearLabel} title={clearLabel}
        disabled={disabled} onClick={() => {
          input.current?.focus({ preventScroll: true });
          change('');
        }}><Icon name="Close" /></button>}
    </div>
  </>;
}
