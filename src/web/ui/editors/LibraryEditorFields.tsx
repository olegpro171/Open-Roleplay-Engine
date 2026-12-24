import { useId, type ComponentProps, type InvalidEvent } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from '../Icon';
import { t, useLocale } from '../../localization/localization';
import { EditorTextarea } from './EditorTextarea';
import { EditorTokenLabel, type TokenEstimateOptions } from './EditorTokenEstimate';

export function EditorFieldError({ id, error }: { id: string; error?: string }) {
  return error && <small id={id} className="editor-field-error" role="alert">{error}</small>;
}

export function EditorNameField({ value, change, label, help, name, error, estimateTokens, asTitle }: {
  value: string; asTitle?: boolean; label?: string; help?: string; name?: string; error?: string; estimateTokens?: boolean; change: (name: string) => void;
}) {
  useLocale();
  const helpId = useId();
  const errorId = `${helpId}-error`;
  const estimateId = `${helpId}-tokens`;
  const title = label ?? t('character_editor.name');
  return <label>{estimateTokens ? <EditorTokenLabel id={estimateId} label={title} value={value.trim()} /> : !asTitle && title}
    <span className="library-editor-name"><input name={name} placeholder={asTitle ? title : undefined} required maxLength={100} value={value} aria-label={title}
      aria-invalid={error ? true : undefined} aria-describedby={[help && helpId, error && errorId, estimateTokens && estimateId].filter(Boolean).join(' ') || undefined}
      onChange={event => change(event.target.value)} /><Icon name="EditOutline" /></span>
    {help && <small id={helpId}>{help}</small>}
    <EditorFieldError id={errorId} error={error} />
  </label>;
}

export function EstimatedEditorTextarea({ label, help, className, options, ...textarea }: Omit<ComponentProps<typeof EditorTextarea>, 'aria-describedby' | 'className'> & {
  label: string; help?: string; className?: string; options?: TokenEstimateOptions;
}) {
  const id = useId();
  const helpId = `${id}-help`;
  return <label className={className}>
    <EditorTokenLabel id={id} label={label} value={textarea.value} options={options} />
    {help && <small id={helpId}>{help}</small>}
    <EditorTextarea {...textarea} aria-label={textarea['aria-label'] ?? label} aria-describedby={help ? `${helpId} ${id}` : id} />
  </label>;
}

export function revealFieldDisclosures(field: HTMLElement) {
  for (let parent = field.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
}

export function revealInvalidField(event: InvalidEvent<HTMLDivElement>, showPanel: () => void) {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
  // Keep the first invalid field visible when native validation visits multiple panels.
  if (field !== field.form?.querySelector('input:invalid, textarea:invalid')) {
    event.preventDefault();
    return;
  }
  flushSync(showPanel);
  revealFieldDisclosures(field);
}
