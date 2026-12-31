import { t, useLocale, locale } from '../../localization/localization';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type InputHTMLAttributes } from 'react';

export const NumberDraftContext = createContext<{
  values: Readonly<Record<string, string>>;
  set: (field: string, value: string | undefined) => void;
} | null>(null);

export function useNumberDraft(initial?: Record<string, string>) {
  const [values, setValues] = useState<Record<string, string>>(() => initial ?? {});
  const set = useCallback((field: string, value: string | undefined) => {
    setValues(previous => {
      if (previous[field] === value) return previous;
      if (value !== undefined) return { ...previous, [field]: value };
      const { [field]: _removed, ...remaining } = previous;
      return remaining;
    });
  }, []);
  return { values, set, dirty: Object.keys(values).length > 0 };
}

export function NumberInput({ value, onChange, onEdit, min = 1, max = 10_000_000, draftField, autosaveLabel, integerHint, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'min' | 'max' | 'type'> & { value: number; onChange: (value: number) => void; onEdit?: () => void; min?: number; max?: number; draftField?: string; autosaveLabel?: string; integerHint?: string }) {
  useLocale();
  const numberLocale = locale();
  const [text, setText] = useState(String(value));
  const draft = useContext(NumberDraftContext);
  const visibleText = draftField ? draft?.values[draftField] ?? text : text;
  const input = useRef<HTMLInputElement>(null);
  const published = useRef(value);
  useEffect(() => { if (value !== published.current) { setText(String(value)); published.current = value; } }, [value]);
  const errorId = useId();
  const [blurredInvalid, setBlurredInvalid] = useState(false);
  const invalid = visibleText === ''
    ? !!autosaveLabel && props.required
    : !/^\d+$/.test(visibleText) || Number(visibleText) < min || Number(visibleText) > max;
  const aboveMax = /^\d+$/.test(visibleText) && Number(visibleText) > max;
  const message = !invalid ? '' : integerHint && !aboveMax ? integerHint
    : t('controls.enter_a_whole_number_from_to', { value: min.toLocaleString(numberLocale), value2: max.toLocaleString(numberLocale) });
  useEffect(() => { input.current?.setCustomValidity(message); }, [message]);
  const showError = !!autosaveLabel && blurredInvalid && !!message && !props.disabled;
  const field = <input {...props} ref={input} type="text" inputMode="numeric" pattern="[0-9]+" value={visibleText}
    aria-label={autosaveLabel ?? props['aria-label']} aria-invalid={showError || props['aria-invalid']}
    aria-describedby={[props['aria-describedby'], showError && errorId].filter(Boolean).join(' ') || undefined}
    onBlur={event => {
      if (autosaveLabel) setBlurredInvalid(!!message);
      props.onBlur?.(event);
    }} onChange={event => {
      const next = event.target.value;
      onEdit?.();
      const numeric = /^\d+$/.test(next);
      const parsed = Number(next);
      const valid = numeric && parsed >= min && parsed <= max;
      if (draftField && draft) {
        draft.set(draftField, valid ? undefined : next);
        if (!valid) return;
      }
      setText(next);
      if (autosaveLabel) {
        if (!valid) return;
        setBlurredInvalid(false);
      }
      if (numeric) { published.current = parsed; onChange(parsed); }
    }} />;
  if (!autosaveLabel) return field;
  return <label>{autosaveLabel}{field}
    {showError && <small id={errorId} role="alert" className="settings-number-error">{message}</small>}
  </label>;
}
